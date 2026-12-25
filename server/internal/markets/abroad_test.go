package markets

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"candle/market"
)

type abroadFake struct {
	mu    sync.Mutex
	asked []string // the first symbol of each request
	fail  error
	quote func(q *market.AbroadQuote)
}

func (f *abroadFake) AbroadQuotes(_ context.Context, symbols []string) ([]market.AbroadQuote, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, symbols[0])
	if f.fail != nil {
		return nil, f.fail
	}
	var out []market.AbroadQuote
	for i, s := range symbols {
		pct := float64(i%7) - 3
		q := market.AbroadQuote{Symbol: s, NameZh: "名" + s, Price: 100 + pct, Prev: 100, Open: 101, High: 110, Low: 95, Volume: 1e6, Turn: 1e8, Cap: 1e12 / float64(len(f.asked)*100+i), PE: 10, High52: 120, Low52: 60, Pct5: &pct, At: 1}
		if f.quote != nil {
			f.quote(&q)
		}
		out = append(out, q)
	}
	return out, nil
}

func (f *abroadFake) requests() int { f.mu.Lock(); defer f.mu.Unlock(); return len(f.asked) }

func openAbroad(t *testing.T, f *abroadFake, c *clock, dir string) *Abroad {
	t.Helper()
	a, err := OpenAbroad(AbroadConfig{Source: f, Dir: dir, Now: c.now, Pause: -1})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(a.Close)
	return a
}

// settle waits until no table is being read.
func (a *Abroad) settle(t *testing.T) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(time.Millisecond) {
		a.mu.Lock()
		busy := a.busy["hk"] || a.busy["cn"] || a.busy["jp"]
		a.mu.Unlock()
		if !busy {
			return
		}
	}
	t.Fatal("still reading")
}

func TestAbroadLists(t *testing.T) {
	seen := map[string]bool{}
	for name, least := range map[string]int{"hk": 742, "cn": 540, "jp": 1964} {
		m := abroadMarkets()[name]
		for _, s := range m.stocks {
			ex, code, _ := strings.Cut(s.symbol, ":")
			if seen[s.symbol] || s.index != "" || strings.Trim(code, "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ") != "" || !slices.Contains([]string{"HKEX", "SSE", "SZSE", "TSE"}, ex) {
				t.Errorf("%+v", s)
			}
			seen[s.symbol] = true
		}
		if len(m.stocks) != least {
			t.Errorf("%s: %d stocks", name, len(m.stocks))
		}
	}
	for _, s := range []string{"HKEX:00700", "HKEX:00005", "SSE:600519", "SZSE:300750", "TSE:7203", "TSE:6758"} {
		if !seen[s] {
			t.Errorf("no %s", s)
		}
	}
}

func TestAbroadHours(t *testing.T) {
	hk := abroadMarkets()["hk"].hours
	zone, _ := time.LoadLocation(hk.Zone)
	at := func(day, h, m int) time.Time { return time.Date(2026, 12, day, h, m, 0, 0, zone) } // the 23rd is a Wednesday
	for _, c := range []struct {
		round, now time.Time
		want       bool
	}{
		{time.UnixMilli(0), at(23, 7, 0), true},
		{at(23, 10, 0), at(23, 10, 4), false}, {at(23, 10, 0), at(23, 10, 5), true},
		{at(23, 16, 10), at(23, 16, 14), false}, {at(23, 16, 29), at(23, 16, 30), true}, // once more when the day's numbers are the last
		{at(23, 16, 31), at(24, 9, 29), false}, {at(23, 16, 31), at(24, 9, 30), true},
		{at(25, 16, 31), at(27, 12, 0), false}, {at(25, 12, 0), at(27, 12, 0), true}, {at(25, 16, 31), at(28, 9, 0), false},
	} {
		if got := hk.due(c.round.UnixMilli(), c.now, openAge); got != c.want {
			t.Errorf("read %v, now %v: %v", c.round, c.now, got)
		}
	}
}

func TestAbroadTable(t *testing.T) {
	c := &clock{t: time.Date(2026, 12, 23, 2, 0, 0, 0, time.UTC)} // 10:00 in Hong Kong
	f, dir := &abroadFake{}, t.TempDir()
	f.quote = func(q *market.AbroadQuote) {
		switch q.Symbol {
		case "HKEX:00700":
			q.Name, q.Price, q.PE = "TENCENT", 105, -3
		}
	}
	a := openAbroad(t, f, c, dir)
	n := len(abroadMarkets()["hk"].stocks)
	batches := (n + market.AbroadBatch - 1) / market.AbroadBatch
	a.List(context.Background(), "hk", Query{Limit: 5})
	a.settle(t)
	r := a.List(context.Background(), "hk", Query{Limit: 5, Text: "tenc"})
	if r.State != "ok" || r.Count != n || r.Total != 1 || r.Market != "hk" || r.Currency != "HKD" || r.Hours.Zone != "Asia/Hong_Kong" || f.requests() != batches {
		t.Fatalf("%+v after %d requests", r, f.requests())
	}
	row := r.Rows[0]
	if row.Symbol != "HKEX:00700" || row.Name != "TENCENT" || row.NameZh != "名HKEX:00700" || row.Venue != "HKEX" || row.Sector != "" || row.Index != "" || *row.Pct != 5 || *row.Range != 15 || row.PE != nil || row.PEWhy != "loss" || *row.FromHigh != -12.5 {
		t.Errorf("%+v", row)
	}
	for _, text := range []string{"00700", "9988", "名HKEX:00700"} {
		if r := a.List(context.Background(), "hk", Query{Limit: 5, Text: text}); r.Total != 1 {
			t.Errorf("%q: %d", text, r.Total)
		}
	}
	if r := a.List(context.Background(), "hk", Query{Limit: 9, Sort: "pct5", Where: []Between{{Column: "pct5", Min: 1, Max: 2}}}); r.Total == 0 || r.Total >= n || *r.Rows[0].Pct5 != 2 {
		t.Errorf("%d", r.Total)
	}
	l := a.Lists(context.Background(), "hk", Query{ByIndustry: true}, 4)
	if len(l.Groups) != 1 || l.Breadth.Up == 0 || len(l.Tops) != len(stockTops)-2 || len(l.Tops[0].Rows) != 4 || l.Currency != "HKD" {
		t.Errorf("%d groups, %+v, %d tops", len(l.Groups), l.Breadth, len(l.Tops))
	}
	if slices.ContainsFunc(f.asked, func(s string) bool { return !strings.HasPrefix(s, "HKEX:") }) {
		t.Errorf("markets nobody looks at were read: %v", f.asked)
	}

	// A refusal of one market is one of all; what is known stays.
	f.fail = errors.New("403")
	c.add(openAge)
	a.List(context.Background(), "hk", Query{Limit: 5})
	a.settle(t)
	was := f.requests()
	if was != batches+1 {
		t.Errorf("%d requests after a refusal", was-batches)
	}
	if r := a.List(context.Background(), "cn", Query{Limit: 5}); r.State != "unavailable" || r.Next == 0 || f.requests() != was {
		t.Errorf("%+v", r)
	}
	if r := a.List(context.Background(), "hk", Query{Limit: 5}); r.State != "unavailable" || r.Count != n {
		t.Errorf("%s with %d", r.State, r.Count)
	}

	// After a start it is all there, and the refusal still holds.
	a.Close()
	f.fail = nil
	b := openAbroad(t, f, c, dir)
	if r := b.List(context.Background(), "hk", Query{Limit: 5}); r.Count != n || r.State != "unavailable" || f.requests() != was {
		t.Errorf("%s with %d", r.State, r.Count)
	}
	c.add(rest)
	b.List(context.Background(), "hk", Query{Limit: 5})
	b.settle(t)
	if r := b.List(context.Background(), "hk", Query{Limit: 5}); r.State != "ok" || f.requests() != was+batches {
		t.Errorf("%s after %d", r.State, f.requests()-was)
	}
}

func TestOverSessions(t *testing.T) {
	year, other, none := 71.93, 5.0, 0.0
	at := func(m time.Month, d int) int64 { return time.Date(2026, m, d, 8, 0, 0, 0, time.UTC).UnixMilli() }
	for _, c := range []struct {
		at   int64
		pct  *float64
		n    int
		want bool
	}{
		{at(12, 23), &year, 5, false}, {at(12, 23), &year, 60, false}, {at(12, 23), &other, 60, true}, {at(12, 23), nil, 60, false},
		{at(4, 1), &year, 60, true}, {at(4, 1), &year, 20, false}, {at(1, 9), &year, 5, true}, {at(6, 30), &year, 60, false},
	} {
		if got := overSessions(market.AbroadQuote{At: c.at, PctYtd: &year}, c.pct, c.n); (got != nil) != c.want {
			t.Errorf("%d sessions on %v: %v", c.n, time.UnixMilli(c.at).UTC(), got)
		}
	}
	if overSessions(market.AbroadQuote{At: at(12, 23), PctYtd: &none}, &none, 5) == nil {
		t.Error("a stock that rests has not moved")
	}
}

func TestAbroadQuery(t *testing.T) {
	where := func(id string) Query { return Query{Where: []Between{{Column: id}}} }
	for _, q := range []Query{{}, {Sort: "pctYtd"}, where("yield"), {Compare: []Compare{compare(t, "price:gt:open")}},
		{Cols: []string{"rsi"}}, {Compare: []Compare{compare(t, "price:up:3")}}, {Compare: []Compare{compare(t, "price:gt:ema.50")}}} {
		if !q.Abroad() {
			t.Errorf("%+v", q)
		}
	}
	for _, q := range []Query{{Cols: []string{"beta"}}, {Cols: []string{"revenue"}}, {Sort: "beta"}, {Sort: "country"}, where("avgVolume"), where("rank"), {Countries: []string{"US"}}} {
		if q.Abroad() {
			t.Errorf("%+v", q)
		}
	}
	if !(Query{Sort: "pct5"}).AbroadOnly() || (Query{Sort: "pct"}).AbroadOnly() {
		t.Error("AbroadOnly")
	}
}

// A page has to say how old the prices are by the trades in them: a source may
// be late, and is asked at another time than it is of.
func TestAbroadSaysOfWhenItIs(t *testing.T) {
	tokyo, _ := time.LoadLocation("Asia/Tokyo")
	c := &clock{t: time.Date(2026, 12, 24, 9, 40, 0, 0, tokyo)}
	f := &abroadFake{quote: func(q *market.AbroadQuote) {
		q.At, q.VolRate = 1, 14.8
		switch q.Symbol {
		case "TSE:7203", "HKEX:00700":
			q.At = c0(q.Symbol)
		case "TSE:6758", "HKEX:00005": // a clock that goes wrong
			q.At = time.Date(2027, 1, 1, 0, 0, 0, 0, tokyo).UnixMilli()
		}
	}}
	a := openAbroad(t, f, c, t.TempDir())
	ask := func(name string) Reply {
		a.List(context.Background(), name, Query{Limit: 5})
		a.settle(t)
		return a.List(context.Background(), name, Query{Limit: 5})
	}
	if r := ask("jp"); r.PriceAt != c.now().Unix() || r.Late != 20 || r.AsOf != c.now().Unix() {
		t.Errorf("a trade of tomorrow is %d, now is %d, late %d", r.PriceAt, c.now().Unix(), r.Late)
	}
	f.mu.Lock()
	f.quote = func(q *market.AbroadQuote) {
		if q.At, q.VolRate = 1, 14.8; q.Symbol == "TSE:7203" || q.Symbol == "HKEX:00700" {
			q.At = c0(q.Symbol)
		}
	}
	f.mu.Unlock()
	c.add(openAge)
	if r := ask("jp"); r.PriceAt != c0("TSE:7203")/1000 || r.AsOf != c.now().Unix() || r.Late != 20 || r.Total != r.Count {
		t.Errorf("of %d, asked at %d, late %d", r.PriceAt, r.AsOf, r.Late)
	}
	c.add(7 * time.Hour) // the close is long over: these are the last prices
	if r := ask("jp"); r.Late != 0 || r.PriceAt == 0 {
		t.Errorf("late %d after the close", r.Late)
	}
}

// c0 is when the last trade of a stock was in the test above.
func c0(string) int64 {
	tokyo, _ := time.LoadLocation("Asia/Tokyo")
	return time.Date(2026, 12, 24, 9, 20, 23, 0, tokyo).UnixMilli()
}

func TestThePaceOfTheFirstMinutes(t *testing.T) {
	hk := abroadMarkets()["hk"].hours
	zone, _ := time.LoadLocation(hk.Zone)
	at := func(day, h, m, s int) time.Time { return time.Date(2026, 12, day, h, m, s, 0, zone) }
	c := &clock{t: at(24, 10, 0, 0)}
	when := map[string]time.Time{
		"HKEX:00700": at(24, 9, 20, 23), "HKEX:00005": at(24, 9, 31, 20), "HKEX:09988": at(24, 9, 44, 59),
		"HKEX:01810": at(24, 9, 45, 0), "HKEX:03690": at(24, 9, 59, 0), "HKEX:00941": at(23, 16, 8, 0),
	}
	a := openAbroad(t, &abroadFake{quote: func(q *market.AbroadQuote) {
		if q.VolRate = 6.28; !when[q.Symbol].IsZero() {
			q.At = when[q.Symbol].UnixMilli()
		}
	}}, c, t.TempDir())
	a.List(context.Background(), "hk", Query{Limit: 5})
	a.settle(t)
	r := a.List(context.Background(), "hk", Query{Limit: LimitMost, Judged: true, Where: []Between{{Column: "relVolume", Min: 5, Max: 9}}})
	in := func(sym string) bool { return slices.ContainsFunc(r.Rows, func(x Row) bool { return x.Symbol == sym }) }
	for sym, want := range map[string]bool{"HKEX:00700": false, "HKEX:00005": false, "HKEX:09988": false, "HKEX:01810": true, "HKEX:03690": true, "HKEX:00941": true} {
		if in(sym) != want || slices.Contains(r.Unsure, sym) == want {
			t.Errorf("%s: %t, want %t; not known %t", sym, in(sym), want, slices.Contains(r.Unsure, sym))
		}
	}
	for _, x := range []struct {
		at   time.Time
		want bool
	}{{at(24, 9, 29, 0), false}, {at(24, 9, 30, 0), true}, {at(24, 12, 30, 0), true}, {at(24, 16, 29, 0), true}, {at(24, 16, 30, 0), false}, {at(26, 11, 0, 0), false}} {
		if got := hk.trades(x.at); got != x.want {
			t.Errorf("%s: %t", x.at, got)
		}
	}
}
