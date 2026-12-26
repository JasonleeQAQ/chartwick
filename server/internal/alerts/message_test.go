package alerts

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"runtime"
	"strings"
	"testing"
	"time"

	"chartwick/internal/happening"
	"chartwick/internal/indicators"
	"chartwick/internal/outgoing"
	"chartwick/internal/provider"
	"chartwick/internal/safehttp"
)

func TestPlaceholders(t *testing.T) {
	f := facts{
		symbol: "BITSTAMP:BTCUSD", currency: "USD", base: "BTC", interval: "4h", name: `A "quote"`, now: time.Unix(1797638400, 0),
		bar:   provider.Bar{T: 1797638400000, O: 1, H: 2.5, L: 0.00000123, C: 90000.1 + 0.2, V: 12345678},
		plots: []indicators.PlotResult{{Index: 0, Title: "Up", Values: []float64{7, 8}}}, at: 1,
	}
	for in, want := range map[string]string{
		"{{ticker}} {{ exchange }} {{interval}}":         "BTCUSD BITSTAMP 240",
		"{{open}} {{high}} {{low}} {{close}} {{volume}}": "1 2.5 0.00000123 90000.3 12345678",
		"{{time}}":                 "2026-12-19T00:00:00Z",
		"{{plot_0}} {{plot_1}}":    "8 NaN",
		`{{plot("Up")}}`:           "8",
		`{{plot("Down")}}`:         `{{plot("Down")}}`,
		"{{unknown}} {{ {{close}}": "{{unknown}} {{ 90000.3",
		"{{syminfo.basecurrency}}/{{syminfo.currency}}": "BTC/USD",
		"{{strategy.order.action}}":                     "{{strategy.order.action}}",
		"a\x00b\x1bc\nd":                                "abc\nd",
	} {
		if got := f.render(in, false); got != want {
			t.Errorf("%q gives %q, want %q", in, got, want)
		}
	}
	// What a value contains is not looked at again.
	f.name = "{{close}}"
	if got := f.render("{{alert.name}}", false); got != "{{close}}" {
		t.Errorf("%q", got)
	}
	f.name = `A "quote"`
	if body, format := f.webhookBody(`{"n": "{{alert.name}}", "p": {{close}}}`); body != `{"n": "A \"quote\"", "p": 90000.3}` || !strings.HasPrefix(format, "application/json") {
		t.Errorf("%s %s", body, format)
	}
	if body, format := f.webhookBody(`{ not json {{alert.name}}`); body != `{ not json A "quote"` || !strings.HasPrefix(format, "text/plain") {
		t.Errorf("%s %s", body, format)
	}
}

// The exchange and the code are what other programs take, not OpenBar's own.
func TestTickerAndExchange(t *testing.T) {
	for _, c := range []struct{ symbol, ticker, want string }{
		{"US:AAPL", "NASDAQ:AAPL", "NASDAQ|AAPL"},
		{"US:BRK-B", "NYSE:BRK.B", "NYSE|BRK.B"},
		{"BTCUSDT", "", "BINANCE|BTCUSDT"},
		{"HKEX:00700", "", "HKEX|700"},
		{"CME:NQ", "", "CME_MINI|NQ1!"},
		{"TVC:SPX", "", "SP|SPX"},
		{"US:AAPL/US:MSFT", "", "|US:AAPL/US:MSFT"},
	} {
		f := facts{symbol: c.symbol, ticker: c.ticker}
		if got := f.render("{{exchange}}|{{ticker}}", false); got != c.want {
			t.Errorf("%s: %q, want %q", c.symbol, got, c.want)
		}
	}
}

func TestAnOrdersComment(t *testing.T) {
	f := facts{order: &indicators.OrderFill{ID: "Long", Comment: ""}}
	if got := f.render("{{strategy.order.comment}}", false); got != "Long" {
		t.Errorf("without a comment: %q", got)
	}
	f.order.Comment = "breakout"
	if got := f.render("{{strategy.order.comment}}", false); got != "breakout" {
		t.Errorf("%q", got)
	}
}

type oneAddress struct{}

func (oneAddress) LookupNetIP(context.Context, string, string) ([]netip.Addr, error) {
	return []netip.Addr{netip.MustParseAddr("93.184.215.14")}, nil
}

// hooksTo is a client whose public internet is one server of the test's.
func hooksTo(srv *httptest.Server) *safehttp.Client {
	return safehttp.New(outgoing.New(false), safehttp.Config{Resolver: oneAddress{}, Retry: time.Millisecond, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, srv.Listener.Addr().String())
	}})
}

func TestWebhookOfAFiring(t *testing.T) {
	type post struct{ body, format, agent string }
	posts := make(chan post, 10)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		posts <- post{string(body), r.Header.Get("Content-Type"), r.UserAgent()}
		if strings.HasSuffix(r.URL.Path, "/bad") {
			w.WriteHeader(http.StatusTeapot)
		}
	}))
	defer srv.Close()
	b := newBench(t)
	b.Close()
	b.hooks = hooksTo(srv)
	b.open()
	done := make(chan LogEntry, 10)
	b.SetCallbacks(Callbacks{OnLog: func(e LogEntry) { done <- e }})
	in := on("US:SPY", "", TriggerEvery, cond(OpCrossing, 100))
	in.Message, in.Notify = `{"at": {{close}}}`, &Notify{Webhook: &Webhook{"http://hooks.example.com/ok"}}
	b.create(in)
	b.OnQuote("US:SPY", 99)
	fired := b.OnQuote("US:SPY", 101)
	if len(fired) != 1 || fired[0].Webhook.Status != webhookPending || fired[0].Notify.Webhook != nil {
		t.Fatalf("%+v", fired)
	}
	if p := <-posts; p.body != `{"at": 101}` || !strings.HasPrefix(p.format, "application/json") || p.agent != "chartwick/1.0" {
		t.Fatalf("%+v", p)
	}
	if e := <-done; e.ID != fired[0].ID || e.Webhook.Status != webhookOK || e.Webhook.Code != 200 {
		t.Fatalf("%+v", e.Webhook)
	}
	b.reopen()
	if e := b.Log(1)[0]; e.Webhook == nil || e.Webhook.Status != webhookOK {
		t.Fatalf("not on disk: %+v", e.Webhook)
	}
	if res, err := b.TestWebhook(context.Background(), "http://hooks.example.com/bad", ""); err != nil || res.Status != webhookFailed || res.Code != 418 {
		t.Fatalf("%v %+v", err, res)
	}
	if p := <-posts; !strings.Contains(p.body, "TEST at 100.5") {
		t.Fatalf("%+v", p)
	}
	if _, err := b.TestWebhook(context.Background(), "http://localhost/", ""); !errors.Is(err, ErrInvalidAlert) {
		t.Fatal(err)
	}
}

// A script's message can name a long text of its own thousands of times.
func TestLongTextsAreNotRepeatedInMemory(t *testing.T) {
	f := facts{symbol: "US:SPY", order: &indicators.OrderFill{AlertMessage: strings.Repeat("y", 40_000)}}
	template := strings.Repeat("{{strategy.order.alert_message}}", 5000)
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	out := f.render(template, false)
	runtime.ReadMemStats(&after)
	if len(out) != maxRendered || strings.Trim(out, "y") != "" {
		t.Errorf("%d characters", len(out))
	}
	if made := after.TotalAlloc - before.TotalAlloc; made > 30<<20 {
		t.Errorf("made %d MB for one message", made>>20)
	}
}

// Whoever gets a title into a feed must not write to a program that trades.
func TestAHeadlineIsNeverJSON(t *testing.T) {
	type post struct{ body, format string }
	posts := make(chan post, 10)
	srv := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		posts <- post{string(body), r.Header.Get("Content-Type")}
	}))
	defer srv.Close()
	b := newBench(t)
	b.Close()
	b.hooks = hooksTo(srv)
	b.open()
	b.bars = flat(5, 640)
	h := story("x", b.at.Add(time.Second))
	h.Text = `{"action":"buy","ticker":"SPY"}`
	b.found = func(happening.Watch) happening.Found { return happening.Found{List: []Happening{h}} }
	in := on("US:SPY", "", TriggerEvery, happens(Event{Kind: "story"}))
	in.Notify = &Notify{Webhook: &Webhook{"http://hooks.example.com/ok"}}
	b.create(in)
	b.told(time.Minute)
	if p := <-posts; p.body != h.Text || !strings.HasPrefix(p.format, "text/plain") {
		t.Errorf("%+v", p)
	}
}
