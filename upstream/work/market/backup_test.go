package market

import (
	"bytes"
	"context"
	"errors"
	"io"
	"math"
	"net/http"
	"strings"
	"testing"
	"time"

	"golang.org/x/text/encoding/simplifiedchinese"
)

type backupTransport func(*http.Request) (*http.Response, error)

func (f backupTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func backupReply(status int, body []byte) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(bytes.NewReader(body)), Header: make(http.Header)}
}

func backupClient(t *testing.T, fn func(*http.Request) (*http.Response, error)) *http.Client {
	t.Helper()
	return &http.Client{Transport: backupTransport(func(r *http.Request) (*http.Response, error) {
		res, err := fn(r)
		if res != nil {
			res.Request = r
		}
		return res, err
	})}
}

func gbkBytes(s string) []byte {
	b, _ := simplifiedchinese.GBK.NewEncoder().Bytes([]byte(s))
	return b
}

func TestBackupMarketMapping(t *testing.T) {
	for _, id := range []string{"US:AAPL", "CME:NQ", "CME:ES", "FX:EURUSD", "KRX:000660", "TSE:7203", "CBOE:VIX", "TVC:NI225", "TVC:SPX"} {
		if _, ok := backupMarketOf(id); !ok {
			t.Errorf("%s has no backup source", id)
		}
	}
	// Micro contracts really are different products: do not quietly serve
	// the main contract's price under the micro's symbol.
	for _, id := range []string{"CME:MNQ", "CME:MES", "CME:MGC", "SSE:000001"} {
		if ok := (Backup{}).Has(id); ok {
			t.Errorf("%s should have no backup source", id)
		}
	}
}

func TestBackupQuotesSina(t *testing.T) {
	client := backupClient(t, func(r *http.Request) (*http.Response, error) {
		if !strings.HasPrefix(r.URL.String(), "https://hq.sinajs.cn/list=") {
			t.Fatalf("unexpected quote URL %s", r.URL)
		}
		if r.Header.Get("Referer") != sinaRef {
			t.Fatalf("Sina needs its Referer, got %q", r.Header.Get("Referer"))
		}
		us := make([]string, 27)
		us[0], us[1], us[26] = "苹果", "345.8700", "346.8500"
		s := `var hq_str_gb_aapl="` + strings.Join(us, ",") + `";` + "\n" +
			`var hq_str_hf_NQ="26771.920,,26784.500,26786.250,27120.000,26621.500,12:52:19,26937.750,26923.750,0,1,1,2026-12-07,纳斯达克指数期货,0";` + "\n" +
			`var hq_str_fx_seurusd="12:52:10,1.081900,1.082000,1.082600,21,1.081500,1.083500,1.081400,1.081900,欧元兑美元即期汇率,-0.060000,-0.000700,0.001942,,1.207800,1.079100,,2026-12-07";`
		return backupReply(200, gbkBytes(s)), nil
	})
	b := Backup{HTTP: client}
	got, err := b.Quotes(context.Background(), []string{"US:AAPL", "CME:NQ", "FX:EURUSD"})
	if err != nil {
		t.Fatal(err)
	}
	want := map[string][2]float64{
		"US:AAPL":   {346.85, 345.87},
		"CME:NQ":    {26937.75, 26771.92},
		"FX:EURUSD": {1.0826, 1.0819},
	}
	if len(got) != len(want) {
		t.Fatalf("got %d quotes: %+v", len(got), got)
	}
	for _, q := range got {
		w := want[q.Symbol]
		if q.Open != w[0] || q.Last != w[1] {
			t.Errorf("%s: open/last %g/%g, want %g/%g", q.Symbol, q.Open, q.Last, w[0], w[1])
		}
	}
}

func TestBackupQuotesNaver(t *testing.T) {
	client := backupClient(t, func(r *http.Request) (*http.Response, error) {
		switch {
		case strings.Contains(r.URL.Path, "worldstock"):
			return backupReply(200, []byte(`{"datas":[{"reutersCode":"7203.T","closePrice":"3,506.0","compareToPreviousClosePrice":"32.0"}]}`)), nil
		case strings.Contains(r.URL.Path, "domestic"):
			return backupReply(200, []byte(`{"datas":[{"itemCode":"000660","closePrice":"1,245,000","compareToPreviousClosePrice":"-8,000"}]}`)), nil
		case strings.Contains(r.URL.Path, "/index/"):
			return backupReply(200, []byte(`{"closePrice":"21.67","compareToPreviousClosePrice":"3.21"}`)), nil
		}
		t.Fatalf("unexpected Naver URL %s", r.URL)
		return nil, nil
	})
	b := Backup{HTTP: client}
	got, err := b.Quotes(context.Background(), []string{"TSE:7203", "KRX:000660", "CBOE:VIX"})
	if err != nil {
		t.Fatal(err)
	}
	want := map[string][2]float64{
		"TSE:7203":   {3474, 3506},
		"KRX:000660": {1253000, 1245000},
		"CBOE:VIX":   {18.46, 21.67},
	}
	for _, q := range got {
		w := want[q.Symbol]
		if q.Open != w[0] || q.Last != w[1] {
			t.Errorf("%s: open/last %g/%g, want %g/%g", q.Symbol, q.Open, q.Last, w[0], w[1])
		}
	}
}

func TestBackupUSMinuteBars(t *testing.T) {
	client := backupClient(t, func(r *http.Request) (*http.Response, error) {
		if strings.Contains(r.URL.String(), "reinstatement/AAPL_qfq.js") {
			return backupReply(200, []byte(`var AAPL_qfq= {"data":[{"d":"2026-11-12","f":"1","c":"0"}]};`)), nil
		}
		if r.URL.Query().Get("type") == "5" {
			return backupReply(500, nil), nil // the hours alone have to do
		}
		if !strings.Contains(r.URL.String(), "US_MinKService.getMinK") || r.URL.Query().Get("type") != "60" {
			t.Fatalf("unexpected Sina URL %s", r.URL)
		}
		body := `/*<script>location.href='//sina.com';</script>*/` + "\n" +
			`var _x=([{"d":"2026-12-04 15:00:00","o":"344.595","h":"346.750","l":"344.490","c":"345.690","v":"3740597"},` +
			`{"d":"2026-12-04 16:00:00","o":"345.700","h":"346.000","l":"345.000","c":"345.870","v":"100"}]);`
		return backupReply(200, []byte(body)), nil
	})
	b := Backup{HTTP: client}
	bars, err := b.Klines(context.Background(), "US:AAPL", "1h", 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(bars) != 2 {
		t.Fatalf("got %d bars: %+v", len(bars), bars)
	}
	// Sina stamps a bar at its end, New York time: 16:00 is the 15:00 open.
	want := time.Date(2026, 12, 4, 15, 0, 0, 0, newYork).UnixMilli()
	if bars[1].T != want || bars[1].C != 345.87 {
		t.Fatalf("last bar %+v, want T %d C 345.87", bars[1], want)
	}
	if bars[1].V != 100 {
		t.Fatalf("volume %g, want 100", bars[1].V)
	}
}

// Sina's daily lines are raw prices; the backup fetches its qfq factors and
// puts the bars on the same 前复权 basis as Eastmoney and Yahoo's adjclose.
func TestBackupUSDaysApplyQfq(t *testing.T) {
	client := backupClient(t, func(r *http.Request) (*http.Response, error) {
		if strings.Contains(r.URL.String(), "reinstatement/AAPL_qfq.js") {
			return backupReply(200, []byte(`var AAPL_qfq= {"data":[`+
				`{"d":"2026-11-12","f":"1","c":"0"},`+
				`{"d":"2026-08-10","f":"1","c":"-0.27"}]};`)), nil
		}
		if r.URL.Host == "hq.sinajs.cn" || r.URL.Host == "datacenter-web.eastmoney.com" || strings.Contains(r.URL.String(), "getMinK") {
			return backupReply(500, nil), nil // the list alone has to do
		}
		if !strings.Contains(r.URL.String(), "US_MinKService.getDailyK") {
			t.Fatalf("unexpected Sina URL %s", r.URL)
		}
		body := `var _x=([` +
			`{"d":"2026-08-01","o":"100","h":"110","l":"90","c":"105","v":"500"},` +
			`{"d":"2026-12-04","o":"100","h":"110","l":"90","c":"105","v":"1000"}]);`
		return backupReply(200, []byte(body)), nil
	})
	b := Backup{HTTP: client}
	bars, err := b.Klines(context.Background(), "US:AAPL", "1d", 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(bars) != 2 {
		t.Fatalf("got %d bars: %+v", len(bars), bars)
	}
	if math.Abs(bars[0].C-104.73) > 1e-9 || math.Abs(bars[0].O/bars[0].C-100.0/105) > 1e-9 {
		t.Fatalf("old bar not 前复权: %+v", bars[0])
	}
	if bars[1].C != 105 || bars[1].V != 1000 {
		t.Fatalf("latest bar changed: %+v", bars[1])
	}
}

func TestBackupFutureGrouping(t *testing.T) {
	client := backupClient(t, func(r *http.Request) (*http.Response, error) {
		if !strings.Contains(r.URL.String(), "GlobalService.getMink") || r.URL.Query().Get("symbol") != "NQ" {
			t.Fatalf("unexpected Sina URL %s", r.URL)
		}
		if r.URL.Query().Get("type") != "60" {
			t.Fatalf("a 2h chart should be built from hourly bars, got %s", r.URL)
		}
		// Sina stamps the end; after shifting back these open at 00:00
		// and 01:00 New York, inside the same 2-hour bucket.
		body := `var _x=([{"d":"2026-12-07 14:00:00","o":"100","h":"110","l":"90","c":"105","v":"0"},` +
			`{"d":"2026-12-07 15:00:00","o":"105","h":"115","l":"100","c":"110","v":"0"}]);`
		return backupReply(200, []byte(body)), nil
	})
	b := Backup{HTTP: client}
	bars, err := b.Klines(context.Background(), "CME:NQ", "2h", 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	if len(bars) != 1 || bars[0].O != 100 || bars[0].H != 115 || bars[0].L != 90 || bars[0].C != 110 {
		t.Fatalf("2h bar %+v", bars)
	}
}

func TestBackupTellsTheFinestBars(t *testing.T) {
	b := Backup{HTTP: backupClient(t, func(r *http.Request) (*http.Response, error) {
		t.Errorf("asked %s for bars it does not have", r.URL)
		return backupReply(500, nil), nil
	})}
	for symbol, finest := range map[string]string{"FX:EURUSD": "5m", "FX:USDJPY": "5m"} {
		_, err := b.Klines(context.Background(), symbol, "1m", 0, 10)
		var none *NoBarsError
		if !errors.As(err, &none) || none.Interval != "1m" || none.Finest != finest {
			t.Errorf("%s: %v", symbol, err)
		}
	}
}

// yahooStub is a Feed that stands in for the backup in the fallback test.
type yahooStub struct {
	called int
	bars   []Bar
}

func (s *yahooStub) Has(string) bool { return true }
func (s *yahooStub) Klines(context.Context, string, string, int64, int) ([]Bar, error) {
	s.called++
	return s.bars, nil
}
func (s *yahooStub) Stream(context.Context, string, string, func(Bar, bool, int64)) error {
	return nil
}
func (s *yahooStub) Quotes(context.Context, []string) ([]Ticker, error) {
	s.called++
	return []Ticker{{Symbol: "US:AAPL", Last: 1}}, nil
}
func (s *yahooStub) Watch(context.Context, []string, func(Ticker)) error { return nil }
func (s *yahooStub) Symbols(context.Context, ...string) ([]Symbol, error) {
	return nil, nil
}
func (s *yahooStub) Search(context.Context, string) ([]Instrument, error) { return nil, nil }

func TestYahooFallsBackAndRests(t *testing.T) {
	var asked int
	y := Yahoo{
		Base: "https://yahoo.test",
		HTTP: backupClient(t, func(r *http.Request) (*http.Response, error) {
			asked++
			return backupReply(429, []byte("Too Many Requests")), nil
		}),
		rest: &yahooRest{},
	}
	stub := &yahooStub{bars: []Bar{{T: 1000, C: 2}}}
	y.Backup = stub

	got, err := y.Klines(context.Background(), "US:AAPL", "1d", 0, 1)
	if err != nil || len(got) != 1 || got[0].C != 2 {
		t.Fatalf("fallback bars %+v, err %v", got, err)
	}
	if asked != 1 || stub.called != 1 {
		t.Fatalf("Yahoo asked %d times, backup %d times", asked, stub.called)
	}
	// After a failure all chart copies go straight to the backup for a while.
	copy := y
	copy.RTH = true
	if _, err := copy.Klines(context.Background(), "US:AAPL", "1d", 0, 1); err != nil {
		t.Fatal(err)
	}
	if asked != 1 || stub.called != 2 {
		t.Fatalf("cool-off failed: Yahoo asked %d times, backup %d times", asked, stub.called)
	}
	if _, err := y.Quotes(context.Background(), []string{"US:AAPL"}); err != nil {
		t.Fatal(err)
	}
	if asked != 1 {
		t.Fatalf("quotes asked Yahoo during the cool-off: %d", asked)
	}
}

// Between its rest and its next answer Yahoo has given nothing yet: what is
// shown still comes from the backup.
func TestYahooIsBackWhenItAnswers(t *testing.T) {
	refuse := true
	y := Yahoo{
		Base: "https://yahoo.test",
		HTTP: backupClient(t, func(r *http.Request) (*http.Response, error) {
			if refuse {
				return backupReply(503, []byte("Service Unavailable")), nil
			}
			return backupReply(200, []byte(`{"chart":{"result":[{"meta":{"exchangeTimezoneName":"America/New_York","dataGranularity":"1d"},"timestamp":[1797638400],"indicators":{"quote":[{"open":[1],"high":[1],"low":[1],"close":[1],"volume":[1]}]}}],"error":null}}`)), nil
		}),
		rest: &yahooRest{},
	}
	y.Backup = &yahooStub{bars: []Bar{{T: 1000, C: 2}}}
	ask := func() {
		t.Helper()
		if _, err := y.Klines(context.Background(), "US:AAPL", "1d", 0, 1); err != nil {
			t.Fatal(err)
		}
	}
	want := func(when string, on, backed bool) {
		t.Helper()
		if y.OnBackup("US:AAPL") != on || y.Backed("US:AAPL") != backed {
			t.Errorf("%s: goes to the backup %v, has its data %v", when, y.OnBackup("US:AAPL"), y.Backed("US:AAPL"))
		}
	}
	want("before anything was asked", false, false)
	ask()
	want("after a refusal", true, true)
	y.rest.until = time.Now().Add(-time.Second)
	want("the rest is over", false, true)
	ask()
	want("refused again", true, true)
	y.rest.until, refuse = time.Now().Add(-time.Second), false
	y.passed() // it found a name
	want("the search answers", false, true)
	ask()
	want("Yahoo answers", false, false)
}

// A request the app gave up on (a chart switched away, cancelling its
// stream) is not Yahoo failing: it must not send every chart to the
// backup for the cool-off.
func TestYahooCancelIsNotAFailure(t *testing.T) {
	y := Yahoo{
		Base: "https://yahoo.test",
		HTTP: backupClient(t, func(r *http.Request) (*http.Response, error) {
			return nil, r.Context().Err()
		}),
		rest: &yahooRest{},
	}
	stub := &yahooStub{}
	y.Backup = stub
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_ = y.Stream(ctx, "US:AAPL", "1d", func(Bar, bool, int64) {})
	_, _ = y.Klines(ctx, "US:AAPL", "1d", 0, 1)
	if y.onBackup() || stub.called != 0 {
		t.Fatalf("a cancelled request switched to the backup: resting=%v backup calls=%d", y.onBackup(), stub.called)
	}
}

func TestYahooUsesBackupSearchOnFailure(t *testing.T) {
	asked := 0
	y := Yahoo{
		HTTP: backupClient(t, func(r *http.Request) (*http.Response, error) {
			asked++
			return backupReply(429, []byte("Too Many Requests")), nil
		}),
	}
	stub := &yahooStub{}
	y.Backup = stub
	got, err := y.Search(context.Background(), "AAPL")
	if err != nil || got != nil || asked != 1 {
		t.Fatalf("search %v, err %v, Yahoo asked %d times", got, err, asked)
	}
	_ = stub
}

// Words Yahoo cannot search for are no outage: charts and quotes stay with it.
func TestYahooBadSearchIsNotAnOutage(t *testing.T) {
	status := http.StatusBadRequest
	y := Yahoo{
		Base: "https://yahoo.test",
		HTTP: backupClient(t, func(r *http.Request) (*http.Response, error) {
			return backupReply(status, []byte(`{"finance":{"error":{"description":"Invalid Search Query"}}}`)), nil
		}),
		rest: &yahooRest{},
	}
	y.Backup = &yahooStub{}
	if _, err := y.Search(context.Background(), "人民币"); err != nil {
		t.Fatal(err)
	}
	if y.Resting() {
		t.Error("a query Yahoo cannot read sends every chart to the backup")
	}
	status = http.StatusServiceUnavailable
	if _, err := y.Search(context.Background(), "AAPL"); err != nil {
		t.Fatal(err)
	}
	if !y.Resting() {
		t.Error("an outage must still send the charts to the backup")
	}
}

// Sina's minutes of a pair go by the name of its quote; to the bare pair it
// answers "ticktime is null".
func TestBackupFXMinuteBars(t *testing.T) {
	b := Backup{HTTP: backupClient(t, func(r *http.Request) (*http.Response, error) {
		if r.URL.Query().Get("symbol") != "fx_seurcny" {
			return backupReply(200, []byte("ticktime is null")), nil
		}
		return backupReply(200, []byte(`var _x=([{"d":"2026-12-24 08:00:00","o":"7.1","l":"7.0","h":"7.3","c":"7.2"},`+
			`{"d":"2026-12-24 09:00:00","o":"7.2","l":"7.1","h":"7.4","c":"7.3"}]);`)), nil
	})}
	bars, err := b.Klines(context.Background(), "FX:EURCNY", "1h", 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	// Stamped at its end in Beijing: 09:00 is the bar that opened at 08:00.
	want := time.Date(2026, 12, 24, 8, 0, 0, 0, shanghai).UnixMilli()
	if len(bars) != 2 || bars[1].T != want || bars[1].H != 7.4 || bars[1].L != 7.1 || bars[1].C != 7.3 {
		t.Fatalf("bars %+v, want the last to open at %d", bars, want)
	}
}

func TestBackupSPXDailyIntradayAndQuotes(t *testing.T) {
	client := backupClient(t, func(r *http.Request) (*http.Response, error) {
		switch {
		case r.URL.Path == "/index/.INX/basic":
			return backupReply(200, []byte(`{"closePrice":"7,301.33","compareToPreviousClosePrice":"104.73"}`)), nil
		case strings.HasPrefix(r.URL.Path, "/chart/foreign/index/.INX/day"):
			return backupReply(200, []byte(`[{"localDate":"20261217","openPrice":7055.47,"highPrice":7198.5,"lowPrice":7055.47,"closePrice":7196.6,"accumulatedTradingVolume":3752077},{"localDate":"20261218","openPrice":7199.26,"highPrice":7317.13,"lowPrice":7181.06,"closePrice":7301.33,"accumulatedTradingVolume":6803050}]`)), nil
		case r.URL.Path == "/chart/foreign/index/.INX" && r.URL.Query().Get("periodType") == "day":
			return backupReply(200, []byte(`{"openPrice":7199.26,"priceInfos":[{"localDateTime":"20261218093000","currentPrice":7203.47,"accumulatedTradingVolume":100},{"localDateTime":"20261218093100","currentPrice":7195.35,"accumulatedTradingVolume":140}]}`)), nil
		case strings.Contains(r.URL.String(), "US_MinKService.getMinK") && r.URL.Query().Get("symbol") == ".INX" && r.URL.Query().Get("type") == "5":
			return backupReply(200, []byte(`var _x=([{"d":"2026-12-18 09:35:00","o":"7203.47","h":"7203.47","l":"7190.16","c":"7191.29","v":"75413017"}]);`)), nil
		default:
			t.Fatalf("unexpected URL %s", r.URL)
			return nil, nil
		}
	})
	b := NewBackup(client)
	b.Clock = func() time.Time { return time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC) } // a Saturday

	quotes, err := b.Quotes(context.Background(), []string{"TVC:SPX"})
	if err != nil || len(quotes) != 1 || quotes[0].Last != 7301.33 || quotes[0].Open != 7196.6 {
		t.Fatalf("SPX quotes = %+v, err = %v", quotes, err)
	}
	days, err := b.Klines(context.Background(), "TVC:SPX", "1d", 0, 10)
	if err != nil || len(days) != 2 || days[1].C != 7301.33 {
		t.Fatalf("SPX 1d = %+v, err = %v", days, err)
	}
	m5, err := b.Klines(context.Background(), "TVC:SPX", "5m", 0, 10)
	if err != nil || len(m5) != 1 || m5[0].O != 7199.26 || m5[0].C != 7195.35 || m5[0].V != 140_000 {
		t.Fatalf("SPX 5m = %+v, err = %v", m5, err)
	}
	m1, err := b.Klines(context.Background(), "TVC:SPX", "1m", 0, 10)
	if err != nil || len(m1) != 2 || m1[0].O != 7199.26 || m1[0].C != 7203.47 || m1[1].O != 7203.47 || m1[1].C != 7195.35 || m1[1].V != 40 {
		t.Fatalf("SPX 1m = %+v, err = %v", m1, err)
	}
}
