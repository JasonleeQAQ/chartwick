package company

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode"

	"chartwick/internal/fetch"
	"chartwick/internal/large"
	"chartwick/internal/provider"
)

const (
	userAgent  = "chartwick/1.0"
	timeout    = 30 * time.Second // the profiles took 8 seconds from the server
	stuck      = 5 * time.Second  // then another address of the source is asked
	maxReply   = 1 << 20
	maxAbout   = 256 << 10 // a profile has some 10 KB
	maxCoins   = 512 << 10 // 250 have some 200 KB
	maxFilings = 8 << 20   // a year of a bank's are 5 MB
	maxFacts   = 40 << 20  // read as a stream; a large bank's are 8 MB
	maxReport  = 40 << 20  // the figures of one report, as a stream too; a large bank's are 15 MB
	maxContact = 100
	maxLabels  = 20 << 20
)

// Web asks public pages: the SEC for reports, Eastmoney and Wikipedia for
// profiles, CoinGecko for coins, Google News and Yahoo for headlines.
type Web struct {
	HTTP *http.Client
	// Base addresses, for tests
	SEC, Archives, Eastmoney, Wikipedia, WikipediaZh, CoinGecko, Google, Yahoo string

	contact string // personal: for the SEC's archives, and for no log

	mu    sync.Mutex
	hosts map[string]*host
	heads map[string]head
}

// host is asked one thing at a time, with a pause between two.
type host struct {
	turn  chan struct{}
	next  time.Time
	until time.Time // left alone until then, after it refused
	pause time.Duration
	rest  time.Duration
	// strict is a host that is asked for many files: whatever is no answer is a
	// refusal, and each one after another makes the rest twice as long.
	strict  bool
	refused int
}

const longestRest = 24 * time.Hour

// refuse leaves the host alone for a while.
func (h *host) refuse() {
	rest := h.rest
	if h.strict {
		rest = min(rest<<min(h.refused, 5), longestRest)
	}
	h.refused++
	h.until = time.Now().Add(rest)
}

var (
	errNotFound = errors.New("not found")
	errResting  = fmt.Errorf("%w lately", ErrRefused)
)

// NewWeb is the real source.
func NewWeb() *Web {
	return &Web{
		HTTP: &http.Client{Transport: provider.NewSteady(http.DefaultTransport.(*http.Transport).Clone(), stuck), Timeout: timeout, CheckRedirect: fetch.SameHost},
		SEC:  "https://data.sec.gov", Archives: archives, Eastmoney: "https://datacenter.eastmoney.com",
		Wikipedia: "https://en.wikipedia.org", WikipediaZh: "https://zh.wikipedia.org", CoinGecko: "https://api.coingecko.com",
		Google: "https://news.google.com", Yahoo: "https://feeds.finance.yahoo.com",
	}
}

// SetContact names whom the SEC may write to about this program's requests for
// files of reports, which it asks for. Without one they are not asked for. The
// error does not repeat what was given: it is personal.
func (w *Web) SetContact(contact string) error {
	contact = strings.Trim(contact, " ")
	if len(contact) > maxContact || strings.ContainsFunc(contact, func(r rune) bool { return r < ' ' || r > '~' }) {
		return fmt.Errorf("the contact for the SEC must be printable ASCII in one line, %d characters at most", maxContact)
	}
	w.contact = contact
	return nil
}

// agent is what the program calls itself at a host. The contact is for the
// one that asks for it and for no other.
func (w *Web) agent(base string) string {
	if base == w.Archives && w.contact != "" {
		return userAgent + " " + w.contact
	}
	return userAgent
}

func (w *Web) host(address string) *host {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.hosts == nil {
		w.hosts = map[string]*host{}
	}
	h := w.hosts[address]
	if h == nil {
		h = &host{turn: make(chan struct{}, 1), pause: time.Second, rest: time.Hour}
		switch address {
		case w.Wikipedia, w.WikipediaZh: // refused after 15 in 20 seconds
			h.pause = 3 * time.Second
		case w.CoinGecko: // five a minute without a key
			h.pause, h.rest = 12*time.Second, 10*time.Minute
		case w.Google: // refuses now and then, and not for long
			h.pause, h.rest = 2*time.Second, 10*time.Minute
		case w.Archives:
			h.pause, h.strict = 1500*time.Millisecond, true
		}
		if strings.HasPrefix(address, "http://127.0.0.1") { // a test's
			h.pause = 0
		}
		w.hosts[address] = h
	}
	return h
}

// get has read take the answer of base+path, of which it gets most bytes.
func (w *Web) get(ctx context.Context, base, path string, most int64, read func(io.Reader) error) error {
	h := w.host(base)
	select {
	case h.turn <- struct{}{}:
		defer func() { <-h.turn }()
	case <-ctx.Done():
		return ctx.Err()
	}
	name := strings.TrimPrefix(base, "https://")
	if time.Now().Before(h.until) {
		return fmt.Errorf("%s: %w", name, errResting)
	}
	select {
	case <-time.After(time.Until(h.next)):
	case <-ctx.Done():
		return ctx.Err()
	}
	defer func() { h.next = time.Now().Add(h.pause) }()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+path, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", w.agent(base))
	resp, err := w.HTTP.Do(req)
	if err != nil {
		if ctx.Err() == nil && h.strict {
			h.refuse()
		} else if ctx.Err() == nil {
			h.until = time.Now().Add(h.rest / 4)
		}
		return fmt.Errorf("%s: %w", name, errors.Unwrap(err)) // without the address, which has the symbol
	}
	defer resp.Body.Close()
	switch s := resp.StatusCode; {
	case s == http.StatusNotFound:
		return fmt.Errorf("%s: %w", name, errNotFound)
	case s == http.StatusForbidden || s == http.StatusTooManyRequests || s != http.StatusOK && h.strict:
		h.refuse()
		return fmt.Errorf("%s: status %d, %w", name, s, ErrRefused)
	case s != http.StatusOK:
		return fmt.Errorf("%s: status %d", name, s)
	}
	h.refused = 0
	if most > maxReply {
		done, err := large.Turn(ctx)
		if err != nil {
			return err
		}
		defer done()
	}
	body := &limited{r: resp.Body, left: most}
	if err := read(body); err != nil {
		if body.left < 0 {
			err = fmt.Errorf("the answer is longer than %d bytes", most)
		}
		return fmt.Errorf("%s: %w", name, err)
	}
	return nil
}

// limited fails where io.LimitReader would let a cut answer look whole.
type limited struct {
	r    io.Reader
	left int64
}

func (l *limited) Read(p []byte) (int, error) {
	if l.left < 0 {
		return 0, errors.New("too long")
	}
	if int64(len(p)) > l.left+1 {
		p = p[:l.left+1]
	}
	n, err := l.r.Read(p)
	l.left -= int64(n)
	if l.left < 0 {
		return 0, errors.New("too long")
	}
	return n, err
}

func into(v any) func(io.Reader) error {
	return func(r io.Reader) error { return json.NewDecoder(r).Decode(v) }
}

// clean is one line of plain text of at most n characters.
func clean(s string, n int) string {
	s = strings.Map(func(r rune) rune {
		if unicode.Is(unicode.Cf, r) || r == unicode.ReplacementChar { // marks that turn the writing around
			return -1
		}
		return r
	}, s)
	s = strings.Join(strings.FieldsFunc(s, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }), " ")
	if r := []rune(s); len(r) > n {
		return strings.TrimSpace(string(r[:n-1])) + "…"
	}
	return s
}
