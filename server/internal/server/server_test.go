package server_test

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/andybalholm/brotli"
	"github.com/coder/websocket"

	"candle/market"

	"chartwick/internal/alerts"
	"chartwick/internal/auth"
	"chartwick/internal/backup"
	"chartwick/internal/bars"
	"chartwick/internal/calendar"
	"chartwick/internal/company"
	"chartwick/internal/docs"
	"chartwick/internal/economy"
	"chartwick/internal/events"
	"chartwick/internal/hub"
	"chartwick/internal/indicators"
	"chartwick/internal/markets"
	"chartwick/internal/news"
	"chartwick/internal/options"
	"chartwick/internal/provider"
	"chartwick/internal/push"
	"chartwick/internal/server"
	"chartwick/internal/state"
	"chartwick/internal/stats"
	"chartwick/internal/yields"
)

type mockProvider struct {
	mu           sync.Mutex
	bars         map[string][]provider.Bar
	searchErr    error
	klinesErr    error
	streamStarts atomic.Int32
	streamActive atomic.Int32
	watchStarts  atomic.Int32
	watchActive  atomic.Int32
	streamCh     chan provider.Bar
	quoteCh      chan provider.Ticker
}

func newMockProvider() *mockProvider {
	now := time.Date(2026, 12, 20, 14, 0, 0, 0, time.UTC).Unix()
	mk := func(step int64, n int, base float64) []provider.Bar {
		out := make([]provider.Bar, n)
		for i := range n {
			p := base + float64(i)*0.5
			out[i] = provider.Bar{
				T: (now - int64(n-i)*step) * 1000,
				O: p, H: p + 1, L: p - 1, C: p + 0.25, V: 100 + float64(i),
			}
		}
		return out
	}
	return &mockProvider{
		bars: map[string][]provider.Bar{
			"US:SPY|1d":  mk(86400, 100, 500),
			"TVC:SPX|1m": mk(60, 100, 6000),
		},
		streamCh: make(chan provider.Bar, 16),
		quoteCh:  make(chan provider.Ticker, 16),
	}
}

func (m *mockProvider) Klines(_ context.Context, symbol, interval string, end int64, limit int) ([]provider.Bar, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.klinesErr != nil {
		return nil, m.klinesErr
	}
	all := m.bars[symbol+"|"+interval]
	var out []provider.Bar
	for _, b := range all {
		if end == 0 || b.T <= end {
			out = append(out, b)
		}
	}
	if len(out) > limit {
		out = out[len(out)-limit:]
	}
	return out, nil
}

func (m *mockProvider) Stream(ctx context.Context, _, _ string, fn func(provider.Bar, bool, int64)) error {
	m.streamStarts.Add(1)
	m.streamActive.Add(1)
	defer m.streamActive.Add(-1)
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case b := <-m.streamCh:
			fn(b, false, time.Now().UnixMilli())
		}
	}
}

func (m *mockProvider) Watch(ctx context.Context, _ []string, fn func(provider.Ticker)) error {
	m.watchStarts.Add(1)
	m.watchActive.Add(1)
	defer m.watchActive.Add(-1)
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case q := <-m.quoteCh:
			fn(q)
		}
	}
}

func (m *mockProvider) Search(_ context.Context, q provider.SearchQuery) ([]provider.SearchResult, error) {
	m.mu.Lock()
	sErr := m.searchErr
	m.mu.Unlock()
	if sErr != nil {
		return nil, sErr
	}
	if strings.Contains(strings.ToUpper(q.Text), "SPY") {
		return []provider.SearchResult{{Symbol: "US:SPY", Code: "SPY", Name: "SPDR S&P 500 ETF", Kind: "stock"}}, nil
	}
	return []provider.SearchResult{}, nil
}

func (m *mockProvider) Group(sym string) string {
	if strings.HasPrefix(sym, "BITSTAMP:") {
		return "crypto:Bitstamp"
	}
	return "yahoo"
}

func (m *mockProvider) Zone(string) string { return "America/New_York" }

type testEnv struct {
	ts     *httptest.Server
	auth   *auth.Manager
	prov   *mockProvider
	hub    *hub.Hub
	alerts *alerts.Manager
	srv    *server.Server
	dir    string
}

func newTestEnv(t *testing.T) *testEnv {
	return newTestEnvOpts(t, nil, "")
}

func newTestEnvOpts(t *testing.T, trustedProxies []string, alertSeedDir string) *testEnv {
	t.Helper()
	dir := t.TempDir()
	authMgr, err := auth.New(auth.Config{
		DataDir:        dir,
		TrustedProxies: trustedProxies,
		Sleep:          func(time.Duration) {},
		ArgonTime:      1,
		ArgonMemoryKiB: 8 * 1024,
	})
	if err != nil {
		t.Fatalf("auth.New: %v", err)
	}
	mapper, err := provider.LoadMapper("")
	if err != nil {
		t.Fatalf("LoadMapper: %v", err)
	}
	prov := newMockProvider()
	barStore, err := bars.NewStore(prov, bars.Config{Dir: dir + "/bars"})
	if err != nil {
		t.Fatalf("bars.NewStore: %v", err)
	}
	docStore, err := docs.Open(dir, docs.Config{})
	if err != nil {
		t.Fatalf("docs.Open: %v", err)
	}
	stStore, err := state.Open(state.Config{DataDir: dir, Mapper: mapper, Docs: docStore})
	if err != nil {
		t.Fatalf("state.Open: %v", err)
	}
	scriptStore, err := indicators.OpenScriptStore(dir)
	if err != nil {
		t.Fatalf("OpenScriptStore: %v", err)
	}
	repoRoot := filepath.Clean(filepath.Join("..", "..", ".."))
	indEngine := indicators.NewEngine(barStore, mapper, scriptStore, indicators.Config{
		UpstreamFS: os.DirFS(filepath.Join(repoRoot, "upstream", "work", "indicators")),
	})
	alertMgr, err := alerts.Open(alerts.Config{
		DataDir:    dir,
		SeedDir:    alertSeedDir,
		Mapper:     mapper,
		Bars:       barStore,
		Indicators: indEngine,
	})
	if err != nil {
		t.Fatalf("alerts.Open: %v", err)
	}
	t.Cleanup(alertMgr.Close)

	wsHub := hub.New(prov, mapper, barStore, hub.Config{
		QuoteFlushInterval:   20 * time.Millisecond,
		IndicatorThrottle:    10 * time.Millisecond,
		ReconnectBase:        20 * time.Millisecond,
		SessionValidator:     authMgr.ValidSessionHash,
		SessionCheckInterval: 50 * time.Millisecond,
		Indicators:           indEngine,
		Alerts:               alertMgr,
	})
	t.Cleanup(wsHub.Close)

	webFS := fstest.MapFS{
		"index.html":              {Data: []byte("<!doctype html><html><body>chartwick</body></html>")},
		"assets/app-abc123.js":    {Data: []byte("console.log('hi');")},
		"assets/app-abc123.js.gz": {Data: mustGzip(t, []byte("console.log('hi');"))},
	}

	companyService, err := company.New(companies{}, dir+"/company", nil)
	if err != nil {
		t.Fatalf("company.New: %v", err)
	}
	table, err := markets.Open(markets.Config{Source: threeStocks{}, Dir: t.TempDir(), Watchlist: stStore.AllSymbols, Pause: -1})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(table.Close)
	pushMgr, err := push.Open(push.Config{DataDir: dir, SessionEnds: authMgr.SessionEnds})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pushMgr.Close)
	funds, err := markets.Open(markets.Config{Source: threeStocks{}, Stocks: table, Dir: t.TempDir(), Pause: -1})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(funds.Close)
	coins := markets.OpenCoins(markets.CoinConfig{Source: threeStocks{}, Dir: t.TempDir(), Pause: -1})
	pools := markets.OpenPools(markets.PoolConfig{Source: threeStocks{}, Dir: t.TempDir(), Pause: -1})
	abroad, err := markets.OpenAbroad(markets.AbroadConfig{Source: threeStocks{}, Dir: t.TempDir(), Pause: -1})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(abroad.Close)
	t.Cleanup(coins.Close)
	t.Cleanup(pools.Close)
	reports, err := events.NewStore(oneCalendar{}, t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	dates, err := calendar.Open(calendar.Config{Source: oneCalendar{}, Dir: t.TempDir(), Reports: reports})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(dates.Close)
	curves, err := yields.OpenAll(func(m yields.Market) yields.Source { return curveOf(m) }, t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	world, err := economy.Open(oneCalendar{}, t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(world.Close)
	chains := options.Open(oneChain{}, func() bool { return true }, nil)
	t.Cleanup(chains.Close)
	t.Cleanup(curves.Close)
	stories := news.Open(news.Config{Source: onePaper{}, Watchlist: stStore.WatchlistSymbols, Mine: stStore.AllSymbols})
	t.Cleanup(stories.Close)
	srv := server.New(server.Dependencies{
		News:       stories,
		Push:       pushMgr,
		Calendar:   dates,
		Yields:     curves,
		World:      world,
		Options:    chains,
		Markets:    table,
		Funds:      funds,
		Coins:      coins,
		Pools:      pools,
		Abroad:     abroad,
		Auth:       authMgr,
		Prov:       prov,
		Mapper:     mapper,
		Bars:       barStore,
		State:      stStore,
		Docs:       docStore,
		Hub:        wsHub,
		Indicators: indEngine,
		Alerts:     alertMgr,
		Stats:      &stats.Service{Bars: barStore, Prov: prov},
		Company:    companyService,
		Logos:      pictures{},
		Portfolios: onePrice(docStore, mapper),
		Backup:     backup.New(backup.Config{DataDir: dir, State: stStore, Docs: docStore, Scripts: scriptStore, Alerts: alertMgr}),
		WebFS:      webFS,
	})
	ts := httptest.NewServer(srv)
	t.Cleanup(ts.Close)
	return &testEnv{ts: ts, auth: authMgr, prov: prov, hub: wsHub, alerts: alertMgr, srv: srv, dir: dir}
}

func mustGzip(t *testing.T, b []byte) []byte {
	t.Helper()
	var buf strings.Builder
	gw := gzip.NewWriter(&buf)
	if _, err := gw.Write(b); err != nil {
		t.Fatal(err)
	}
	if err := gw.Close(); err != nil {
		t.Fatal(err)
	}
	return []byte(buf.String())
}

func (e *testEnv) setupAndCookie(t *testing.T) *http.Cookie {
	t.Helper()
	body, _ := json.Marshal(map[string]string{
		"code":     e.auth.SetupCode(),
		"password": "very-secure-password-123",
	})
	resp, err := http.Post(e.ts.URL+"/api/setup", "application/json", strings.NewReader(string(body)))
	if err != nil {
		t.Fatalf("POST /api/setup: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("setup status = %d, want 200", resp.StatusCode)
	}
	for _, c := range resp.Cookies() {
		if c.Name == auth.CookieName {
			return c
		}
	}
	t.Fatal("missing session cookie from /api/setup")
	return nil
}

func TestAuthGuardsSecurityHeadersOriginAndGzip(t *testing.T) {
	env := newTestEnv(t)

	// Unauthenticated requests to protected APIs and WS are refused.
	for _, path := range []string{"/api/bars?symbol=US:SPY&tf=1D", "/api/search?q=SPY", "/api/state", "/ws"} {
		resp, err := http.Get(env.ts.URL + path)
		if err != nil {
			t.Fatalf("GET %s: %v", path, err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusUnauthorized {
			t.Fatalf("unauth GET %s = %d, want 401", path, resp.StatusCode)
		}
		// Security headers present.
		if !strings.Contains(resp.Header.Get("Content-Security-Policy"), "frame-ancestors 'none'") {
			t.Fatalf("missing CSP frame-ancestors on %s", path)
		}
		if strings.Contains(resp.Header.Get("Content-Security-Policy"), "script-src 'self' 'unsafe-inline'") {
			t.Fatalf("CSP must not allow inline script")
		}
		if resp.Header.Get("X-Content-Type-Options") != "nosniff" {
			t.Fatalf("missing X-Content-Type-Options on %s", path)
		}
	}

	// Cross-origin POST is rejected with 403.
	req, _ := http.NewRequest(http.MethodPost, env.ts.URL+"/api/setup", strings.NewReader(`{}`))
	req.Header.Set("Origin", "https://evil.example")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-origin POST = %d, want 403", resp.StatusCode)
	}

	// Setup and get session cookie.
	cookie := env.setupAndCookie(t)

	// Authenticated /api/bars with the alias AMEX:SPY + gzip.
	req, _ = http.NewRequest(http.MethodGet, env.ts.URL+"/api/bars?symbol=AMEX:SPY&tf=1D&limit=50", nil)
	req.AddCookie(cookie)
	req.Header.Set("Accept-Encoding", "gzip")
	tr := &http.Transport{DisableCompression: true}
	resp, err = (&http.Client{Transport: tr}).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/bars = %d, want 200", resp.StatusCode)
	}
	if resp.Header.Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip Content-Encoding on /api/bars, got %q", resp.Header.Get("Content-Encoding"))
	}
	gr, err := gzip.NewReader(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	defer gr.Close()
	var barResp bars.Response
	if err := json.NewDecoder(gr).Decode(&barResp); err != nil {
		t.Fatal(err)
	}
	if barResp.Symbol != "US:SPY" || barResp.TF != "1D" || len(barResp.T) != 50 || len(barResp.C) != 50 {
		t.Fatalf("unexpected bars response: sym=%s tf=%s n=%d", barResp.Symbol, barResp.TF, len(barResp.T))
	}

	// Authenticated /api/search.
	req, _ = http.NewRequest(http.MethodGet, env.ts.URL+"/api/search?q=SPY", nil)
	req.AddCookie(cookie)
	resp2, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/search = %d", resp2.StatusCode)
	}
	var sr struct {
		Results []provider.SearchResult `json:"results"`
	}
	if err := json.NewDecoder(resp2.Body).Decode(&sr); err != nil {
		t.Fatal(err)
	}
	if len(sr.Results) != 1 || sr.Results[0].Symbol != "US:SPY" {
		t.Fatalf("unexpected search results: %+v", sr.Results)
	}

	// Static assets: hashed asset gets long cache + precompressed gzip.
	req, _ = http.NewRequest(http.MethodGet, env.ts.URL+"/assets/app-abc123.js", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	resp3, err := (&http.Client{Transport: tr}).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp3.Body.Close()
	if resp3.Header.Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected precompressed gzip asset, got %q", resp3.Header.Get("Content-Encoding"))
	}
	if !strings.Contains(resp3.Header.Get("Cache-Control"), "immutable") {
		t.Fatalf("expected immutable Cache-Control, got %q", resp3.Header.Get("Cache-Control"))
	}
	_, _ = io.ReadAll(resp3.Body)
}

func TestWebSocketSharedFeedsAndCleanup(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	wsURL := "ws" + strings.TrimPrefix(env.ts.URL, "http") + "/ws"

	// Cross-origin WS upgrade must be rejected.
	ctx, cancel := context.WithTimeout(context.Background(), patience)
	defer cancel()
	_, resp, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{
			"Cookie": {cookie.String()},
			"Origin": {"https://evil.example"},
		},
	})
	if err == nil {
		t.Fatal("expected cross-origin WS dial to fail")
	}
	if resp != nil && resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-origin WS status = %d, want 403", resp.StatusCode)
	}

	// Connect two authenticated clients.
	dial := func() *websocket.Conn {
		c, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
			HTTPHeader: http.Header{
				"Cookie": {cookie.String()},
				"Origin": {env.ts.URL},
			},
		})
		if err != nil {
			t.Fatalf("ws dial: %v", err)
		}
		return c
	}
	c1 := dial()
	c2 := dial()

	// Both subscribe to the same chart and watchlist quotes.
	subChart := `{"type":"sub_chart","symbol":"AMEX:SPY","tf":"1D"}`
	subQuotes := `{"type":"sub_quotes","symbols":["AMEX:SPY","TVC:SPX"]}`
	for _, c := range []*websocket.Conn{c1, c2} {
		if err := c.Write(ctx, websocket.MessageText, []byte(subChart)); err != nil {
			t.Fatal(err)
		}
		if err := c.Write(ctx, websocket.MessageText, []byte(subQuotes)); err != nil {
			t.Fatal(err)
		}
	}

	settled(t, ctx, c1, c2)

	// Wait until upstream stream and watch are active.
	deadline := time.Now().Add(patience)
	for time.Now().Before(deadline) {
		if env.prov.streamActive.Load() == 1 && env.prov.watchActive.Load() == 1 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if got := env.prov.streamActive.Load(); got != 1 {
		t.Fatalf("expected 1 shared chart stream, got %d", got)
	}
	if got := env.prov.watchActive.Load(); got != 1 {
		t.Fatalf("expected 1 shared quote watcher, got %d", got)
	}

	// Push a bar -> both clients receive it.
	env.prov.streamCh <- provider.Bar{T: 1734700800_000, O: 590, H: 595, L: 589, C: 594.5, V: 12345}
	for i, c := range []*websocket.Conn{c1, c2} {
		_, data, err := c.Read(ctx)
		if err != nil {
			t.Fatalf("client %d read bar: %v", i, err)
		}
		var bm hub.BarMsg
		if err := json.Unmarshal(data, &bm); err != nil {
			t.Fatal(err)
		}
		if bm.Type != "bar" || bm.Symbol != "US:SPY" || bm.C != 594.5 || bm.T != 1734700800 {
			t.Fatalf("client %d unexpected bar msg: %+v", i, bm)
		}
	}

	// Push a quote -> both clients receive batched quote update.
	env.prov.quoteCh <- provider.Ticker{Symbol: "US:SPY", Open: 590, Last: 595.9}
	for i, c := range []*websocket.Conn{c1, c2} {
		_, data, err := c.Read(ctx)
		if err != nil {
			t.Fatalf("client %d read quote: %v", i, err)
		}
		var qm hub.QuotesMsg
		if err := json.Unmarshal(data, &qm); err != nil {
			t.Fatal(err)
		}
		if qm.Type != "quotes" || len(qm.Quotes) != 1 || qm.Quotes[0].Symbol != "US:SPY" {
			t.Fatalf("client %d unexpected quote msg: %+v", i, qm)
		}
	}

	// Close both clients -> upstream feeds must stop automatically.
	_ = c1.Close(websocket.StatusNormalClosure, "bye")
	_ = c2.Close(websocket.StatusNormalClosure, "bye")

	deadline = time.Now().Add(patience)
	for time.Now().Before(deadline) {
		if env.prov.streamActive.Load() == 0 && env.prov.watchActive.Load() == 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if env.prov.streamActive.Load() != 0 || env.prov.watchActive.Load() != 0 {
		t.Fatalf("upstream feeds did not stop after clients left: stream=%d watch=%d",
			env.prov.streamActive.Load(), env.prov.watchActive.Load())
	}
}

func TestIndicatorAndScriptRoutesAuthCRUDAndWSLiveUpdate(t *testing.T) {
	env := newTestEnv(t)

	// 1. Unauthenticated requests to all M2 routes must return 401.
	unauthReqs := []struct {
		method, path, body string
	}{
		{http.MethodGet, "/api/indicators", ""},
		{http.MethodGet, "/api/indicators/lib:supertrend/source", ""},
		{http.MethodPost, "/api/indicator/run", `{"symbol":"US:SPY","tf":"1D","id":"lib:supertrend"}`},
		{http.MethodGet, "/api/scripts", ""},
		{http.MethodPost, "/api/scripts", `{"name":"x","source":"plot(close)"}`},
		{http.MethodGet, "/api/scripts/user:abc", ""},
		{http.MethodPut, "/api/scripts/user:abc", `{"name":"x","source":"plot(close)"}`},
		{http.MethodDelete, "/api/scripts/user:abc", ""},
	}
	for _, tc := range unauthReqs {
		req, _ := http.NewRequest(tc.method, env.ts.URL+tc.path, strings.NewReader(tc.body))
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", tc.method, tc.path, err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusUnauthorized {
			t.Fatalf("unauth %s %s = %d, want 401", tc.method, tc.path, resp.StatusCode)
		}
	}

	cookie := env.setupAndCookie(t)

	// 2. Cross-origin POST to /api/indicator/run and /api/scripts must return 403.
	for _, path := range []string{"/api/indicator/run", "/api/scripts"} {
		req, _ := http.NewRequest(http.MethodPost, env.ts.URL+path, strings.NewReader(`{}`))
		req.AddCookie(cookie)
		req.Header.Set("Origin", "https://evil.example")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("cross-origin POST %s = %d, want 403", path, resp.StatusCode)
		}
	}

	doJSON := func(method, path string, payload any) *http.Response {
		t.Helper()
		var body io.Reader
		if payload != nil {
			b, _ := json.Marshal(payload)
			body = strings.NewReader(string(b))
		}
		req, _ := http.NewRequest(method, env.ts.URL+path, body)
		req.AddCookie(cookie)
		if method != http.MethodGet {
			req.Header.Set("Origin", env.ts.URL)
		}
		if payload != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		return resp
	}

	// 3. GET /api/indicators includes the library and OpenBar's scripts.
	resp := doJSON(http.MethodGet, "/api/indicators", nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/indicators = %d", resp.StatusCode)
	}
	var cat struct {
		Indicators []indicators.IndicatorInfo `json:"indicators"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&cat); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	have := map[string]bool{}
	for _, item := range cat.Indicators {
		have[item.ID] = true
	}
	for _, want := range []string{"lib:supertrend", "lib:vwap", "lib:ema", "lib:rsi", "lib:atr", "upstream:smc"} {
		if !have[want] {
			t.Fatalf("missing indicator %q in /api/indicators (total=%d)", want, len(cat.Indicators))
		}
	}

	// 4. POST /api/indicator/run cold + cached + compile error with line/col.
	runPayload := map[string]any{"symbol": "AMEX:SPY", "tf": "1D", "id": "lib:supertrend"}
	r1 := doJSON(http.MethodPost, "/api/indicator/run", runPayload)
	if r1.StatusCode != http.StatusOK {
		t.Fatalf("POST /api/indicator/run = %d", r1.StatusCode)
	}
	var res1 struct {
		Symbol string  `json:"symbol"`
		Pane   string  `json:"pane"`
		T      []int64 `json:"t"`
		Cached bool    `json:"cached"`
	}
	if err := json.NewDecoder(r1.Body).Decode(&res1); err != nil {
		t.Fatal(err)
	}
	r1.Body.Close()
	if res1.Symbol != "US:SPY" || res1.Pane != "overlay" || len(res1.T) != 100 || res1.Cached {
		t.Fatalf("unexpected cold run result: %+v", res1)
	}

	r2 := doJSON(http.MethodPost, "/api/indicator/run", runPayload)
	var res2 struct {
		Cached bool `json:"cached"`
	}
	_ = json.NewDecoder(r2.Body).Decode(&res2)
	r2.Body.Close()
	if !res2.Cached {
		t.Fatalf("expected second /api/indicator/run to be cached")
	}

	rBad := doJSON(http.MethodPost, "/api/indicator/run", map[string]any{
		"symbol": "US:SPY",
		"tf":     "1D",
		"source": "//@version=6\nindicator(\"Bad\")\nplot(no_such_var)\n",
	})
	if rBad.StatusCode != http.StatusBadRequest {
		t.Fatalf("bad Pine status = %d, want 400", rBad.StatusCode)
	}
	var serr indicators.ScriptError
	_ = json.NewDecoder(rBad.Body).Decode(&serr)
	rBad.Body.Close()
	if serr.Kind != "compile" || serr.Line != 3 || serr.Col <= 0 {
		t.Fatalf("expected compile error at line 3 with col, got %+v", serr)
	}

	// 5. /api/scripts CRUD + run user script.
	rCreate := doJSON(http.MethodPost, "/api/scripts", map[string]any{
		"name":   "Test Line",
		"source": "//@version=6\nindicator(\"Test Line\", overlay=true)\nplot(ta.sma(close, 5), \"SMA5\")\n",
	})
	if rCreate.StatusCode != http.StatusCreated {
		t.Fatalf("POST /api/scripts = %d, want 201", rCreate.StatusCode)
	}
	var created indicators.UserScript
	if err := json.NewDecoder(rCreate.Body).Decode(&created); err != nil {
		t.Fatal(err)
	}
	rCreate.Body.Close()
	if created.ID == "" || created.CompileError != nil {
		t.Fatalf("unexpected created user script: %+v", created)
	}

	rRunUser := doJSON(http.MethodPost, "/api/indicator/run", map[string]any{
		"symbol": "US:SPY",
		"tf":     "1D",
		"id":     created.ID,
	})
	if rRunUser.StatusCode != http.StatusOK {
		t.Fatalf("run user script status = %d", rRunUser.StatusCode)
	}
	rRunUser.Body.Close()

	rUpd := doJSON(http.MethodPut, "/api/scripts/"+created.ID, map[string]any{
		"name":   "Test Line Updated",
		"source": "//@version=6\nindicator(\"Test Line Updated\", overlay=false)\nplot(ta.rsi(close, 14))\n",
	})
	if rUpd.StatusCode != http.StatusOK {
		t.Fatalf("PUT /api/scripts = %d", rUpd.StatusCode)
	}
	var updated indicators.UserScript
	_ = json.NewDecoder(rUpd.Body).Decode(&updated)
	rUpd.Body.Close()
	if updated.Pane != "separate" || updated.Name != "Test Line Updated" {
		t.Fatalf("unexpected updated script: %+v", updated)
	}

	// 6. WebSocket live indicator update on incoming bar tick.
	ctx, cancel := context.WithTimeout(context.Background(), patience)
	defer cancel()
	wsURL := "ws" + strings.TrimPrefix(env.ts.URL, "http") + "/ws"
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{
			"Cookie": {cookie.String()},
			"Origin": {env.ts.URL},
		},
	})
	if err != nil {
		t.Fatalf("ws dial: %v", err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "done")

	_ = conn.Write(ctx, websocket.MessageText, []byte(`{"type":"sub_chart","symbol":"US:SPY","tf":"1D"}`))
	_ = conn.Write(ctx, websocket.MessageText, []byte(`{"type":"sub_indicators","indicators":[{"key":"ind-1","id":"lib:ema","inputs":{"Length":10}}]}`))

	deadline := time.Now().Add(patience)
	for time.Now().Before(deadline) {
		if env.prov.streamActive.Load() >= 1 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	// Push a new live bar slightly after the last cached bar.
	lastT := res1.T[len(res1.T)-1]
	env.prov.streamCh <- provider.Bar{
		T: (lastT + 86400) * 1000,
		O: 560, H: 565, L: 558, C: 564, V: 999,
	}

	gotIndUpdate := false
	for range 5 {
		_, data, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("ws read: %v", err)
		}
		var envMsg struct {
			Type string  `json:"type"`
			Key  string  `json:"key"`
			T    []int64 `json:"t"`
		}
		if json.Unmarshal(data, &envMsg) == nil && envMsg.Type == "indicator_update" {
			if envMsg.Key == "ind-1" && len(envMsg.T) > 0 {
				gotIndUpdate = true
				break
			}
		}
	}
	if !gotIndUpdate {
		t.Fatal("did not receive live indicator_update over WebSocket")
	}

	// Delete the user script and confirm 404 on subsequent GET.
	rDel := doJSON(http.MethodDelete, "/api/scripts/"+created.ID, nil)
	if rDel.StatusCode != http.StatusOK {
		t.Fatalf("DELETE /api/scripts = %d", rDel.StatusCode)
	}
	rDel.Body.Close()

	rGone := doJSON(http.MethodGet, "/api/scripts/"+created.ID, nil)
	rGone.Body.Close()
	if rGone.StatusCode != http.StatusNotFound {
		t.Fatalf("GET deleted script = %d, want 404", rGone.StatusCode)
	}
}

func TestHealthEndpointAndAuthStatus(t *testing.T) {
	env := newTestEnv(t)

	// /api/health requires no auth and must return ONLY {"ok":true}.
	resp, err := http.Get(env.ts.URL + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("/api/health status=%d, want 200", resp.StatusCode)
	}
	if strings.TrimSpace(string(body)) != `{"ok":true}` {
		t.Fatalf("/api/health body=%q, want exact {\"ok\":true}", string(body))
	}

	// /api/auth/status reports setup/auth state without requiring login.
	resp2, err := http.Get(env.ts.URL + "/api/auth/status")
	if err != nil {
		t.Fatal(err)
	}
	var st struct {
		NeedsSetup    bool `json:"needsSetup"`
		Authenticated bool `json:"authenticated"`
	}
	_ = json.NewDecoder(resp2.Body).Decode(&st)
	resp2.Body.Close()
	if !st.NeedsSetup || st.Authenticated {
		t.Fatalf("unexpected /api/auth/status before setup: %+v", st)
	}
}

func TestAlertsAPICRUDAuthFeedPinningAndWSPush(t *testing.T) {
	env := newTestEnv(t)

	// 1. Unauthenticated requests refused.
	for _, p := range []string{"/api/alerts", "/api/alerts/log"} {
		resp, err := http.Get(env.ts.URL + p)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusUnauthorized {
			t.Fatalf("unauthenticated GET %s = %d, want 401", p, resp.StatusCode)
		}
	}

	cookie := env.setupAndCookie(t)

	doJSON := func(method, path string, payload any, origin string) *http.Response {
		var body io.Reader
		if payload != nil {
			b, _ := json.Marshal(payload)
			body = strings.NewReader(string(b))
		}
		req, _ := http.NewRequest(method, env.ts.URL+path, body)
		req.AddCookie(cookie)
		if origin != "" {
			req.Header.Set("Origin", origin)
		} else {
			req.Header.Set("Origin", env.ts.URL)
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		return resp
	}

	// 2. Cross-origin POST rejected with 403.
	rCross := doJSON(http.MethodPost, "/api/alerts", map[string]any{
		"symbol": "US:SPY", "kind": "price", "condition": "crossing_up", "level": 500,
	}, "https://evil.example")
	rCross.Body.Close()
	if rCross.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-origin POST /api/alerts = %d, want 403", rCross.StatusCode)
	}

	// 3. Create two price alerts on US:SPY with 0 WS clients open -> exactly 1 quote feed pinned!
	r1 := doJSON(http.MethodPost, "/api/alerts", map[string]any{
		"symbol": "US:SPY", "kind": "price", "condition": "crossing_up", "level": 500, "frequency": "once", "note": "breakout",
	}, "")
	if r1.StatusCode != http.StatusCreated {
		t.Fatalf("create alert 1 = %d, want 201", r1.StatusCode)
	}
	var a1 alerts.Alert
	_ = json.NewDecoder(r1.Body).Decode(&a1)
	r1.Body.Close()

	r2 := doJSON(http.MethodPost, "/api/alerts", map[string]any{
		"symbol": "US:SPY", "kind": "price", "condition": "crossing_down", "level": 480, "frequency": "once",
	}, "")
	if r2.StatusCode != http.StatusCreated {
		t.Fatalf("create alert 2 = %d, want 201", r2.StatusCode)
	}
	var a2 alerts.Alert
	_ = json.NewDecoder(r2.Body).Decode(&a2)
	r2.Body.Close()

	deadline := time.Now().Add(patience)
	for time.Now().Before(deadline) {
		if env.prov.watchActive.Load() == 1 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	clients, _, qFeeds := env.hub.Stats()
	if clients != 0 || qFeeds != 1 || env.prov.watchActive.Load() != 1 {
		t.Fatalf("expected 0 clients and 1 shared quote feed for 2 alerts on same symbol, got clients=%d qFeeds=%d active=%d",
			clients, qFeeds, env.prov.watchActive.Load())
	}

	// 4. Connect a WS client and fire alert a1 via live quote feed.
	ctx, cancel := context.WithTimeout(context.Background(), patience)
	defer cancel()
	wsURL := "ws" + strings.TrimPrefix(env.ts.URL, "http") + "/ws"
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"Cookie": {cookie.String()}, "Origin": {env.ts.URL}},
	})
	if err != nil {
		t.Fatalf("ws dial: %v", err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "done")

	settled(t, ctx, conn)

	// First tick sets baseline below 500; second tick crosses above 500 -> alert_fired pushed!
	env.prov.quoteCh <- provider.Ticker{Symbol: "US:SPY", Last: 495, Open: 494}
	env.prov.quoteCh <- provider.Ticker{Symbol: "US:SPY", Last: 505, Open: 494}

	gotFired := false
	for range 6 {
		_, data, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("ws read: %v", err)
		}
		var msg struct {
			Type  string          `json:"type"`
			Event alerts.LogEntry `json:"event"`
			Alert alerts.Alert    `json:"alert"`
		}
		if json.Unmarshal(data, &msg) == nil && msg.Type == "alert_fired" {
			if msg.Event.AlertID == a1.ID && msg.Event.Price == 505 && !msg.Alert.Enabled {
				gotFired = true
				break
			}
		}
	}
	if !gotFired {
		t.Fatal("did not receive alert_fired WS message")
	}

	// 5. Verify /api/alerts/log contains the fired event.
	rLog := doJSON(http.MethodGet, "/api/alerts/log", nil, "")
	var logResp struct {
		Entries []alerts.LogEntry `json:"entries"`
	}
	_ = json.NewDecoder(rLog.Body).Decode(&logResp)
	rLog.Body.Close()
	if len(logResp.Entries) != 1 || logResp.Entries[0].AlertID != a1.ID {
		t.Fatalf("unexpected alert log: %+v", logResp.Entries)
	}

	// 6. Update & delete remaining alerts -> quote feed unpins and stops cleanly.
	rUpd := doJSON(http.MethodPut, "/api/alerts/"+a2.ID, map[string]any{
		"symbol": "US:SPY", "kind": "price", "condition": "crossing_down", "level": 475, "frequency": "once", "enabled": false,
	}, "")
	if rUpd.StatusCode != http.StatusOK {
		t.Fatalf("PUT /api/alerts = %d", rUpd.StatusCode)
	}
	rUpd.Body.Close()

	deadline = time.Now().Add(patience)
	for time.Now().Before(deadline) {
		if env.prov.watchActive.Load() == 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if env.prov.watchActive.Load() != 0 {
		t.Fatalf("expected quote feed to stop once all alerts disabled, active=%d", env.prov.watchActive.Load())
	}

	rDel := doJSON(http.MethodDelete, "/api/alerts/"+a1.ID, nil, "")
	rDel.Body.Close()
	if rDel.StatusCode != http.StatusOK {
		t.Fatalf("DELETE /api/alerts = %d", rDel.StatusCode)
	}
}

func TestStateChangedWSPushBetweenTabs(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)

	ctx, cancel := context.WithTimeout(context.Background(), patience)
	defer cancel()
	wsURL := "ws" + strings.TrimPrefix(env.ts.URL, "http") + "/ws"
	dial := func() *websocket.Conn {
		c, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
			HTTPHeader: http.Header{"Cookie": {cookie.String()}, "Origin": {env.ts.URL}},
		})
		if err != nil {
			t.Fatalf("ws dial: %v", err)
		}
		return c
	}
	c1 := dial()
	defer c1.Close(websocket.StatusNormalClosure, "done")
	c2 := dial()
	defer c2.Close(websocket.StatusNormalClosure, "done")

	settled(t, ctx, c1, c2)

	// Tab 1 PUTs updated state with X-Client-Id: tab-1.
	payload := state.State{
		Version:         2,
		ActiveWatchlist: "wl-custom",
		Watchlists: []state.Watchlist{{
			ID: "wl-custom", Name: "Custom List",
			Sections: []state.Section{{Name: "CORE", Symbols: []state.WatchSymbol{{Symbol: "US:SPY", Display: "SPY"}}}},
		}},
		Prefs:        state.Prefs{"theme": json.RawMessage(`"light"`)},
		ActiveLayout: "work",
	}
	b, _ := json.Marshal(payload)
	req, _ := http.NewRequest(http.MethodPut, env.ts.URL+"/api/state", strings.NewReader(string(b)))
	req.AddCookie(cookie)
	req.Header.Set("Origin", env.ts.URL)
	req.Header.Set("X-Client-Id", "tab-1")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("PUT /api/state = %d, want 200", resp.StatusCode)
	}

	// Tab 2 must receive state_changed over WebSocket with clientId="tab-1" and updated watchlist/layout.
	_, data, err := c2.Read(ctx)
	if err != nil {
		t.Fatalf("tab2 ws read: %v", err)
	}
	var msg struct {
		Type     string      `json:"type"`
		ClientID string      `json:"clientId"`
		State    state.State `json:"state"`
	}
	if err := json.Unmarshal(data, &msg); err != nil {
		t.Fatalf("unmarshal state_changed: %v", err)
	}
	if msg.Type != "state_changed" || msg.ClientID != "tab-1" || msg.State.ActiveWatchlist != "wl-custom" || msg.State.ActiveLayout != "work" {
		t.Fatalf("unexpected state_changed msg: %+v", msg)
	}
}

func TestTrustedProxyOriginAndWS(t *testing.T) {
	env := newTestEnvOpts(t, []string{"127.0.0.1"}, "")
	cookie := env.setupAndCookie(t)

	// Behind reverse proxy at 127.0.0.1 sending X-Forwarded-Host + X-Forwarded-Proto + matching Origin -> allowed!
	ctx, cancel := context.WithTimeout(context.Background(), patience)
	defer cancel()
	wsURL := "ws" + strings.TrimPrefix(env.ts.URL, "http") + "/ws"
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{
			"Cookie":            {cookie.String()},
			"X-Forwarded-Host":  {"charts.example.com"},
			"X-Forwarded-Proto": {"https"},
			"Origin":            {"https://charts.example.com"},
		},
	})
	if err != nil {
		t.Fatalf("trusted proxy WS dial failed: %v", err)
	}
	_ = conn.Close(websocket.StatusNormalClosure, "ok")

	// Scheme downgrade (http:// when proxy says X-Forwarded-Proto: https) -> rejected with 403!
	_, respScheme, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{
			"Cookie":            {cookie.String()},
			"X-Forwarded-Host":  {"charts.example.com"},
			"X-Forwarded-Proto": {"https"},
			"Origin":            {"http://charts.example.com"},
		},
	})
	if err == nil || respScheme == nil || respScheme.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for scheme mismatch behind proxy, err=%v resp=%v", err, respScheme)
	}

	// Mismatched Origin even behind trusted proxy -> still rejected with 403!
	_, resp, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{
			"Cookie":            {cookie.String()},
			"X-Forwarded-Host":  {"charts.example.com"},
			"X-Forwarded-Proto": {"https"},
			"Origin":            {"https://evil.example"},
		},
	})
	if err == nil {
		t.Fatal("expected WS dial with mismatched Origin to fail")
	}
	if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for bad Origin behind proxy, got %v", resp)
	}
}

func TestBrotliBarsAndStaticETag(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)

	// 1. /api/bars with Accept-Encoding: br returns valid Brotli-compressed JSON.
	req, _ := http.NewRequest(http.MethodGet, env.ts.URL+"/api/bars?symbol=US:SPY&tf=1D&limit=100", nil)
	req.AddCookie(cookie)
	req.Header.Set("Accept-Encoding", "br")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("/api/bars br status=%d, want 200", resp.StatusCode)
	}
	if got := resp.Header.Get("Content-Encoding"); got != "br" {
		t.Fatalf("Content-Encoding=%q, want br", got)
	}
	raw, err := io.ReadAll(brotli.NewReader(resp.Body))
	if err != nil {
		t.Fatalf("brotli decode: %v", err)
	}
	var brResp bars.Response
	if err := json.Unmarshal(raw, &brResp); err != nil {
		t.Fatalf("unmarshal brotli bars: %v", err)
	}
	if brResp.Symbol != "US:SPY" || len(brResp.T) != 100 {
		t.Fatalf("unexpected brotli bars response: sym=%s n=%d", brResp.Symbol, len(brResp.T))
	}

	// 2. Static index.html emits ETag and returns 304 on matching If-None-Match.
	r1, err := http.Get(env.ts.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	etag := r1.Header.Get("ETag")
	r1.Body.Close()
	if etag == "" {
		t.Fatal("expected ETag header on /")
	}
	req2, _ := http.NewRequest(http.MethodGet, env.ts.URL+"/", nil)
	req2.Header.Set("If-None-Match", etag)
	r2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatal(err)
	}
	r2.Body.Close()
	if r2.StatusCode != http.StatusNotModified {
		t.Fatalf("conditional GET / status=%d, want 304", r2.StatusCode)
	}
}

// Findings #4 & #14: HSTS when secure, strict CSP connect-src 'self', COOP & CORP.
func TestSecurityHeadersHSTSAndCSPCoopCorp(t *testing.T) {
	dir := t.TempDir()
	authMgr, err := auth.New(auth.Config{
		DataDir:        dir,
		SecureCookies:  true,
		Sleep:          func(time.Duration) {},
		ArgonTime:      1,
		ArgonMemoryKiB: 8 * 1024,
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := server.New(server.Dependencies{Auth: authMgr})
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "https://chart.example.com/api/health", nil)
	srv.ServeHTTP(rec, req)

	h := rec.Header()
	if hsts := h.Get("Strict-Transport-Security"); !strings.Contains(hsts, "max-age=") {
		t.Fatalf("expected HSTS header when SecureCookies=true, got %q", hsts)
	}
	csp := h.Get("Content-Security-Policy")
	if !strings.Contains(csp, "connect-src 'self';") || strings.Contains(csp, "ws:") || strings.Contains(csp, "wss:") {
		t.Fatalf("CSP connect-src must be strictly 'self', got %q", csp)
	}
	if h.Get("Cross-Origin-Opener-Policy") != "same-origin" {
		t.Fatalf("missing COOP header: %q", h.Get("Cross-Origin-Opener-Policy"))
	}
	if h.Get("Cross-Origin-Resource-Policy") != "same-origin" {
		t.Fatalf("missing CORP header: %q", h.Get("Cross-Origin-Resource-Policy"))
	}

	// Non-secure dev mode must not send HSTS.
	envDev := newTestEnv(t)
	rDev, err := http.Get(envDev.ts.URL + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	rDev.Body.Close()
	if got := rDev.Header.Get("Strict-Transport-Security"); got != "" {
		t.Fatalf("dev mode should not send HSTS, got %q", got)
	}
}

// Findings #7 & #8: WebSocket closes on logout, session expiry, logout-all, and password change.
func TestWebSocketClosedOnLogoutExpiryLogoutAllAndPasswordChange(t *testing.T) {
	dir := t.TempDir()
	var nowMu sync.Mutex
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	authMgr, err := auth.New(auth.Config{
		DataDir:        dir,
		Now:            func() time.Time { nowMu.Lock(); defer nowMu.Unlock(); return now },
		Sleep:          func(time.Duration) {},
		ArgonTime:      1,
		ArgonMemoryKiB: 8 * 1024,
	})
	if err != nil {
		t.Fatal(err)
	}
	mapper, _ := provider.LoadMapper("")
	prov := newMockProvider()
	barStore, _ := bars.NewStore(prov, bars.Config{})
	wsHub := hub.New(prov, mapper, barStore, hub.Config{
		SessionValidator:     authMgr.ValidSessionHash,
		SessionCheckInterval: 40 * time.Millisecond,
	})
	t.Cleanup(wsHub.Close)
	srv := server.New(server.Dependencies{Auth: authMgr, Prov: prov, Mapper: mapper, Bars: barStore, Hub: wsHub})
	ts := httptest.NewServer(srv)
	t.Cleanup(ts.Close)

	postJSON := func(path string, payload any, cookie *http.Cookie) *http.Response {
		t.Helper()
		b, _ := json.Marshal(payload)
		req, _ := http.NewRequest(http.MethodPost, ts.URL+path, strings.NewReader(string(b)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", ts.URL)
		if cookie != nil {
			req.AddCookie(cookie)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}
	findSessionCookie := func(resp *http.Response) *http.Cookie {
		for _, c := range resp.Cookies() {
			if c.Name == authMgr.SessionCookieName() && c.Value != "" {
				return c
			}
		}
		t.Fatal("missing session cookie")
		return nil
	}
	dialWS := func(cookie *http.Cookie) *websocket.Conn {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), patience)
		defer cancel()
		wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
		conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
			HTTPHeader: http.Header{"Cookie": {cookie.String()}, "Origin": {ts.URL}},
		})
		if err != nil {
			t.Fatalf("dial WS: %v", err)
		}
		return conn
	}
	expectWSClosed := func(label string, conn *websocket.Conn) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), patience)
		defer cancel()
		if _, _, err := conn.Read(ctx); err == nil || ctx.Err() != nil {
			t.Fatalf("%s: expected WebSocket to close, got %v", label, err)
		}
	}

	// Setup -> session 1.
	rSetup := postJSON("/api/setup", map[string]string{"code": authMgr.SetupCode(), "password": "Strong-Init-Pass!9"}, nil)
	c1 := findSessionCookie(rSetup)
	rSetup.Body.Close()

	// 1. Logout closes open WS of session 1 immediately.
	ws1 := dialWS(c1)
	rOut := postJSON("/api/logout", map[string]any{}, c1)
	rOut.Body.Close()
	if rOut.StatusCode != http.StatusOK {
		t.Fatalf("logout status=%d", rOut.StatusCode)
	}
	expectWSClosed("logout", ws1)

	// Logout-others closes the WS of the other session and leaves its own.
	rA := postJSON("/api/login", map[string]string{"password": "Strong-Init-Pass!9"}, nil)
	cA := findSessionCookie(rA)
	rA.Body.Close()
	rB := postJSON("/api/login", map[string]string{"password": "Strong-Init-Pass!9"}, nil)
	cB := findSessionCookie(rB)
	rB.Body.Close()
	wsA, wsB := dialWS(cA), dialWS(cB)
	rOthers := postJSON("/api/logout-others", map[string]any{}, cA)
	rOthers.Body.Close()
	if rOthers.StatusCode != http.StatusOK {
		t.Fatalf("logout-others status=%d", rOthers.StatusCode)
	}
	expectWSClosed("logout-others", wsB)
	reqA, _ := http.NewRequest(http.MethodGet, ts.URL, nil)
	reqA.AddCookie(cA)
	if hash := authMgr.SessionHashFromRequest(reqA); !wsHub.OnlineSessions()[hash] || !authMgr.ValidSessionHash(hash) {
		t.Fatal("logout-others closed its own")
	}
	postJSON("/api/logout", map[string]any{}, cA).Body.Close()
	expectWSClosed("logout after logout-others", wsA)

	// 2. Login twice -> session 2 & 3; logout-all closes both WSs.
	rL2 := postJSON("/api/login", map[string]string{"password": "Strong-Init-Pass!9"}, nil)
	c2 := findSessionCookie(rL2)
	rL2.Body.Close()
	rL3 := postJSON("/api/login", map[string]string{"password": "Strong-Init-Pass!9"}, nil)
	c3 := findSessionCookie(rL3)
	rL3.Body.Close()
	ws2 := dialWS(c2)
	ws3 := dialWS(c3)
	rAll := postJSON("/api/logout-all", map[string]any{}, c2)
	rAll.Body.Close()
	if rAll.StatusCode != http.StatusOK {
		t.Fatalf("logout-all status=%d", rAll.StatusCode)
	}
	expectWSClosed("logout-all ws2", ws2)
	expectWSClosed("logout-all ws3", ws3)

	// 3. Password change requires current password, rotates password, revokes other sessions & closes WSs.
	rL4 := postJSON("/api/login", map[string]string{"password": "Strong-Init-Pass!9"}, nil)
	c4 := findSessionCookie(rL4)
	rL4.Body.Close()
	ws4 := dialWS(c4)

	rBadPw := postJSON("/api/password", map[string]string{
		"currentPassword": "wrong-current-pass",
		"newPassword":     "New-Strong-Pass!2026",
	}, c4)
	rBadPw.Body.Close()
	if rBadPw.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong current password status=%d, want 401", rBadPw.StatusCode)
	}

	rChg := postJSON("/api/password", map[string]string{
		"currentPassword": "Strong-Init-Pass!9",
		"newPassword":     "New-Strong-Pass!2026",
	}, c4)
	if rChg.StatusCode != http.StatusOK {
		t.Fatalf("change password status=%d", rChg.StatusCode)
	}
	c5 := findSessionCookie(rChg)
	rChg.Body.Close()
	expectWSClosed("change-password ws4", ws4)

	// 4. Session expiry closes open WS during periodic revalidation.
	ws5 := dialWS(c5)
	nowMu.Lock()
	now = now.Add(31 * 24 * time.Hour)
	nowMu.Unlock()
	expectWSClosed("session-expiry ws5", ws5)
}

// Finding #9: http.Server WriteTimeout must not drop long-lived WebSockets.
func TestHTTPWriteTimeoutExemptsWebSocket(t *testing.T) {
	dir := t.TempDir()
	authMgr, err := auth.New(auth.Config{
		DataDir:        dir,
		Sleep:          func(time.Duration) {},
		ArgonTime:      1,
		ArgonMemoryKiB: 8 * 1024,
	})
	if err != nil {
		t.Fatal(err)
	}
	mapper, _ := provider.LoadMapper("")
	prov := newMockProvider()
	barStore, _ := bars.NewStore(prov, bars.Config{})
	wsHub := hub.New(prov, mapper, barStore, hub.Config{})
	t.Cleanup(wsHub.Close)
	srv := server.New(server.Dependencies{Auth: authMgr, Prov: prov, Mapper: mapper, Bars: barStore, Hub: wsHub})

	ts := httptest.NewUnstartedServer(srv)
	ts.Config.ReadHeaderTimeout = 5 * time.Second
	ts.Config.ReadTimeout = 200 * time.Millisecond
	ts.Config.WriteTimeout = 150 * time.Millisecond
	ts.Start()
	t.Cleanup(ts.Close)

	tok, err := authMgr.Setup("127.0.0.1", authMgr.SetupCode(), "Strong-Timeout-Pass!9")
	if err != nil {
		t.Fatal(err)
	}
	cookie := &http.Cookie{Name: authMgr.SessionCookieName(), Value: tok}

	ctx, cancel := context.WithTimeout(context.Background(), patience)
	defer cancel()
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"Cookie": {cookie.String()}, "Origin": {ts.URL}},
	})
	if err != nil {
		t.Fatalf("dial WS: %v", err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "done")

	// Sleep longer than both WriteTimeout (150ms) and ReadTimeout (200ms).
	time.Sleep(320 * time.Millisecond)

	if err := conn.Write(ctx, websocket.MessageText, []byte(`{"type":"ping"}`)); err != nil {
		t.Fatalf("WS write after WriteTimeout failed: %v", err)
	}
	_, msg, err := conn.Read(ctx)
	if err != nil || !strings.Contains(string(msg), `"pong"`) {
		t.Fatalf("WS read pong after WriteTimeout failed: err=%v msg=%q", err, string(msg))
	}
}

// Findings #10 & #11: missing Origin on cookie-auth POST rejected; PublicOrigins blocks DNS rebinding while /api/health stays accessible.
func TestOriginStrictnessPublicOriginAndDNSRebinding(t *testing.T) {
	dir := t.TempDir()
	authMgr, err := auth.New(auth.Config{
		DataDir:        dir,
		SecureCookies:  true,
		PublicOrigins:  []string{"https://chart.example.com"},
		Sleep:          func(time.Duration) {},
		ArgonTime:      1,
		ArgonMemoryKiB: 8 * 1024,
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := server.New(server.Dependencies{Auth: authMgr})

	// DNS rebinding Host on /api/auth/status -> 403.
	recBadHost := httptest.NewRecorder()
	reqBadHost := httptest.NewRequest(http.MethodGet, "https://evil.example/api/auth/status", nil)
	reqBadHost.Host = "evil.example"
	srv.ServeHTTP(recBadHost, reqBadHost)
	if recBadHost.Code != http.StatusForbidden {
		t.Fatalf("rebound Host status=%d, want 403", recBadHost.Code)
	}

	// Local /api/health remains exempt for container healthcheck.
	recHealth := httptest.NewRecorder()
	reqHealth := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8787/api/health", nil)
	reqHealth.Host = "127.0.0.1:8787"
	srv.ServeHTTP(recHealth, reqHealth)
	if recHealth.Code != http.StatusOK {
		t.Fatalf("/api/health status=%d, want 200", recHealth.Code)
	}

	// Cookie-authenticated POST without Origin -> 403.
	tok, err := authMgr.Setup("127.0.0.1", authMgr.SetupCode(), "Strong-Origin-Pass!9")
	if err != nil {
		t.Fatal(err)
	}
	recNoOrig := httptest.NewRecorder()
	reqNoOrig := httptest.NewRequest(http.MethodPost, "https://chart.example.com/api/logout", nil)
	reqNoOrig.Host = "chart.example.com"
	reqNoOrig.AddCookie(&http.Cookie{Name: authMgr.SessionCookieName(), Value: tok})
	srv.ServeHTTP(recNoOrig, reqNoOrig)
	if recNoOrig.Code != http.StatusForbidden {
		t.Fatalf("missing Origin on cookie-auth POST status=%d, want 403", recNoOrig.Code)
	}
}

// Finding #12: per-session WS connection cap, WS message rate limit, global chart feed cap.
func TestWebSocketLimitsPerSessionMsgRateAndFeedCap(t *testing.T) {
	dir := t.TempDir()
	authMgr, err := auth.New(auth.Config{
		DataDir:        dir,
		Sleep:          func(time.Duration) {},
		ArgonTime:      1,
		ArgonMemoryKiB: 8 * 1024,
	})
	if err != nil {
		t.Fatal(err)
	}
	tok, err := authMgr.Setup("127.0.0.1", authMgr.SetupCode(), "Strong-Limits-Pass!9")
	if err != nil {
		t.Fatal(err)
	}
	cookie := &http.Cookie{Name: authMgr.SessionCookieName(), Value: tok}
	mapper, _ := provider.LoadMapper("")
	prov := newMockProvider()
	barStore, _ := bars.NewStore(prov, bars.Config{})
	wsHub := hub.New(prov, mapper, barStore, hub.Config{
		MaxConnsPerSession: 2,
		MaxChartFeeds:      1,
		MsgRateBurst:       3,
		MsgRatePerSec:      0.1,
	})
	t.Cleanup(wsHub.Close)
	srv := server.New(server.Dependencies{Auth: authMgr, Prov: prov, Mapper: mapper, Bars: barStore, Hub: wsHub})
	ts := httptest.NewServer(srv)
	t.Cleanup(ts.Close)

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	ctx, cancel := context.WithTimeout(context.Background(), patience)
	defer cancel()

	// 1. Open 2 connections (allowed); 3rd connection rejected with 429.
	c1, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"Cookie": {cookie.String()}, "Origin": {ts.URL}},
	})
	if err != nil {
		t.Fatalf("dial c1: %v", err)
	}
	defer c1.Close(websocket.StatusNormalClosure, "")
	c2, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"Cookie": {cookie.String()}, "Origin": {ts.URL}},
	})
	if err != nil {
		t.Fatalf("dial c2: %v", err)
	}
	defer c2.Close(websocket.StatusNormalClosure, "")

	eventually(t, "two connections", func() bool { n, _, _ := wsHub.Stats(); return n == 2 })
	_, resp3, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"Cookie": {cookie.String()}, "Origin": {ts.URL}},
	})
	if err == nil || resp3 == nil || resp3.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on 3rd WS for same session, err=%v resp=%v", err, resp3)
	}

	// 2. Global chart feed cap (1): c1 subscribes SPY 1D (allowed), c2 subscribes SPX 1m (error).
	_ = c1.Write(ctx, websocket.MessageText, []byte(`{"type":"sub_chart","symbol":"US:SPY","tf":"1D"}`))
	eventually(t, "the first feed", func() bool { _, n, _ := wsHub.Stats(); return n == 1 })
	_ = c2.Write(ctx, websocket.MessageText, []byte(`{"type":"sub_chart","symbol":"TVC:SPX","tf":"1m"}`))
	_, feedErrMsg, err := c2.Read(ctx)
	if err != nil || !strings.Contains(string(feedErrMsg), "chart feed limit") {
		t.Fatalf("expected chart feed limit error, err=%v msg=%q", err, string(feedErrMsg))
	}

	// 3. Per-connection message rate limit: burst of pings triggers rate limit error.
	gotRateErr := false
	for range 8 {
		_ = c1.Write(ctx, websocket.MessageText, []byte(`{"type":"ping"}`))
	}
	for range 8 {
		_, data, rerr := c1.Read(ctx)
		if rerr != nil {
			break
		}
		if strings.Contains(string(data), "rate limit exceeded") {
			gotRateErr = true
			break
		}
	}
	if !gotRateErr {
		t.Fatal("expected WS rate limit error on message burst")
	}
}

// Bars shorter than any the source has: the reply says which it has.
func TestNoSuchBars(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	env.prov.mu.Lock()
	env.prov.klinesErr = fmt.Errorf("backup CME:NQ: %w", &market.NoBarsError{Interval: "1m", Finest: "5m"})
	env.prov.mu.Unlock()
	var got struct{ Error, Finest string }
	if s := env.call(t, cookie, "GET", "/api/bars?symbol=CME:NQ&tf=1m", "", &got); s != 400 || got.Finest != "5m" || !strings.Contains(got.Error, "no 1m bars") {
		t.Errorf("%d %+v", s, got)
	}
}

// Finding #13: upstream errors must return generic "upstream error", never leaking internal details.
func TestUpstreamErrorsAreGeneric(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	secretDetail := "https://internal-upstream.example/v1?api_key=TOPSECRET_LEAK"
	env.prov.mu.Lock()
	env.prov.searchErr = errors.New(secretDetail)
	env.prov.klinesErr = errors.New(secretDetail)
	env.prov.mu.Unlock()

	for _, tc := range []struct {
		method, path, body string
	}{
		{http.MethodGet, "/api/search?q=SPY", ""},
		{http.MethodGet, "/api/bars?symbol=US:SPY&tf=1D", ""},
		{http.MethodPost, "/api/indicator/run", `{"symbol":"US:SPY","tf":"1D","id":"lib:supertrend"}`},
	} {
		req, _ := http.NewRequest(tc.method, env.ts.URL+tc.path, strings.NewReader(tc.body))
		req.AddCookie(cookie)
		if tc.method != http.MethodGet {
			req.Header.Set("Origin", env.ts.URL)
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusBadGateway {
			t.Fatalf("%s %s status=%d, want 502", tc.method, tc.path, resp.StatusCode)
		}
		if strings.Contains(string(raw), "TOPSECRET_LEAK") || !strings.Contains(string(raw), "upstream error") {
			t.Fatalf("%s %s leaked upstream detail or wrong body: %q", tc.method, tc.path, string(raw))
		}
	}
}

// Finding #16: webembed.go must not use `all:` prefix (which embeds dotfiles).
func TestWebEmbedDropsAllPrefix(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "webembed.go"))
	if err != nil {
		t.Fatalf("read webembed.go: %v", err)
	}
	if strings.Contains(string(data), "all:web-dist") {
		t.Fatal("webembed.go must not use //go:embed all:web-dist")
	}
}

// A page on another port of this host gets the cookies sent along: it has
// nothing to read here, as it has nothing to change.
func TestPagesOfOtherSitesReadNothing(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	for _, x := range []struct {
		path, from string
		want       int
	}{
		{"/api/state", "", 200}, {"/api/state", "same-origin", 200}, {"/api/state", "none", 200},
		{"/api/state", "same-site", 403}, {"/api/state", "cross-site", 403},
		{"/api/auth/status", "same-site", 403}, {"/api/health", "cross-site", 200},
	} {
		req, _ := http.NewRequest("GET", env.ts.URL+x.path, nil)
		req.AddCookie(cookie)
		if x.from != "" {
			req.Header.Set("Sec-Fetch-Site", x.from)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != x.want {
			t.Errorf("%s from %q: %d, want %d", x.path, x.from, resp.StatusCode, x.want)
		}
	}
}

// The browser that proves the password stays a known device when the disk takes
// only a part of the change; one that does not gets no cookie.
func TestAPasswordChangeThatFailsHalfway(t *testing.T) {
	for _, x := range []struct {
		file, current string
		status        int
		sets          bool
	}{{"auth.json", "very-secure-password-123", 500, true}, {"sessions.json", "very-secure-password-123", 500, true}, {"auth.json", "a-wrong-password-123", 401, false}} {
		env := newTestEnv(t)
		cookie := env.setupAndCookie(t)
		path := filepath.Join(env.dir, x.file)
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(path, "in the way"), 0o700); err != nil {
			t.Fatal(err)
		}
		req, _ := http.NewRequest("POST", env.ts.URL+"/api/password", strings.NewReader(`{"currentPassword":"`+x.current+`","newPassword":"very-secure-password-456"}`))
		req.Header.Set("Origin", env.ts.URL)
		req.AddCookie(cookie)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		r, sets := httptest.NewRequest("POST", "/", nil), false
		for _, c := range resp.Cookies() {
			if c.Name == env.auth.DeviceCookieName() {
				sets = true
				r.AddCookie(c)
			}
		}
		if resp.StatusCode != x.status || sets != x.sets || (env.auth.KnownDevice(r) != "") != x.sets {
			t.Errorf("%s, password %q: %d, sets a cookie %v, want %d, %v", x.file, x.current, resp.StatusCode, sets, x.status, x.sets)
		}
	}
}
