package safehttp

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"chartwick/internal/outgoing"
)

// names is a resolver that gives each lookup of a name the next answer.
type names struct {
	mu      sync.Mutex
	answers map[string][][]string
	lookups int
}

func (n *names) LookupNetIP(_ context.Context, _, host string) ([]netip.Addr, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.lookups++
	list := n.answers[host]
	if len(list) == 0 {
		return nil, errors.New("no such host")
	}
	if len(list) > 1 {
		n.answers[host] = list[1:]
	}
	var out []netip.Addr
	for _, s := range list[0] {
		out = append(out, netip.MustParseAddr(s))
	}
	return out, nil
}

// world is a client whose every connection ends at one test server.
type world struct {
	names  *names
	mu     sync.Mutex
	dialed []string
	client *Client
}

func newWorld(t *testing.T, h http.HandlerFunc, secure bool, change func(*Config)) *world {
	t.Helper()
	var srv *httptest.Server
	cfg := Config{Retry: time.Millisecond}
	if secure {
		srv = httptest.NewTLSServer(h)
		pool := x509.NewCertPool()
		pool.AddCert(srv.Certificate())
		cfg.RootTLS = &tls.Config{RootCAs: pool}
	} else {
		srv = httptest.NewServer(h)
	}
	t.Cleanup(srv.Close)
	w := &world{names: &names{answers: map[string][][]string{"example.com": {{"93.184.216.34"}}}}}
	cfg.Resolver = w.names
	cfg.Dial = func(ctx context.Context, network, addr string) (net.Conn, error) {
		w.mu.Lock()
		w.dialed = append(w.dialed, addr)
		w.mu.Unlock()
		return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
	}
	if change != nil {
		change(&cfg)
	}
	w.client = New(outgoing.New(false), cfg)
	return w
}

func TestPublic(t *testing.T) {
	for addr, want := range map[string]bool{
		"8.8.8.8": true, "93.184.216.34": true, "172.15.0.1": true, "172.32.0.1": true, "100.63.255.255": true, "100.128.0.1": true,
		"0.0.0.0": false, "0.1.2.3": false, "127.0.0.1": false, "127.255.0.9": false,
		"10.0.0.1": false, "172.16.0.1": false, "172.31.255.255": false, "192.168.1.1": false,
		"169.254.169.254": false, "169.254.0.1": false,
		"100.64.0.1": false, "100.100.100.100": false, "100.127.255.255": false,
		"192.0.0.1": false, "192.0.2.1": false, "198.18.0.1": false, "198.51.100.7": false, "203.0.113.7": false, "192.88.99.1": false,
		"224.0.0.1": false, "239.255.255.250": false, "240.0.0.1": false, "255.255.255.255": false,

		"2606:4700:4700::1111": true, "2a00:1450:4001:829::200e": true,
		"::": false, "::1": false, "fe80::1": false, "fe80::1%eth0": false, "2606:4700:4700::1111%eth0": false,
		"fc00::1": false, "fd12:3456::1": false, "fd7a:115c:a1e0::1": false, "fd00:ec2::254": false, "fec0::1": false,
		"ff02::1": false, "ff0e::1": false, "2001:db8::1": false, "2001::1": false, "3fff::1": false, "4000::1": false,

		"::ffff:8.8.8.8": true, "::ffff:127.0.0.1": false, "::ffff:10.0.0.1": false, "::ffff:169.254.169.254": false, "::ffff:100.64.0.1": false,
		"::127.0.0.1": false, "::10.0.0.1": false, "::8.8.8.8": false,
		"64:ff9b::8.8.8.8": true, "64:ff9b::127.0.0.1": false, "64:ff9b::a9fe:a9fe": false, "64:ff9b::100.64.0.1": false, "64:ff9b:1::1": false,
		"2002:0808:0808::1": true, "2002:7f00:0001::1": false, "2002:0a00:0001::1": false, "2002:a9fe:a9fe::1": false, "2002:6440:0001::1": false,
		"2606:4700::5efe:10.0.0.1": false, "2606:4700::200:5efe:192.168.0.1": false,
	} {
		if got := Public(netip.MustParseAddr(addr)); got != want {
			t.Errorf("Public(%s) = %v, want %v", addr, got, want)
		}
	}
	if Public(netip.Addr{}) {
		t.Error("the zero address is public")
	}
}

func TestCheckURL(t *testing.T) {
	for raw, ok := range map[string]bool{
		"https://example.com/hook?x=1": true, "http://example.com": true, "http://example.com:80/": true, "https://example.com:443/": true,
		"HTTPS://EXAMPLE.COM/": true, "https://example.com./a": true, "https://xn--bcher-kva.example/": true, "https://8.8.8.8/": true,
		"https://[2606:4700:4700::1111]/": true, "https://local.example.com/": true, "https://hooks.my-ts.net/": true,

		"": false, "example.com/hook": false, "//example.com/": false, "ftp://example.com/": false, "file:///etc/passwd": false,
		"gopher://example.com/": false, "javascript:alert(1)": false, "https:example.com": false, "https://": false, "https:///x": false,
		"https://user:pw@example.com/": false, "https://user@example.com/": false, "https://example.com@127.0.0.1/": false,
		"https://example.com:8443/": false, "http://example.com:22/": false, "https://example.com:/": false, "https://example.com:0443/": false,
		"http://localhost/": false, "http://LOCALHOST/": false, "http://localhost./": false, "http://a.localhost/": false, "http://router/": false,
		"http://box.tail1234.ts.net/": false, "http://metadata.google.internal/": false, "http://printer.local/": false, "http://printer.local./": false,
		"http://nas.lan/": false, "http://x.home.arpa/": false, "http://ts.net/": false,
		"http://127.0.0.1/": false, "http://127.1/": false, "http://2130706433/": false, "http://0x7f000001/": false, "http://0x7f.0.0.1/": false,
		"http://0177.0.0.1/": false, "http://127.0.0.1./": false, "http://10.1.2.3/": false, "http://169.254.169.254/latest/meta-data/": false,
		"http://100.100.1.1/": false, "http://0/": false, "http://0.0.0.0/": false,
		"http://[::1]/": false, "http://[::]/": false, "http://[fe80::1%25eth0]/": false, "http://[::ffff:127.0.0.1]/": false,
		"http://[fd7a:115c:a1e0::1]/": false, "http://[64:ff9b::7f00:1]/": false, "http://[2002:7f00:1::]/": false,
		"http://exam ple.com/": false, "http://example.com\r\nX: y/": false, "http://ⓛocalhost/": false, "http://例え.jp/": false, "http://a..com/": false,
		"https://example.com/" + strings.Repeat("a", MaxURLLen): false,
	} {
		if err := CheckURL(raw); (err == nil) != ok {
			t.Errorf("CheckURL(%q) = %v, want ok=%v", raw, err, ok)
		}
	}
}

func TestPostSendsWhatItWasGiven(t *testing.T) {
	for _, secure := range []bool{false, true} {
		var got struct {
			method, agent, contentType, body, host string
			header                                 http.Header
		}
		w := newWorld(t, func(w http.ResponseWriter, r *http.Request) {
			b, _ := io.ReadAll(r.Body)
			got.method, got.agent, got.contentType, got.body = r.Method, r.UserAgent(), r.Header.Get("Content-Type"), string(b)
			got.host, got.header = r.Host, r.Header
			w.WriteHeader(http.StatusAccepted)
		}, secure, nil)
		scheme, port := "http", "80"
		if secure {
			scheme, port = "https", "443"
		}
		res := w.client.Post(t.Context(), scheme+"://example.com/hook#part", "application/json", []byte(`{"a":1}`))
		if !res.OK || res.Status != 202 || res.Error != "" || res.Attempts != 1 {
			t.Fatalf("%s: %+v", scheme, res)
		}
		if got.method != "POST" || got.agent != "chartwick/1.0" || got.contentType != "application/json" || got.body != `{"a":1}` || got.host != "example.com" {
			t.Errorf("%s: server got %+v", scheme, got)
		}
		for _, h := range []string{"Cookie", "Authorization", "Referer", "X-Forwarded-For"} {
			if got.header.Get(h) != "" {
				t.Errorf("%s: sends %s", scheme, h)
			}
		}
		if len(w.dialed) != 1 || w.dialed[0] != "93.184.216.34:"+port {
			t.Errorf("%s: dialed %v", scheme, w.dialed)
		}
	}
}

// A name may resolve to anything: what counts is each address at the moment
// of connecting.
func TestBlockedByWhatTheNameResolvesTo(t *testing.T) {
	for _, tc := range []struct {
		name string
		ips  []string
	}{
		{"loopback", []string{"127.0.0.1"}},
		{"private", []string{"192.168.1.10"}},
		{"metadata", []string{"169.254.169.254"}},
		{"tailscale", []string{"100.101.102.103"}},
		{"tailscale 6", []string{"fd7a:115c:a1e0::53"}},
		{"loopback 6", []string{"::1"}},
		{"mapped", []string{"::ffff:10.0.0.5"}},
		{"nat64", []string{"64:ff9b::a9fe:a9fe"}},
		{"6to4", []string{"2002:c0a8:0101::1"}},
		{"unspecified", []string{"0.0.0.0"}},
		{"one of several", []string{"93.184.216.34", "10.0.0.1"}},
	} {
		w := newWorld(t, func(http.ResponseWriter, *http.Request) { t.Errorf("%s: request arrived", tc.name) }, false, nil)
		w.names.answers["evil.example"] = [][]string{tc.ips}
		res := w.client.Post(t.Context(), "http://evil.example/", "text/plain", nil)
		if res.OK || res.Error != ClassBlocked || len(w.dialed) != 0 {
			t.Errorf("%s: %+v, dialed %v", tc.name, res, w.dialed)
		}
	}
}

func TestDNSRebinding(t *testing.T) {
	var hits atomic.Int32
	w := newWorld(t, func(http.ResponseWriter, *http.Request) { hits.Add(1) }, false, nil)
	// Public when it is checked, this machine a moment later.
	w.names.answers["rebind.example"] = [][]string{{"93.184.216.34"}, {"127.0.0.1"}}

	res := w.client.Post(t.Context(), "http://rebind.example/", "text/plain", nil)
	if !res.OK || w.names.lookups != 1 {
		t.Fatalf("first: %+v after %d lookups, want one", res, w.names.lookups)
	}
	if len(w.dialed) != 1 || w.dialed[0] != "93.184.216.34:80" {
		t.Fatalf("connected to %v, not to the address that was checked", w.dialed)
	}
	// Nothing of the first check is kept for the next request.
	res = w.client.Post(t.Context(), "http://rebind.example/", "text/plain", nil)
	if res.OK || res.Error != ClassBlocked || hits.Load() != 1 || len(w.dialed) != 1 {
		t.Fatalf("second: %+v, %d hits, dialed %v", res, hits.Load(), w.dialed)
	}
}

func TestRebindingBetweenTheTwoAttempts(t *testing.T) {
	var hits atomic.Int32
	w := newWorld(t, func(w http.ResponseWriter, _ *http.Request) { hits.Add(1); w.WriteHeader(503) }, false, nil)
	w.names.answers["rebind.example"] = [][]string{{"93.184.216.34"}, {"169.254.169.254"}}
	res := w.client.Post(t.Context(), "http://rebind.example/", "text/plain", nil)
	if res.OK || res.Error != ClassBlocked || res.Attempts != 2 || hits.Load() != 1 {
		t.Fatalf("%+v after %d hits", res, hits.Load())
	}
}

// The socket itself refuses, should an address ever get past the lookup.
func TestSocketCheck(t *testing.T) {
	for addr, ok := range map[string]bool{
		"8.8.8.8:443": true, "[2606:4700:4700::1111]:80": true,
		"8.8.8.8:22": false, "127.0.0.1:80": false, "[::1]:443": false, "10.0.0.1:443": false, "nonsense": false,
	} {
		if err := checkSocket("tcp", addr, nil); (err == nil) != ok {
			t.Errorf("checkSocket(%s) = %v", addr, err)
		}
	}
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("request arrived") }))
	defer srv.Close()
	c := New(outgoing.New(false), Config{})
	if _, err := c.dial(t.Context(), "tcp", srv.Listener.Addr().String()); !errors.Is(err, errBlocked) {
		t.Errorf("the real dialer connects to this machine: %v", err)
	}
}

func TestProxyFromTheEnvironmentIsIgnored(t *testing.T) {
	t.Setenv("HTTP_PROXY", "http://127.0.0.1:9")
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:9")
	w := newWorld(t, func(http.ResponseWriter, *http.Request) {}, false, nil)
	if res := w.client.Post(t.Context(), "http://example.com/", "text/plain", nil); !res.OK || w.dialed[0] != "93.184.216.34:80" {
		t.Fatalf("%+v, dialed %v", res, w.dialed)
	}
}

func TestReplies(t *testing.T) {
	var hits atomic.Int32
	status := func(codes ...int) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			n := int(hits.Add(1)) - 1
			code := codes[min(n, len(codes)-1)]
			if code >= 300 && code < 400 {
				w.Header().Set("Location", "http://127.0.0.1/admin")
			}
			w.WriteHeader(code)
			_, _ = io.WriteString(w, "secret details of the server")
		}
	}
	for _, tc := range []struct {
		name  string
		h     http.HandlerFunc
		want  Result
		calls int32
	}{
		{"ok", status(200), Result{OK: true, Status: 200, Attempts: 1}, 1},
		{"no content", status(204), Result{OK: true, Status: 204, Attempts: 1}, 1},
		{"redirect", status(302), Result{Status: 302, Error: ClassRedirect, Attempts: 1}, 1},
		{"permanent redirect", status(308), Result{Status: 308, Error: ClassRedirect, Attempts: 1}, 1},
		{"not found", status(404), Result{Status: 404, Error: ClassStatus, Attempts: 1}, 1},
		{"better the second time", status(503, 200), Result{OK: true, Status: 200, Attempts: 2}, 2},
		{"better the last time", status(500, 502, 503, 200), Result{OK: true, Status: 200, Attempts: 4}, 4},
		{"broken for good", status(500), Result{Status: 500, Error: ClassStatus, Attempts: 4}, 4},
		{"it may have come through", status(504), Result{Status: 504, Error: ClassStatus, Attempts: 1}, 1},
	} {
		hits.Store(0)
		w := newWorld(t, tc.h, false, nil)
		got := w.client.Post(t.Context(), "http://example.com/", "text/plain", []byte("x"))
		got.Ms = 0
		if got != tc.want || hits.Load() != tc.calls {
			t.Errorf("%s: %+v after %d calls, want %+v after %d", tc.name, got, hits.Load(), tc.want, tc.calls)
		}
	}
}

func TestSlowAndEndlessServers(t *testing.T) {
	quick := func(c *Config) { c.Timeout = 100 * time.Millisecond }
	stop := make(chan struct{})
	defer close(stop)
	hang := newWorld(t, func(_ http.ResponseWriter, r *http.Request) {
		select {
		case <-stop:
		case <-r.Context().Done():
		}
	}, false, quick)
	start := time.Now()
	if res := hang.client.Post(t.Context(), "http://example.com/", "text/plain", nil); res.Error != ClassTimeout {
		t.Errorf("hanging server: %+v", res)
	}
	if d := time.Since(start); d > 2*time.Second {
		t.Errorf("waited %s for a hanging server", d)
	}

	var sent atomic.Int64
	endless := newWorld(t, func(w http.ResponseWriter, _ *http.Request) {
		chunk := bytes.Repeat([]byte("x"), 32<<10)
		for {
			n, err := w.Write(chunk)
			sent.Add(int64(n))
			if err != nil {
				return
			}
		}
	}, false, nil)
	if res := endless.client.Post(t.Context(), "http://example.com/", "text/plain", nil); !res.OK {
		t.Errorf("endless reply: %+v", res)
	}

	deaf := newWorld(t, nil, false, func(c *Config) {
		quick(c)
		c.Dial = func(ctx context.Context, _, _ string) (net.Conn, error) { <-ctx.Done(); return nil, ctx.Err() }
	})
	if res := deaf.client.Post(t.Context(), "http://example.com/", "text/plain", nil); res.Error != ClassTimeout {
		t.Errorf("no answer to the connection: %+v", res)
	}
}

// What failed inside never reaches the caller: a class, no text.
func TestFailuresAreAClass(t *testing.T) {
	w := newWorld(t, func(http.ResponseWriter, *http.Request) {}, true, func(c *Config) { c.RootTLS = nil })
	if res := w.client.Post(t.Context(), "https://example.com/", "text/plain", nil); res.Error != ClassTLS {
		t.Errorf("unknown certificate: %+v", res)
	}
	if res := w.client.Post(t.Context(), "https://missing.example/", "text/plain", nil); res.Error != ClassDNS {
		t.Errorf("missing name: %+v", res)
	}
	if res := w.client.Post(t.Context(), "https://localhost/", "text/plain", nil); res.Error != ClassURL {
		t.Errorf("localhost: %+v", res)
	}
	if res := w.client.Post(t.Context(), "https://example.com/", "text/plain", make([]byte, MaxBody+1)); res.Error != ClassTooLarge {
		t.Errorf("huge body: %+v", res)
	}
	refused := newWorld(t, nil, false, func(c *Config) {
		c.Dial = func(context.Context, string, string) (net.Conn, error) {
			return nil, errors.New("dial tcp 93.184.216.34:80: connection refused")
		}
	})
	if res := refused.client.Post(t.Context(), "http://example.com/", "text/plain", nil); res.Error != ClassConnect {
		t.Errorf("refused: %+v", res)
	}
}

func TestRateLimit(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	var hits atomic.Int32
	w := newWorld(t, func(http.ResponseWriter, *http.Request) { hits.Add(1) }, false, func(c *Config) {
		c.PerHost, c.Total = Rate{Burst: 3, PerMinute: 6}, Rate{Burst: 5, PerMinute: 60}
		c.Now = func() time.Time { return now }
	})
	for _, h := range []string{"a.example", "b.example", "c.example"} {
		w.names.answers[h] = [][]string{{"93.184.216.34"}}
	}
	send := func(host string) string {
		return w.client.Post(t.Context(), "http://"+host+"/", "text/plain", nil).Error
	}
	for i := range 3 {
		if e := send("a.example"); e != "" {
			t.Fatalf("request %d: %s", i, e)
		}
	}
	if e := send("A.example."); e != ClassRateLimit {
		t.Fatalf("fourth to one host, written another way: %q", e)
	}
	send("b.example")
	send("b.example")
	if e := send("c.example"); e != ClassRateLimit {
		t.Fatalf("sixth in all: %q", e)
	}
	if hits.Load() != 5 {
		t.Fatalf("%d requests went out, want 5", hits.Load())
	}
	now = now.Add(10 * time.Second) // one more for the host
	if e := send("a.example"); e != "" {
		t.Fatalf("after a pause: %s", e)
	}
	if e := send("a.example"); e != ClassRateLimit {
		t.Fatalf("right after that: %q", e)
	}
}
