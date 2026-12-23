package markets

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"candle/market"
)

type fakeSource struct {
	mu       sync.Mutex
	n        int // stocks listed, the first the largest
	asked    [][]string
	failAt   int // the request that fails, from 1; 0 for none
	filed    int
	filing   error
	shares   map[int]Filed
	sharing  error
	counts   map[string]float64
	counting error
	counted  [][]string
}

func code(i int) string {
	return "US:" + string([]rune{'A' + rune(i/676), 'A' + rune(i/26%26), 'A' + rune(i%26), 'Q'})
}

func (f *fakeSource) Stocks(context.Context) ([]Listed, error) {
	out := make([]Listed, f.n)
	for i := range out {
		out[i] = Listed{Symbol: code(i), Name: fmt.Sprint("Company ", i)}
	}
	return out, nil
}

func (f *fakeSource) Funds(context.Context) ([]Listed, error) {
	return []Listed{{Symbol: code(1), Name: "A Fund", Kind: "bonds"}, {Symbol: code(2), Name: "B Fund", Kind: "equity"}}, nil
}

func (f *fakeSource) Quotes(_ context.Context, symbols []string) ([]market.StockQuote, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, slices.Clone(symbols))
	if len(f.asked) == f.failAt {
		return nil, errors.New("502")
	}
	var out []market.StockQuote
	for _, s := range symbols {
		for i := range f.n {
			if code(i) == s {
				out = append(out, market.StockQuote{Symbol: s, Price: 10, Prev: 9, Cap: float64(1_000_000 - i), PE: 20, Volume: float64(i), AvgVolume: 1000})
			}
		}
	}
	return out, nil
}

func (f *fakeSource) Earnings(context.Context) (map[int]Earned, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.filed++
	return map[int]Earned{320193: {Income: []float64{50}, End: "2026-09-26", Share: &PerShare{EPS: 0.05, End: "2026-09-26"}}}, f.filing
}

func (f *fakeSource) Shares(context.Context) (map[int]Filed, error) { return f.shares, f.sharing }

func (f *fakeSource) Counts(_ context.Context, symbols []string) (map[string]float64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.counted = append(f.counted, slices.Clone(symbols))
	return f.counts, f.counting
}

func (f *fakeSource) requests() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.asked)
}

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = c.t.Add(d)
}

// noon is a Tuesday, 12:00 in New York.
func noon() *clock { return &clock{t: time.Date(2026, 12, 22, 17, 0, 0, 0, time.UTC)} }

func open(t *testing.T, src Source, dir string, c *clock, watch ...string) *Store {
	t.Helper()
	s, err := Open(Config{Source: src, Dir: dir, Now: c.now, Watchlist: func() []string { return watch }, Pause: -1})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

func (s *Store) lookAndWait() { s.look(); s.wg.Wait() }

func TestTableOfTheLargest(t *testing.T) {
	src, c, dir := &fakeSource{n: 2050}, noon(), t.TempDir()
	small := code(2040)
	s := open(t, src, dir, c, small, "TVC:SPX", "US:NOTLISTED", code(3))
	s.lookAndWait()
	if n := src.requests(); n != 11 {
		t.Errorf("%d requests to compare 2,050 stocks", n)
	}
	if len(s.kept.Ranked) != Most || s.kept.Ranked[0] != code(0) || s.kept.Ranked[Most-1] != code(Most-1) {
		t.Errorf("ranked %d, first %s", len(s.kept.Ranked), s.kept.Ranked[0])
	}
	if _, ok := s.kept.Quotes[small]; !ok || len(s.kept.Quotes) != Most+1 {
		t.Errorf("%d quotes, the watchlist's own: %v", len(s.kept.Quotes), ok)
	}
	s.lookAndWait() // nothing is old
	if n := src.requests(); n != 11 {
		t.Errorf("asked again at once: %d", n)
	}
	c.add(openAge)
	s.lookAndWait() // only the table's
	if n := src.requests(); n != 11+8 {
		t.Errorf("a round took %d requests", n-11)
	}
	if src.asked[11][0] != small {
		t.Error("the watchlist's own is not in the round")
	}
	s.Close()

	again := open(t, src, dir, c, small)
	again.lookAndWait()
	if n := src.requests(); n != 19 || len(again.kept.Quotes) != Most+1 {
		t.Errorf("after a restart: %d requests, %d quotes", n, len(again.kept.Quotes))
	}
}

// The first refusal ends the run, and the next one comes much later.
func TestFirstRefusalEndsTheRun(t *testing.T) {
	src, c, dir := &fakeSource{n: 2050, failAt: 3}, noon(), t.TempDir()
	s := open(t, src, dir, c)
	s.lookAndWait()
	if n := src.requests(); n != 3 {
		t.Fatalf("%d requests, the third was refused", n)
	}
	if len(s.kept.Quotes) != 400 || len(s.kept.Ranked) != 400 {
		t.Errorf("what was read before is lost: %d", len(s.kept.Quotes))
	}
	s.Close()
	c.add(rest - time.Minute)
	s = open(t, src, dir, c) // a restart does not forget it
	s.lookAndWait()
	if n := src.requests(); n != 3 {
		t.Fatalf("asked %d times more while the source rests", n-3)
	}
	c.add(2 * time.Minute)
	src.failAt = 4
	s.lookAndWait()
	if n := src.requests(); n != 4 {
		t.Fatalf("%d requests", n)
	}
	c.add(rest + time.Minute)
	s.lookAndWait()
	if n := src.requests(); n != 4 {
		t.Errorf("the second rest is not longer")
	}
	c.add(rest)
	s.lookAndWait()
	if n := src.requests(); n != 4+9 || src.asked[4][0] != code(400) {
		t.Errorf("does not go on where it ended: %d requests", n-4)
	}
	if len(s.kept.Down) != 0 || len(s.kept.Ranked) != Most {
		t.Errorf("down %v, ranked %d", s.kept.Down, len(s.kept.Ranked))
	}
}

func TestFresh(t *testing.T) {
	at := func(d, h, m int) time.Time { return time.Date(2026, 12, d, h+5, m, 0, 0, time.UTC) } // New York's clock
	for _, c := range []struct {
		got, now time.Time
		want     bool
	}{
		{at(22, 12, 0), at(22, 12, 4), true},
		{at(22, 12, 0), at(22, 12, 6), false},
		{at(22, 15, 58), at(22, 16, 10), false}, // the last prices are still coming in
		{at(22, 16, 10), at(22, 18, 0), false},
		{at(22, 16, 25), at(22, 17, 59), true},
		{at(22, 16, 25), at(22, 18, 1), false}, // now the volumes are whole
		{at(22, 18, 1), at(23, 9, 0), true},
		{at(22, 18, 1), at(23, 9, 31), false},
		{at(24, 13, 30), at(27, 12, 0), false},
		{at(24, 15, 5), at(27, 12, 0), true}, // half a day, Christmas and a weekend
	} {
		if got := fresh(c.got.UnixMilli(), c.now, openAge); got != c.want {
			t.Errorf("read %s, at %s: %v", c.got, c.now, got)
		}
	}
}

func TestFacts(t *testing.T) {
	src, c := &appleSource{}, noon()
	s := open(t, src, t.TempDir(), c)
	f, ok := s.Facts(context.Background(), "US:AAPL")
	s.wg.Wait() // the filings
	if !ok || f.Sector != "tech" || f.Index != "500" || f.Cap != 1000 || f.PE != 0 {
		t.Errorf("before the filings: %+v %v", f, ok)
	}
	f, _ = s.Facts(context.Background(), "US:AAPL")
	if f.PE != 20 || f.PEFrom != "" || f.EPS != 0.05 || f.EPSEnd != "2026-09-26" || f.EarningsAt != c.now().Unix() || f.AvgVolume != 7 || f.Industry != "Technology Hardware, Storage & Peripherals" {
		t.Errorf("%+v", f)
	}
	if n := src.asked; n != 1 {
		t.Errorf("%d requests", n)
	}
	for range 3 {
		if _, ok := s.Facts(context.Background(), "US:NOSUCH"); ok {
			t.Error("facts of nothing")
		}
	}
	if n := src.asked; n != 2 {
		t.Errorf("%d requests, the unknown symbol is asked for again and again", n)
	}
	if _, ok := s.Facts(context.Background(), "TVC:SPX"); ok {
		t.Error("facts of an index")
	}
	c.add(factsAge)
	src.err = errors.New("403")
	for range 3 {
		if f, ok = s.Facts(context.Background(), "US:AAPL"); !ok || f.Cap != 1000 {
			t.Errorf("what was known is lost: %+v", f)
		}
	}
	if n := src.asked; n != 3 {
		t.Errorf("%d requests after a refusal", n-3)
	}
}

// A company without US filings has a ratio where two sources agree, and says
// why where it has none; what the second one said is kept for the table.
func TestFactsWithReportedQuarters(t *testing.T) {
	c, dir, sym := noon(), t.TempDir(), code(1)
	asked, sum, quarters, answers := 0, 0.0, 2, true
	start := func() *Store {
		s := open(t, &fakeSource{n: 5}, dir, c)
		s.reported = func(context.Context, string) (float64, int, bool) { asked++; return sum, quarters, answers }
		return s
	}
	s := start()
	ctx := context.Background()
	s.Facts(ctx, sym)
	s.wg.Wait()
	if f, _ := s.Facts(ctx, sym); f.PE != 0 || f.PEWhy != whyFew || asked != 1 {
		t.Errorf("two quarters: %+v, asked %d", f, asked)
	}
	sum, quarters = 0.51, 4
	c.add(25 * time.Hour)
	for range 3 {
		if f, _ := s.Facts(ctx, sym); f.PE != 20 || f.PEFrom != peQuoted || f.PEWhy != "" || asked != 2 {
			t.Errorf("four: %+v, asked %d", f, asked)
		}
	}
	s.Close()
	s = start()
	answers = false
	if f, _ := s.Facts(ctx, sym); f.PE != 20 || asked != 2 {
		t.Errorf("after a start: %+v, asked %d", f, asked)
	}
	c.add(25 * time.Hour)
	if f, _ := s.Facts(ctx, sym); f.PE != 20 || asked != 3 {
		t.Errorf("after a refusal: %+v, asked %d", f, asked)
	}
	s.Stocks(ctx, Query{})
	s.wg.Wait()
	for _, r := range s.Stocks(ctx, Query{}).Rows {
		if (r.Symbol == sym) != (r.PE != nil) || r.PE == nil && r.PEWhy != whyUnfiled {
			t.Errorf("row %+v", r)
		}
	}
}

// After a split the frames have the earnings a share of the old shares: the
// company's own list settles it, for the table too.
func TestFactsAfterASplit(t *testing.T) {
	c, src := noon(), &appleSource{ratio: 5.25} // the quote source is behind too
	s := open(t, src, t.TempDir(), c)
	asked := 0
	s.perShare = func(context.Context, string) (PerShare, bool) {
		asked++
		return PerShare{EPS: 0.05, End: "2026-09-26"}, true
	}
	src.share = 0.2
	ctx := context.Background()
	s.Facts(ctx, "US:AAPL")
	s.wg.Wait()
	for range 3 {
		if f, _ := s.Facts(ctx, "US:AAPL"); f.PE != 20 || f.EPS != 0.05 || f.PEFrom != "" || asked != 1 {
			t.Errorf("%+v, asked %d", f, asked)
		}
	}
	c.add(25 * time.Hour)
	if s.Facts(ctx, "US:AAPL"); asked != 2 {
		t.Errorf("asked %d a day later", asked)
	}
}

// Micron's year was read last week, and its next quarter by a page today: the
// table has it at once, though nothing but its own income bears it out.
func TestLearnANewerQuarter(t *testing.T) {
	c, src, dir := noon(), &appleSource{}, t.TempDir()
	s := open(t, src, dir, c)
	ctx := context.Background()
	s.Facts(ctx, "US:AAPL")
	s.wg.Wait()
	s.Learn("US:AAPL", PerShare{EPS: 0.049, End: "2026-09-26", Income: 49})
	if f, _ := s.Facts(ctx, "US:AAPL"); f.EPS != 0.05 {
		t.Errorf("of the same quarter: %+v", f)
	}
	s.Learn("US:AAPL", PerShare{EPS: 0.1, End: "2026-12-03", Income: 100})
	if f, _ := s.Facts(ctx, "US:AAPL"); f.PE != 10 || f.EPS != 0.1 || f.EPSEnd != "2026-12-03" {
		t.Errorf("a newer one: %+v", f)
	}
	s.Close()
	s = open(t, src, dir, c)
	s.Learn("US:AAPL", PerShare{EPS: 0.08, End: "2026-06-30", Income: 80})
	s.Learn("US:AAPL", PerShare{EPS: math.NaN(), End: "2027-01-01"})
	if f, _ := s.Facts(ctx, "US:AAPL"); f.EPS != 0.1 {
		t.Errorf("after a start, and an older one: %+v", f)
	}
	s.Learn("US:AAPL", PerShare{EPS: -0.1, End: "2027-01-02", Income: -100})
	if f, _ := s.Facts(ctx, "US:AAPL"); f.PE != 0 || f.PEWhy != whyLoss || f.EPS != -0.1 {
		t.Errorf("a loss: %+v", f)
	}
}

func TestKeep(t *testing.T) {
	m := map[string]Told{"old": {Got: 1}}
	got := func(x Told) int64 { return x.Got }
	day := (24 * time.Hour).Milliseconds()
	for i := range int64(askedMost + 5) {
		m = keep(m, strconv.FormatInt(i, 10), Told{Got: 40*day + i}, got)
	}
	if _, ok := m["4"]; ok || len(m) != askedMost || m["5"].Got == 0 {
		t.Errorf("%d kept", len(m))
	}
}

type appleSource struct {
	fakeSource
	asked int
	err   error
	share float64
	ratio float64
}

func (a *appleSource) Stocks(context.Context) ([]Listed, error) {
	return []Listed{{Symbol: "US:AAPL", Name: "Apple Inc."}}, nil
}

func (a *appleSource) Earnings(ctx context.Context) (map[int]Earned, error) {
	got, err := a.fakeSource.Earnings(ctx)
	if a.share != 0 {
		got[320193].Share.EPS = a.share
	}
	return got, err
}

func (a *appleSource) Quotes(_ context.Context, symbols []string) ([]market.StockQuote, error) {
	a.asked++
	if a.err != nil || symbols[0] != "US:AAPL" {
		return nil, a.err
	}
	return []market.StockQuote{{Symbol: "US:AAPL", Price: 1, Cap: 1000, PE: cmp.Or(a.ratio, 21), AvgVolume: 7}}, nil
}

func TestStocks(t *testing.T) {
	var b strings.Builder
	b.WriteString("Nasdaq Traded|Symbol|Security Name|Listing Exchange|Market Category|ETF|Round Lot Size|Test Issue|Financial Status|CQS Symbol|NASDAQ Symbol|NextShares\n")
	for i := range 1000 {
		fmt.Fprintf(&b, "Y|%s|Company %d Common Stock|N| |N|100|N||||N\n", codeOf(code(i)), i)
	}
	b.WriteString(`Y|SPY|SPDR S&P 500|P| |Y|100|N||SPY|SPY|N
Y|BRK.B|Berkshire Hathaway Inc. New Common Stock|N| |N|40|N||BRK.B|BRK.B|N
Y|TSM|Taiwan Semiconductor Manufacturing Company Ltd. American Depositary Shares|N| |N|100|N||TSM|TSM|N
Y|FNGO|MicroSectors FANG+ Index 2X Leveraged ETNs due January 8, 2038|P| |N|100|N||FNGO|FNGO|N
Y|SOMN|The Southern Company 2025 Series A Corporate Units|N| |N|100|N||SOMN|SOMN|N
Y|ZTST|Test Common Stock|N| |N|100|Y||ZTST|ZTST|N
Y|C$N|Citigroup Capital XIII 7.875% TruPS|N| |N|100|N||CpN|C-N|N
`)
	got, err := Stocks([]byte(b.String()))
	if err != nil {
		t.Fatal(err)
	}
	var tail []Listed
	for _, l := range got[1000:] {
		tail = append(tail, l)
	}
	want := []Listed{
		{Symbol: "US:BRK-B", Name: "Berkshire Hathaway Inc.", Venue: "NYSE"},
		{Symbol: "US:TSM", Name: "Taiwan Semiconductor Manufacturing Company Ltd.", Venue: "NYSE"},
	}
	if !slices.Equal(tail, want) {
		t.Errorf("%+v", tail)
	}
}

func TestSectors(t *testing.T) {
	if n := len(classes()); n < 1500 {
		t.Fatalf("%d stocks with a sector", n)
	}
	known := []string{"communication", "discretionary", "energy", "financials", "health", "industrials", "materials", "realestate", "staples", "tech", "utilities"}
	for code, c := range classes() {
		if !slices.Contains(known, c.Sector) {
			t.Errorf("%s: sector %q", code, c.Sector)
		}
	}
	if a, b := classOf("US:BRK-A"), classOf("US:BRK-B"); a.Industry != b.Industry || a.CIK != b.CIK || a.CIK == 0 {
		t.Errorf("the classes of one company: %+v %+v", a, b)
	}
}

// slowSource refuses, after a while.
type slowSource struct{ fakeSource }

func (f *slowSource) Quotes(ctx context.Context, symbols []string) ([]market.StockQuote, error) {
	time.Sleep(20 * time.Millisecond)
	return f.fakeSource.Quotes(ctx, symbols)
}

func TestManySymbolsAtOnceStopAtTheFirstRefusal(t *testing.T) {
	src := &slowSource{fakeSource{n: 50, failAt: 1}}
	s := open(t, src, t.TempDir(), noon())
	var wg sync.WaitGroup
	for i := range 50 {
		wg.Go(func() { s.Facts(context.Background(), code(i)) })
	}
	wg.Wait()
	if n := src.requests(); n != 1 {
		t.Errorf("%d requests, though the first was refused", n)
	}
}
