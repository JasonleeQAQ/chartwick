package app

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"chartwick/internal/fixture"
	"chartwick/internal/happening"
	"chartwick/internal/provider"
)

// dialled notes which hosts a program wants to reach, and lets it reach none.
type dialled struct {
	mu    sync.Mutex
	hosts map[string]bool
}

func (d *dialled) dial(_ context.Context, _, address string) (net.Conn, error) {
	host, _, _ := net.SplitHostPort(address)
	d.mu.Lock()
	defer d.mu.Unlock()
	d.hosts[host] = true
	return nil, errors.New("no network in a test")
}

// some is one of the hosts that end in one of names, "" for none.
func (d *dialled) some(names ...string) string {
	d.mu.Lock()
	defer d.mu.Unlock()
	for host := range d.hosts {
		for _, name := range names {
			if host == name || strings.HasSuffix(host, "."+name) {
				return host
			}
		}
	}
	return ""
}

func (d *dialled) wait(name string) bool {
	for end := time.Now().Add(20 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if d.some(name) != "" {
			return true
		}
	}
	return false
}

// Whatever a page or an alert wants to know, Google News is asked only by a
// server that was told so. The sources of companies and news are the real ones
// here, with every connection noted and refused.
func TestGoogleIsAskedOnlyWithPapers(t *testing.T) {
	const google = "news.google.com"
	papers := []string{"google.com", "googleapis.com", "feeds.finance.yahoo.com", "coindesk.com", "cointelegraph.com", "fxstreet.com"}
	story := func(symbol, lang string) func(*App, func(string) string) {
		return func(a *App, _ func(string) string) {
			a.stories.Happened(context.Background(), happening.Watch{Event: happening.Event{Kind: happening.Story, Lang: lang}, Symbols: []string{symbol}})
		}
	}
	page := func(path string) func(*App, func(string) string) {
		return func(_ *App, get func(string) string) { get(path) }
	}
	of := func(symbol, lang string) string {
		return "/api/news?symbol=" + url.QueryEscape(symbol) + "&lang=" + lang
	}
	ways := map[string]func(*App, func(string) string){
		"details of a share":             page(of("US:AAPL", "en")),
		"details of a share in Chinese":  page(of("US:AAPL", "zh")),
		"details of a fund":              page(of("US:SPY", "en")),
		"details of a coin":              page(of("BITSTAMP:BTCUSD", "en")),
		"details of a coin in Chinese":   page(of("BITSTAMP:BTCUSD", "zh")),
		"overview, index":                page(of("TVC:SPX", "en")),
		"overview, dollar in Chinese":    page(of("TVC:DXY", "zh")),
		"details of a pair":              page(of("FX:EURUSD", "en")),
		"details of a future":            page(of("CME:GC", "zh")),
		"news page":                      page("/api/news/stories?lang=en"),
		"news page in Chinese":           page("/api/news/stories?lang=zh"),
		"news page of a symbol":          page("/api/news/stories?symbol=US:AAPL&lang=en"),
		"alert on news of a share":       story("US:AAPL", "en"),
		"alert on news of a coin, in zh": story("BITSTAMP:BTCUSD", "zh"),
	}
	transport := http.DefaultTransport.(*http.Transport)
	dial, proxy := transport.DialContext, transport.Proxy
	t.Cleanup(func() { transport.DialContext, transport.Proxy = dial, proxy })
	transport.Proxy = nil

	start := func(t *testing.T, on bool) (*App, *dialled, func(string) string) {
		d := &dialled{hosts: map[string]bool{}}
		transport.DialContext = d.dial
		prov := fixture.New(fixture.DefaultNow, 0)
		stocks, dates := fixture.StockSource{P: prov}, fixture.CalendarSource{P: prov}
		o := Options{
			DataDir: t.TempDir(), Provider: func(string) provider.Provider { return prov }, Papers: on, NoLogos: true, MarketsPause: -1,
			Events: fixture.EventSource{P: prov}, Economy: fixture.MacroSource{P: prov}, Markets: stocks, Coins: stocks, Pools: stocks, Abroad: stocks,
			Calendar: dates, Yields: dates.Yields, World: fixture.WorldSource{P: prov}, Options: fixture.OptionSource{P: prov}, OldRates: fixture.OldRates, Derivs: fixture.Derivs{},
		}
		o.Auth.ArgonTime, o.Auth.ArgonMemoryKiB = 1, 1024
		a, err := New(o)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(a.Close)
		ts := httptest.NewServer(a.Handler)
		t.Cleanup(ts.Close)
		body, _ := json.Marshal(map[string]string{"code": a.Auth.SetupCode(), "password": "a-long-password-of-a-test"})
		r, err := ts.Client().Post(ts.URL+"/api/setup", "application/json", strings.NewReader(string(body)))
		if err != nil {
			t.Fatal(err)
		}
		r.Body.Close()
		cookies := r.Cookies()
		return a, d, func(path string) string {
			req, _ := http.NewRequest(http.MethodGet, ts.URL+path, nil)
			for _, c := range cookies {
				req.AddCookie(c)
			}
			r, err := ts.Client().Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer r.Body.Close()
			got, _ := io.ReadAll(r.Body)
			if r.StatusCode != http.StatusOK {
				t.Fatalf("%s: %d %.200s", path, r.StatusCode, got)
			}
			return string(got)
		}
	}

	t.Run("without", func(t *testing.T) {
		a, d, get := start(t, false)
		for name, ask := range ways {
			ask(a, get)
			if host := d.some(papers...); host != "" {
				t.Fatalf("%s: %s is asked", name, host)
			}
		}
		if got := get(of("US:AAPL", "en")); !strings.Contains(got, `"status":"off"`) {
			t.Errorf("the page is told %s", got)
		}
		// What needs no permission is asked, and noted: the test would see the others.
		get("/api/company/filings?symbol=US:AAPL")
		if !d.wait("sec.gov") {
			t.Error("the SEC is not asked for filings")
		}
		time.Sleep(500 * time.Millisecond) // for what goes on behind the answers
		if host := d.some(papers...); host != "" {
			t.Errorf("%s is asked", host)
		}
	})
	// Each way does ask Google where that is allowed: else the first half would prove nothing of it.
	for name, ask := range ways {
		t.Run("with/"+name, func(t *testing.T) {
			a, d, get := start(t, true)
			ask(a, get)
			if !d.wait(google) {
				t.Error("Google is not asked")
			}
		})
	}
}
