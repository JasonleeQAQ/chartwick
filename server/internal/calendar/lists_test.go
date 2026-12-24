package calendar

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"chartwick/internal/events"
	"chartwick/internal/fetch"
)

// Pages in the form of 24 December 2026, about companies that do not exist.
const (
	feedText = "\ufeff" + `<?xml version="1.0" encoding="utf-8"?><rss version="2.0" xmlns:ndaq="http://www.nasdaqtrader.com/"><channel><title>NASDAQTrader.com</title>
<item><title>ECA2026-985 - Information Regarding the Merger of	First Sample, Inc. (FRST)</title><pubDate>Wed, 23 Dec 2026 23:03:00 GMT</pubDate></item>
<item><title>ECA2026-983 - Information Regarding the Business Combination, Change of Control, and Reverse Split of Second Sample, Inc. (PULM) &amp; Third Sample, Inc.</title><pubDate>Wed, 23 Dec 2026 23:01:02 GMT</pubDate></item>
<item><title>ECA2026-982 - Information Regarding the Reverse Stock Split and CUSIP Number Change for Fourth Holdings, Inc. (FRTH)</title><pubDate>Wed, 23 Dec 2026 23:01:01 GMT</pubDate></item>
<item><title>Something else about a split</title></item></channel></rss>`
	before = `<div class="newscontentbox2" style="left: 1px; top: 13px;">`
	after  = `<p>If you would like to register as a market maker in X, contact us.</p><p>effective on Monday, January 1, 2024 (9-1)</p>`
	pulm   = before + `<p>The business combination of Second Sample, Inc. (PULM) &amp; Third is expected to close on Thursday, December 24, 2026. Immediately prior, the common stock will undergo a one-for-eight (1-8) reverse stock split.
 These changes will be effective at the open of business on Monday, December 28, 2026.</p><p>Current Symbol:<br />PULM</p><p>New Symbol:</p> <p>MTXL</p><p>Ratio of Reverse Split:<br />1 for 8</p>` + after
	adbt = before + `<p>Fourth Holdings, Inc. (FRTH) will effect a one-for-one hundred (1-100) reverse split of its Common Stock. The reverse stock split will become effective on Monday, December 28, 2026.  In conjunction with it, the CUSIP number will change to 000000000.</p>` + after
	smx  = before + `<p>SMP (Sample Matters) Public Limited Company (SMP) will effect a one-for-3.737366 reverse split and par value change. The reverse stock split and par value change from US$0.0000000156 to US$0.000000058302909600000000000000000000 will become effective on Monday, December 28, 2026.</p>` + after
	etfs = before + `<p>Sample Funds will effect reverse stock splits on the following ETFs effective on Thursday, September 10, 2026.</p><table><tr><th>Ticker</th><th>Fund Name</th><th>Split Ratio</th></tr>
<tr><td>QBTZ</td><td>Sample Daily 2x Short A ETF</td><td>1-5</td><td>000000001</td></tr><tr><td><p>SMCZ</p></td><td>Sample Daily 2X Short B ETF</td><td>1-2</td></tr></table>` + after
)

func TestAnnouncementsOfSplits(t *testing.T) {
	list, err := parseNotices([]byte(feedText))
	if err != nil || len(list) != 2 || list[0].ID != "ECA2026-983" || list[1].Stamp != "Wed, 23 Dec 2026 23:01:01 GMT" {
		t.Fatalf("%v %+v", err, list)
	}
	title := func(s string) Notice { return Notice{ID: "ECA2026-1", Title: "Information Regarding the " + s} }
	for _, x := range []struct {
		n    Notice
		page string
		want []Announced
	}{
		{list[0], pulm, []Announced{{Symbol: "US:PULM", Name: "Second Sample, Inc.", Date: "2026-12-28", Ratio: "1:8", To: "US:MTXL"}}},
		{list[1], adbt, []Announced{{Symbol: "US:FRTH", Name: "Fourth Holdings, Inc.", Date: "2026-12-28", Ratio: "1:100"}}},
		{title("Reverse Stock Split, Par Value, and CUSIP Number Change for SMP (Sample Matters) Public Limited Company (SMP)"), smx, []Announced{{Symbol: "US:SMP", Name: "SMP (Sample Matters) Public Limited Company", Date: "2026-12-28", Ratio: "1:3.737366"}}},
		{title("Reverse Stock Splits of ETFs"), etfs, []Announced{
			{Symbol: "US:QBTZ", Name: "Sample Daily 2x Short A ETF", Date: "2026-09-10", Ratio: "1:5"}, {Symbol: "US:SMCZ", Name: "Sample Daily 2X Short B ETF", Date: "2026-09-10", Ratio: "1:2"}}},
		{title("Forward Stock Split for Big Co (BIG.A)"), before + `<p>Big Co will effect a ten-for-one (10-1) forward split, effective on Friday, January 8, 2027.</p>`, []Announced{{Symbol: "US:BIG-A", Name: "Big Co", Date: "2027-01-08", Ratio: "10:1"}}},
		{title("Forward Stock Split for Big Co (BIG)"), before + `<p>It will effect a (1-10) split, effective on Friday, January 8, 2027.</p>`, []Announced{{Symbol: "US:BIG", Name: "Big Co", Date: "2027-01-08"}}}, // contradicts itself
		{title("Stock Split for Big Co (BIG)"), before + `<p>The date will be told later.</p>` + after, nil},
		{title("Stock Split for Big Co (BIG)"), "<html>Access denied</html>", nil},
	} {
		if got := parseAnnounced(x.n, x.page); !slices.Equal(got, x.want) {
			t.Errorf("%s\n got %+v\nwant %+v", x.n.Title, got, x.want)
		}
	}
	for _, bad := range []string{"", "<html></html>", "{}"} {
		if _, err := parseNotices([]byte(bad)); err == nil {
			t.Errorf("%q was taken", bad)
		}
	}
}

func TestTheListOfListings(t *testing.T) {
	got, pages, err := parseListings([]byte(`{"version":"x","result":{"pages":12,"data":[
{"SECUCODE":"KACQ_U.N","SECURITY_NAME_ABBR":"Sample Acquisition Corp Unit Cons of 1 CL A + 1 Wt","SECURITY_TYPE_CODE":"058003012","LISTING_DATE":"2026-12-16 00:00:00","TRADE_MARKET":"NYSE","ISSUE_PRICE":10,"ISSUE_NUM":11000000,"CHANGE_RATE":0.1},
{"SECUCODE":"LIS.O","SECURITY_NAME_ABBR":"Sample Technologies Inc","SECURITY_TYPE_CODE":"058003002","LISTING_DATE":"2026-12-16 00:00:00","TRADE_MARKET":"NASDAQ","ISSUE_PRICE":6,"ISSUE_NUM":3000000,"CHANGE_RATE":16.6667},
{"SECUCODE":"SMDS.N","SECURITY_NAME_ABBR":"Sample plc ADR","SECURITY_TYPE_CODE":"058003011","LISTING_DATE":"2026-12-07 00:00:00","TRADE_MARKET":"NYSE","ISSUE_PRICE":null,"ISSUE_NUM":null,"CHANGE_RATE":-9.5},
{"SECUCODE":"CRIS.F","SECURITY_NAME_ABBR":"x","SECURITY_TYPE_CODE":"058003002","LISTING_DATE":"2026-12-22 00:00:00","TRADE_MARKET":"OTCBB"},
{"SECUCODE":"NEW.O","SECURITY_NAME_ABBR":"x","LISTING_DATE":null}]},"success":true,"code":0}`))
	want := []Listing{
		{Symbol: "US:KACQ-U", Name: "Sample Acquisition Corp Unit Cons of 1 CL A + 1 Wt", Date: "2026-12-16", Exchange: "NYSE", Kind: "unit", Price: 10, Shares: 11_000_000, First: 0.1, Shell: true},
		{Symbol: "US:LIS", Name: "Sample Technologies Inc", Date: "2026-12-16", Exchange: "NASDAQ", Price: 6, Shares: 3_000_000, First: 16.6667},
		{Symbol: "US:SMDS", Name: "Sample plc ADR", Date: "2026-12-07", Exchange: "NYSE", Kind: "receipt"},
	}
	if err != nil || pages != 12 || !slices.Equal(got, want) {
		t.Errorf("%v %d\n got %+v", err, pages, got)
	}
}

const naver = `{"reports":[],"consensusInfo":{"reutersCode":"JPM","createDate":"2026-12-17","recommMean":"3.5","priceTargetMean":"1,250.50","priceTargetHigh":"1,400.00","priceTargetLow":"300.00","currencyType":{"code":"USD","text":"US dollar"}}}`

func TestWhatAnalystsExpect(t *testing.T) {
	got, err := parseOutlook([]byte(naver), "JPM")
	if err != nil || got == nil || *got != (Outlook{Date: "2026-12-17", Low: 300, Mean: 1250.5, High: 1400, Rating: 3.5, Currency: "USD"}) {
		t.Errorf("%v %+v", err, got)
	}
	if got, err := parseOutlook([]byte(`{"consensusInfo":null}`), "SPY"); err != nil || got != nil {
		t.Errorf("a fund: %v %+v", err, got)
	}
	for _, bad := range []string{"", "[]", strings.Replace(naver, `"300.00"`, `"2,000"`, 1), strings.Replace(naver, `"JPM"`, `"JPM.O"`, 1), strings.Replace(naver, "2026-12-17", "soon", 1)} {
		if got, err := parseOutlook([]byte(bad), "JPM"); err == nil {
			t.Errorf("%.60q was taken: %+v", bad, got)
		}
	}
	const names = `{"query":"BRK","items":[{"code":"BRK","reutersCode":"BRK.L","nationCode":"GBR","category":"stock"},{"code":"BRK A","reutersCode":"BRKa","nationCode":"USA","category":"stock"},
		{"code":"BRK B","reutersCode":"BRKb","nationCode":"USA","category":"stock"},{"code":"EVIL","reutersCode":"../x?y","nationCode":"USA","category":"stock"}]}`
	for code, want := range map[string]string{"BRK-B": "BRKb", "BRK": "", "EVIL": ""} {
		if got, err := parseNames([]byte(names), code); err != nil || got != want {
			t.Errorf("%s: %q %v", code, got, err)
		}
	}
}

// lists gives what it is told to, and counts.
type lists struct {
	oneSource
	asked    []string
	refuse   error
	listings []Listing
	notices  []Notice
	outlook  func(symbol string) *Outlook
	rows     func(n Notice) []Announced // of a notice, nil for one
}

type oneSource struct{}

func (oneSource) Economic(context.Context, time.Time, time.Time) ([]Event, error) { return nil, nil }
func (oneSource) ThisWeek(context.Context) ([]Event, error)                       { return nil, nil }
func (oneSource) Dividends(context.Context, string, func([]Dividend)) ([]Dividend, error) {
	return nil, nil
}
func (oneSource) Covers(symbol string) bool                            { return strings.HasPrefix(symbol, "US:") }
func (oneSource) Events(context.Context, string) (events.Found, error) { return events.Found{}, nil }

func (l *lists) Listings(_ context.Context, all bool) ([]Listing, error) {
	l.asked = append(l.asked, map[bool]string{true: "all", false: "newest"}[all])
	return slices.Clone(l.listings), l.refuse
}
func (l *lists) Notices(context.Context) ([]Notice, error) {
	l.asked = append(l.asked, "feed")
	return l.notices, l.refuse
}
func (l *lists) Announced(_ context.Context, n Notice) ([]Announced, error) {
	l.asked = append(l.asked, n.ID)
	if n.Title == "unreadable" {
		return nil, fetch.Broken("no split in it")
	}
	if l.rows != nil {
		return l.rows(n), nil
	}
	return []Announced{{Symbol: "US:" + n.Title, Date: n.Stamp, Ratio: "1:8", Notice: n.ID}}, nil
}
func (l *lists) Outlook(_ context.Context, symbol string) (*Outlook, error) {
	l.asked = append(l.asked, symbol)
	return l.outlook(symbol), l.refuse
}
func (l *lists) took() []string { out := l.asked; l.asked = nil; return out }

func openLists(t *testing.T, l *lists, dir string, now *time.Time) *Service {
	t.Helper()
	store, err := events.NewStore(l, t.TempDir(), func() time.Time { return *now })
	if err != nil {
		t.Fatal(err)
	}
	s, err := Open(Config{Source: l, Dir: dir, Now: func() time.Time { return *now }, Reports: store})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

// idle waits until nothing is read any more.
func idle(t *testing.T, s *Service) {
	t.Helper()
	for range 500 {
		s.mu.Lock()
		still := len(s.busy) == 0 && !s.expected.busy
		s.mu.Unlock()
		if still {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("it reads without end")
}

func TestListingsAreKeptAndRenewed(t *testing.T) {
	now, dir := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC), t.TempDir()
	l := &lists{listings: []Listing{{Symbol: "US:LIS", Date: "2026-12-16"}, {Symbol: "US:SNDK", Date: "2025-02-24"}, {Symbol: "US:SNDK", Date: "1995-11-08"}, {Symbol: "US:AAPL", Date: "1980-12-12", Price: 22}}}
	s := openLists(t, l, dir, &now)
	got := s.Listings(t.Context(), "2025-01-01", "2026-12-31")
	if got.State.State != "ok" || len(got.List) != 2 || got.List[0].Symbol != "US:LIS" || got.AsOf != now.Unix() {
		t.Fatalf("%+v", got)
	}
	if x, ok := s.Listed("US:SNDK"); !ok || x.Date != "2025-02-24" {
		t.Errorf("%+v", x)
	}
	if _, ok := s.Listed("US:NONE"); ok {
		t.Error("a day for a share that is not known")
	}
	now = now.Add(13 * time.Hour)
	l.listings = []Listing{{Symbol: "US:NEW", Date: "2026-12-23"}, {Symbol: "US:LIS", Date: "2026-12-16", First: 17}, {Symbol: "US:CUT", Date: "2026-11-01"}}
	s.Listings(t.Context(), "2025-01-01", "2026-12-31")
	idle(t, s)
	got = s.Listings(t.Context(), "1900-01-01", "2026-12-31")
	if len(got.List) != 5 || got.List[0].Symbol != "US:NEW" || got.List[1].First != 17 || got.List[4].Price != 22 {
		t.Errorf("%+v", got.List)
	}
	if want := []string{"all", "newest"}; !slices.Equal(l.took(), want) {
		t.Error("the newest are enough the second time")
	}
	s.Close()
	s = openLists(t, l, dir, &now)
	if x, ok := s.Listed("US:AAPL"); !ok || x.Price != 22 || len(l.took()) != 0 {
		t.Error("not kept on the disk")
	}
	now = now.Add(13 * time.Hour)
	l.refuse = errors.New("no")
	s.Listings(t.Context(), "2025-01-01", "2026-12-31")
	idle(t, s)
	if got = s.Listings(t.Context(), "2025-01-01", "2026-12-31"); got.State.State != "unavailable" || len(got.List) != 3 || got.Next == 0 {
		t.Errorf("%+v", got)
	}
}

func TestNoticesAreReadOnce(t *testing.T) {
	now, dir := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC), t.TempDir()
	l := &lists{notices: []Notice{{"ECA2026-2", "PULM", "2026-12-28"}, {"ECA2026-1", "unreadable", ""}}} // one without a time is read too
	s := openLists(t, l, dir, &now)
	got := s.AnnouncedSplits(t.Context())
	if got.State.State != "ok" || len(got.List) != 1 || got.List[0].Symbol != "US:PULM" || got.Since != now.Unix() {
		t.Fatalf("%+v", got)
	}
	began := now
	now = now.Add(5 * time.Hour)
	l.notices = []Notice{{"ECA2026-3", "FRTH", "2026-12-29"}, {"ECA2026-2", "PULM", "2026-12-30"}, {"ECA2026-1", "unreadable", ""}}
	s.AnnouncedSplits(t.Context())
	idle(t, s)
	got = s.AnnouncedSplits(t.Context())
	if len(got.List) != 2 || got.List[0].Symbol != "US:FRTH" || got.List[1].Date != "2026-12-30" || got.Since != began.Unix() {
		t.Errorf("a split was put off: %+v", got)
	}
	if want := []string{"feed", "ECA2026-2", "ECA2026-1", "feed", "ECA2026-3", "ECA2026-2"}; !slices.Equal(l.took(), want) {
		t.Errorf("asked %v", l.asked)
	}
	s.Close()
	s = openLists(t, l, dir, &now)
	if got = s.AnnouncedSplits(t.Context()); len(got.List) != 2 || len(l.took()) != 0 {
		t.Error("not kept on the disk")
	}
}

func TestForecastsAreCollected(t *testing.T) {
	now, dir := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC), t.TempDir()
	mean := 100.0
	l := &lists{outlook: func(symbol string) *Outlook {
		if symbol == "US:SPY" {
			return nil
		}
		return &Outlook{Date: now.Format(time.DateOnly), Low: 50, Mean: mean, High: 200, Rating: 4}
	}}
	s := openLists(t, l, dir, &now)
	symbols := []string{"US:AAPL", "US:SPY", "BINANCE:BTCUSDT"}
	if got := s.Forecasts(symbols); got.Total != 2 || got.Left != 2 || !got.More {
		t.Fatalf("%+v", got)
	}
	idle(t, s)
	if got := s.Forecasts(symbols); got.Left != 0 || got.More || len(got.List) != 1 || got.List[0].Points[0].Mean != 100 {
		t.Fatalf("%+v", got)
	}
	now, mean = now.Add(3*24*time.Hour), 110
	s.Forecasts(symbols)
	idle(t, s)
	s.Close()
	s = openLists(t, l, dir, &now)
	got := s.Forecasts(symbols)
	if len(got.List) != 1 || len(got.List[0].Points) != 2 || got.List[0].Points[1].Mean != 110 {
		t.Errorf("what was is not kept: %+v", got)
	}
	if want := []string{"US:AAPL", "US:SPY", "US:AAPL"}; !slices.Equal(l.took(), want) {
		t.Errorf("a fund is asked about seldom: %v", l.asked)
	}
	now, l.refuse = now.Add(3*24*time.Hour), errors.New("status 403")
	s.Forecasts(symbols)
	idle(t, s)
	if got = s.Forecasts(symbols); got.State.State != "unavailable" || len(got.List) != 1 || len(l.took()) != 1 {
		t.Errorf("%+v", got)
	}
}

// Every address is a fixed one of a fixed host.
func TestWhatTheListsAreAskedFor(t *testing.T) {
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.Path+" "+r.URL.Query().Get("q")+r.URL.Query().Get("id")+r.URL.Query().Get("pageNumber"))
		switch r.URL.Path {
		case "/ac":
			_, _ = w.Write([]byte(`{"items":[{"code":"JPM","reutersCode":"JPM","nationCode":"USA","category":"stock"}]}`))
		case "/stock/JPM/integration":
			_, _ = w.Write([]byte(naver))
		case "/rss.aspx":
			_, _ = w.Write([]byte(feedText))
		case "/TraderNews.aspx":
			_, _ = w.Write([]byte(adbt))
		default:
			_, _ = w.Write([]byte(`{"result":{"pages":2,"data":[{"SECUCODE":"LIS.O","LISTING_DATE":"2026-12-16 00:00:00"}]}}`))
		}
	}))
	defer srv.Close()
	h := fetch.New(srv.URL, 0, time.Hour)
	w := &Web{securities: h, notices: h, names: h, expected: h}
	ctx := t.Context()
	for range 2 { // the code is asked for once
		if o, err := w.Outlook(ctx, "US:JPM"); err != nil || o == nil {
			t.Error(o, err)
		}
	}
	if o, err := w.Outlook(ctx, "US:NONE"); err != nil || o != nil {
		t.Error(o, err)
	}
	list, err := w.Notices(ctx)
	if err != nil || len(list) != 2 {
		t.Fatal(list, err)
	}
	if got, err := w.Announced(ctx, list[1]); err != nil || len(got) != 1 || got[0].Link != "https://www.nasdaqtrader.com/TraderNews.aspx?id=ECA2026-982" {
		t.Error(got, err)
	}
	if got, err := w.Listings(ctx, true); err != nil || len(got) != 2 {
		t.Error(got, err)
	}
	const report = "/securities/api/data/v1/get "
	want := []string{"/ac JPM", "/stock/JPM/integration ", "/stock/JPM/integration ", "/ac NONE", "/rss.aspx ", "/TraderNews.aspx ECA2026-982", report + "1", report + "2"}
	if !slices.Equal(asked, want) {
		t.Errorf("asked %q", asked)
	}
}
