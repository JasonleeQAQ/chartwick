package provider

import (
	"bytes"
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/netip"
	"slices"
	"sync"
	"time"
)

const (
	steadyTries  = 3               // addresses for one answer
	steadyDial   = 2 * time.Second // to connect to one of them
	steadyAtOnce = 3               // answers of one source that look for a better address at a time
	steadyMost   = 4 << 20         // of an answer is read here; the rest as the caller reads it
)

// Steady gets an answer over another address of the source when the one in use
// is stuck. Sources have servers in several networks behind one name, and from
// some places a few of them hardly let anything through: without this a chart
// waits for one of those until it gives up, and so does all that comes after
// on the same connection. What the source says, a refusal too, is the answer
// and is never asked for again.
type Steady struct {
	base   *http.Transport
	after  time.Duration
	lookup func(ctx context.Context, host string) ([]netip.Addr, error)

	mu   sync.Mutex
	own  map[string]*http.Transport // by host: the one whose address proved better
	busy map[string]int             // by host: answers that look for one
}

// NewSteady asks another address when an answer is not whole after that time.
// A source with one address is asked over a new connection after three times it.
func NewSteady(base *http.Transport, after time.Duration) *Steady {
	return &Steady{base: base, after: after, own: map[string]*http.Transport{}, busy: map[string]int{}, lookup: func(ctx context.Context, host string) ([]netip.Addr, error) {
		return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	}}
}

// try is one request for an answer.
type try struct {
	via    *http.Transport
	cancel context.CancelFunc
	resp   *http.Response
	err    error

	mu   sync.Mutex
	addr netip.Addr // the last it went to
	got  bool       // a connection
}

func (t *try) at(addr string, got bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.got = t.got || got
	if a, err := netip.ParseAddrPort(addr); err == nil {
		t.addr = a.Addr().Unmap()
	}
}

// hungUp is whether the source took the connection and closed it without an
// answer: some refuse in that way.
func (t *try) hungUp() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.err != nil && t.got
}

func (t *try) where() netip.Addr {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.addr
}

func (s *Steady) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.Method != http.MethodGet || req.Body != nil || req.Header.Get("Upgrade") != "" || net.ParseIP(req.URL.Hostname()) != nil || s.proxied(req) {
		return s.base.RoundTrip(req)
	}
	ctx, host := req.Context(), req.URL.Host
	done := make(chan *try, steadyTries)
	var tries []*try
	start := func(via *http.Transport) {
		t := &try{via: via}
		c, cancel := context.WithCancel(ctx)
		t.cancel = cancel
		tries = append(tries, t)
		go func() {
			t.resp, t.err = whole(req.Clone(httptrace.WithClientTrace(c, &httptrace.ClientTrace{
				ConnectStart: func(_, addr string) { t.at(addr, false) },
				GotConn:      func(i httptrace.GotConnInfo) { t.at(i.Conn.RemoteAddr().String(), true) },
			})), via, cancel)
			done <- t
		}()
	}
	searching, again, began := false, false, time.Now()
	defer func() {
		if searching {
			s.searched(host)
		}
	}()
	// another asks over an address not yet tried, if there is one.
	another := func() bool {
		if len(tries) == steadyTries || ctx.Err() != nil {
			return false
		}
		// A source that is only slow is not asked threefold for everything at
		// once: the others wait for what these find.
		better, may := s.search(host, tries, searching)
		if better != nil {
			start(better) // it has proved better for another request meanwhile
			return true
		}
		if !may {
			return false
		}
		searching = true
		var been []netip.Addr
		for _, t := range tries {
			been = append(been, t.where())
		}
		left := s.others(ctx, req.URL.Hostname(), been)
		if len(left) == 0 {
			// Connections break without a word too: a new one, once.
			if again || time.Since(began) < 3*s.after {
				return false
			}
			again = true
			left = s.others(ctx, req.URL.Hostname(), []netip.Addr{{}})
		}
		start(s.over(left))
		return true
	}

	var refused *try
	hungUp := 0
	start(s.of(host))
	wait := time.NewTicker(s.after)
	defer wait.Stop()
	for running := 1; ; {
		select {
		case <-wait.C:
			if refused == nil && hungUp < 2 && another() {
				running++
			}
		case t := <-done:
			running--
			if t.err != nil {
				t.cancel()
				if t.hungUp() {
					hungUp++
				}
				if running > 0 {
					continue
				}
				if refused == nil && hungUp < 2 && another() {
					running++
					continue
				}
				if refused == nil {
					s.leave(tries, nil)
					return nil, t.err
				}
				t = refused
			} else if t.resp.StatusCode >= 400 && running > 0 {
				// The others may still have it, but nobody asks once more.
				if refused != nil {
					refused.resp.Body.Close()
				}
				refused = t
				continue
			} else if refused != nil {
				refused.resp.Body.Close()
			}
			for _, o := range tries {
				if o != t {
					o.cancel()
				}
			}
			go func() {
				for range running {
					if o := <-done; o.err == nil {
						o.resp.Body.Close()
					}
				}
			}()
			if Refuses(t.resp.StatusCode) {
				s.forget(host, t.via)
			} else if t != tries[0] && t.resp.StatusCode < 400 {
				s.keep(host, t.via)
			}
			s.leave(tries, t)
			t.resp.Request = req
			return t.resp, nil
		}
	}
}

func (s *Steady) proxied(req *http.Request) bool {
	if s.base.Proxy == nil {
		return false
	}
	u, err := s.base.Proxy(req)
	return err != nil || u != nil
}

// of is the transport to begin with for a host.
func (s *Steady) of(host string) *http.Transport {
	s.mu.Lock()
	defer s.mu.Unlock()
	if t := s.own[host]; t != nil {
		return t
	}
	return s.base
}

// search is what to ask over after tries: the transport in use for a host if
// none of them had it, or else whether the caller may look for a better one.
// Who does not look already counts from then on. It is one step: whoever finds
// one keeps it before the next may search, and that one then sees it.
func (s *Steady) search(host string, tries []*try, already bool) (better *http.Transport, may bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.base
	if t := s.own[host]; t != nil {
		now = t
	}
	if !slices.ContainsFunc(tries, func(t *try) bool { return t.via == now }) {
		return now, false
	}
	if already {
		return nil, true
	}
	if s.busy[host] == steadyAtOnce {
		return nil, false
	}
	s.busy[host]++
	return nil, true
}

func (s *Steady) searched(host string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.busy[host]--; s.busy[host] == 0 {
		delete(s.busy, host)
	}
}

func (s *Steady) keep(host string, via *http.Transport) {
	s.mu.Lock()
	old := s.own[host]
	s.own[host] = via
	s.mu.Unlock()
	if old != nil && old != via {
		old.CloseIdleConnections()
	}
}

// forget has the next question go by the name again when the address that was
// kept refuses: it may have long stopped being one of the source's.
func (s *Steady) forget(host string, via *http.Transport) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.own[host] == via {
		delete(s.own, host)
	}
}

// leave closes what the tries that lost have open, unless a host uses it.
func (s *Steady) leave(tries []*try, won *try) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, t := range tries {
		used := t == won || t.via == s.base
		for _, via := range s.own {
			used = used || via == t.via
		}
		if !used {
			t.via.CloseIdleConnections()
		}
	}
}

// others are the addresses of a host without those that have been tried, the
// ones of the same kind first: a machine without IPv6 has no use for the rest.
func (s *Steady) others(ctx context.Context, host string, been []netip.Addr) []netip.Addr {
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	all, _ := s.lookup(ctx, host)
	var same, rest []netip.Addr
	for _, a := range all {
		a = a.Unmap()
		switch {
		case slices.Contains(been, a):
		case a.Is4() == been[0].Is4() || !been[0].IsValid():
			same = append(same, a)
		default:
			rest = append(rest, a)
		}
	}
	return append(same, rest...)
}

// over is a transport like the base that connects to the first of addrs that
// answers, and stays with it. When none does any more, it goes by the name again.
func (s *Steady) over(addrs []netip.Addr) *http.Transport {
	t := s.base.Clone()
	next := s.base.DialContext
	if next == nil {
		next = (&net.Dialer{Timeout: 10 * time.Second}).DialContext
	}
	var mu sync.Mutex
	t.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		_, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		mu.Lock()
		list := slices.Clone(addrs)
		mu.Unlock()
		for i, a := range list {
			c, err := (&net.Dialer{Timeout: steadyDial}).DialContext(ctx, network, net.JoinHostPort(a.String(), port))
			if err == nil {
				mu.Lock()
				addrs = append([]netip.Addr{a}, slices.Delete(list, i, i+1)...)
				mu.Unlock()
				return c, nil
			}
			if ctx.Err() != nil {
				return nil, err
			}
		}
		return next(ctx, network, addr)
	}
	return t
}

// whole gets an answer and reads it, so that one that stops half way counts as
// stuck too. Of a very long one the end is left to the caller.
func whole(req *http.Request, via http.RoundTripper, cancel context.CancelFunc) (*http.Response, error) {
	resp, err := via.RoundTrip(req)
	if err != nil {
		return nil, err
	}
	head, err := io.ReadAll(io.LimitReader(resp.Body, steadyMost))
	if err != nil {
		resp.Body.Close()
		return nil, err
	}
	if len(head) < steadyMost {
		resp.Body.Close()
		cancel()
		resp.Body = io.NopCloser(bytes.NewReader(head))
		return resp, nil
	}
	resp.Body = &tail{Reader: io.MultiReader(bytes.NewReader(head), resp.Body), body: resp.Body, cancel: cancel}
	return resp, nil
}

type tail struct {
	io.Reader
	body   io.Closer
	cancel context.CancelFunc
}

func (t *tail) Close() error {
	defer t.cancel()
	return t.body.Close()
}
