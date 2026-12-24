package paper

import (
	"context"
	"math"
	"slices"
	"sync"
	"testing"
	"time"
)

// divided is a market whose shares split 4 for 1 on 17 December 2026, told of
// when known is set.
func divided(t *testing.T, known *bool) (*fakeMarket, *Manager, string) {
	t.Helper()
	f := &fakeMarket{bars: map[string][]Bar{}}
	f.set("2026-12-16T15:00:00Z")
	c := f.config(t.TempDir())
	at, _ := time.Parse(time.RFC3339, "2026-12-17T05:00:00Z")
	c.Splits = func(context.Context, string, time.Time) []Split {
		if !*known {
			return nil
		}
		return []Split{{At: at.Unix() - 900*86_400, New: 10, Old: 1}, {At: at.Unix(), New: 4, Old: 1}}
	}
	m, err := Open(c)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(m.Close)
	id := m.accounts[0].ID
	m.OnQuote(sym, 399)
	m.OnQuote(sym, 400)
	_, o, err := m.Place(ctx, id, Request{Symbol: sym, Side: Buy, Type: Market, Qty: 10, Levels: []Level{{TP: 480, SL: 360, Percent: 100}}}, nil)
	if err != nil || o.Status != Filled {
		t.Fatalf("%+v %v", o, err)
	}
	if _, _, err := m.Place(ctx, id, Request{Symbol: sym, Side: Buy, Type: Limit, Limit: 300, Qty: 2}, nil); err != nil {
		t.Fatal(err)
	}
	return f, m, id
}

func TestSplitConvertsPositionAndOrders(t *testing.T) {
	known := false
	f, m, id := divided(t, &known)
	before := get(t, m, id)
	f.set("2026-12-17T14:30:05Z")
	m.OnQuote(sym, 101) // a stop at 360 must not go off
	v := get(t, m, id)
	if p := v.Positions[sym]; p == nil || p.Qty != 10 || len(v.Orders) != 3 || v.MaxDD != before.MaxDD {
		t.Fatalf("not held: %+v", v)
	}
	if _, _, err := m.Place(ctx, id, Request{Symbol: sym, Side: Sell, Type: Market, Qty: 1}, nil); err == nil {
		t.Fatal("an order in shares nobody knows the size of")
	}
	known = true
	f.set("2026-12-17T14:36:00Z")
	m.Poll(ctx)
	m.OnQuote(sym, 101.5)
	v = get(t, m, id)
	p := v.Positions[sym]
	if p == nil || p.Qty != 40 || p.Avg != 100 {
		t.Fatalf("%+v", p)
	}
	want := map[string][3]float64{RoleTP: {40, 120, 0}, RoleSL: {40, 0, 90}, "": {8, 75, 0}}
	for _, o := range v.Orders {
		if got := [3]float64{o.Qty, o.Limit, o.Stop}; got != want[o.Role] {
			t.Errorf("%s %v", o.Role, got)
		}
	}
	// 40 shares at 100 now worth 101.5.
	if math.Abs(v.Figures.Equity-100_060) > 1e-6 {
		t.Errorf("equity %v", v.Figures.Equity)
	}
	m.Poll(ctx)
	if get(t, m, id).Positions[sym].Qty != 40 {
		t.Error("split twice")
	}
	m.OnQuote(sym, 89)
	if tr := tradesOf(m, id); len(tr) != 1 || tr[0].Exit != 89 || tr[0].Qty != 40 || math.Abs(tr[0].PnL+440) > 1e-6 {
		t.Errorf("the stop after it: %+v", tr)
	}
}

// A crash of the size of a split is believed once nobody has told of one.
func TestJumpWithoutSplit(t *testing.T) {
	known := false
	f, m, id := divided(t, &known)
	f.set("2026-12-17T14:30:05Z")
	m.OnQuote(sym, 200)
	m.Poll(ctx)
	if get(t, m, id).Positions[sym] == nil {
		t.Fatal("not held")
	}
	at, _ := time.Parse(time.RFC3339, "2026-12-17T14:30:00Z")
	f.add(Bar{T: at.Unix(), O: 199, H: 205, L: 198, C: 204})
	f.set("2026-12-17T15:01:00Z")
	m.Poll(ctx)
	if tr := tradesOf(m, id); len(tr) != 1 || tr[0].Exit != 199 {
		t.Fatalf("not at the open of the day: %+v", tr)
	}
}

func TestLikeSplit(t *testing.T) {
	for _, c := range []struct {
		from, to float64
		want     bool
	}{{400, 101, true}, {10, 98, true}, {100, 80, false}, {100, 95, false}, {100, 0, false}, {150, 100, true}, {100, 71, true}} {
		if likeSplit(c.from, c.to) != c.want {
			t.Errorf("%v → %v", c.from, c.to)
		}
	}
	// Shares are put together by any number: 9, 35, 75, 250.
	for n := 2.0; n <= 300; n++ {
		for _, moved := range []float64{0.9, 1, 1.1} {
			if !likeSplit(1, n*moved) || !likeSplit(n*moved, 1) {
				t.Errorf("%v for 1, the price moved by %v", n, moved)
			}
		}
	}
}

// bought is an account that holds 10 shares at 400 since the day before they
// split, without a stop.
func bought(t *testing.T, dir string, splits func() []Split) (*fakeMarket, *Manager, string) {
	t.Helper()
	f := &fakeMarket{bars: map[string][]Bar{}}
	f.set("2026-12-16T15:00:00Z")
	c := f.config(dir)
	c.Splits = func(context.Context, string, time.Time) []Split { return splits() }
	m, err := Open(c)
	if err != nil {
		t.Fatal(err)
	}
	id := m.accounts[0].ID
	m.OnQuote(sym, 399)
	m.OnQuote(sym, 400)
	if _, o, err := m.Place(ctx, id, Request{Symbol: sym, Side: Buy, Type: Market, Qty: 10}, nil); err != nil || o.Status != Filled {
		t.Fatalf("%+v %v", o, err)
	}
	return f, m, id
}

func midnight(t *testing.T, day string) int64 {
	t.Helper()
	at, err := time.Parse(time.RFC3339, day+"T05:00:00Z")
	if err != nil {
		t.Fatal(err)
	}
	return at.Unix()
}

// A split that is told of only after the price was believed and shares were
// traded at it: those from before are converted, those from after are not.
func TestSplitToldAfterATrade(t *testing.T) {
	for _, c := range []struct {
		side           string
		qty, want, avg float64
	}{{Buy, 2, 42, 100}, {Sell, 3, 37, 2800. / 37}} {
		var list []Split
		f, m, id := bought(t, t.TempDir(), func() []Split { return list })
		f.set("2026-12-17T14:30:05Z")
		m.OnQuote(sym, 100)
		f.set("2026-12-17T15:05:00Z")
		m.Poll(ctx) // nobody told of one: it is a price
		m.OnQuote(sym, 100.5)
		m.OnQuote(sym, 100)
		if _, o, err := m.Place(ctx, id, Request{Symbol: sym, Side: c.side, Type: Market, Qty: c.qty}, nil); err != nil || o.Status != Filled || o.FillPrice != 100 {
			t.Fatalf("%+v %v", o, err)
		}
		if _, err := m.Protect(ctx, id, sym, []Level{{SL: 90, Percent: 100}}, nil); err != nil {
			t.Fatal(err)
		}
		list = []Split{{At: midnight(t, "2026-12-17"), New: 4, Old: 1}}
		f.set("2026-12-17T16:00:00Z")
		for range 2 {
			m.Poll(ctx)
			m.OnQuote(sym, 100)
			v := get(t, m, id)
			if p := v.Positions[sym]; p == nil || p.Qty != c.want || math.Abs(p.Avg-c.avg) > 1e-6 || math.Abs(v.Figures.Equity-100_000) > 1e-4 {
				t.Fatalf("%s: %+v equity %v", c.side, p, v.Figures.Equity)
			}
			if o := v.Orders; len(o) != 1 || o[0].Qty != c.want || o[0].Stop != 90 {
				t.Fatalf("%s: the stop made after it: %+v", c.side, o)
			}
		}
		m.Close()
	}
}

// The day of a split is corrected: it is carried out once, also after a
// restart and when the first day is not told any more.
func TestSplitWithACorrectedDay(t *testing.T) {
	list := []Split{{At: midnight(t, "2026-12-17"), New: 4, Old: 1}}
	dir := t.TempDir()
	f, m, id := bought(t, dir, func() []Split { return list })
	f.set("2026-12-17T14:30:05Z")
	m.Poll(ctx)
	m.OnQuote(sym, 100)
	m.Close()
	list = []Split{{At: midnight(t, "2026-12-18"), New: 4, Old: 1}}
	f.set("2026-12-18T15:00:00Z")
	c := f.config(dir)
	var mu sync.Mutex
	c.Splits = func(context.Context, string, time.Time) []Split { mu.Lock(); defer mu.Unlock(); return list }
	m, err := Open(c)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	m.Poll(ctx)
	if p := get(t, m, id).Positions[sym]; p == nil || p.Qty != 40 || p.Avg != 100 {
		t.Fatalf("%+v", p)
	}
	// Half a year later the same ratio is another split.
	mu.Lock()
	list = append(slices.Clone(list), Split{At: midnight(t, "2027-06-17"), New: 4, Old: 1})
	mu.Unlock()
	f.set("2027-06-17T15:00:00Z")
	m.Poll(ctx)
	m.OnQuote(sym, 25)
	if p := get(t, m, id).Positions[sym]; p == nil || p.Qty != 160 || p.Avg != 25 {
		t.Fatalf("%+v", p)
	}
}

// The limits of an account for the regular hours fill at the open's price, not
// at theirs, though quotes came all morning.
func TestLimitAtTheOpenOfADay(t *testing.T) {
	f := &fakeMarket{bars: map[string][]Bar{}}
	f.set("2026-12-16T15:00:00Z")
	m, id := open(t, f, t.TempDir())
	defer m.Close()
	m.OnQuote(sym, 99)
	m.OnQuote(sym, 100)
	if _, _, err := m.Place(ctx, id, Request{Symbol: sym, Side: Buy, Type: Limit, Limit: 98, Qty: 10}, nil); err != nil {
		t.Fatal(err)
	}
	f.set("2026-12-17T14:29:50Z")
	m.OnQuote(sym, 95.5)
	f.set("2026-12-17T14:30:01Z")
	m.OnQuote(sym, 95)
	if p := get(t, m, id).Positions[sym]; p == nil || p.Avg != 95 {
		t.Fatalf("%+v", p)
	}
}

// The ratios against returns written out day by day.
func TestRatiosOverCalendarDays(t *testing.T) {
	const day = 86_400
	equity := map[int]float64{0: 1000, 1: 1010, 4: 990, 5: 1005, 6: 1020, 7: 1015, 11: 1040}
	var curve []EquityPoint
	var returns []float64
	last := 1000.0
	for d := 0; d <= 11; d++ {
		v, ok := equity[d]
		if ok {
			curve = append(curve, EquityPoint{T: int64(d)*day + 100, Equity: v * 0.9}, EquityPoint{T: int64(d)*day + 900, Equity: v})
		} else {
			v = last
		}
		if d > 0 {
			returns = append(returns, v/last-1)
		}
		last = v
	}
	mean, dev, down := 0.0, 0.0, 0.0
	for _, x := range returns {
		mean += x / 11
	}
	for _, x := range returns {
		dev += (x - mean) * (x - mean) / 11
		if x < 0 {
			down += x * x / 11
		}
	}
	sharpe, sortino := ratios(curve)
	if math.Abs(sharpe-mean/math.Sqrt(dev)*math.Sqrt(365)) > 1e-9 || math.Abs(sortino-mean/math.Sqrt(down)*math.Sqrt(365)) > 1e-9 {
		t.Errorf("%v %v", sharpe, sortino)
	}
}

// A position held for a year keeps the end of each day in its curve, and with
// it the ratios of the whole curve.
func TestCurveKeepsItsDays(t *testing.T) {
	a := newAccount("a1", "", KindPaper, "USD", 100_000, DefaultSettings(), 0)
	s := &step{a: a}
	all := slicesOf(a.Equity)
	for i := int64(1); i <= 365*288; i++ {
		a.Balance = 100_000 + float64(i)/50 + 900*math.Sin(float64(i)/700)
		s.sample(i * 300)
		all = append(all, a.Equity[len(a.Equity)-1])
	}
	if len(a.Equity) > maxEquity {
		t.Fatal(len(a.Equity))
	}
	ends := map[int64]bool{}
	for _, p := range a.Equity {
		ends[p.T] = true
	}
	for d := int64(0); d < 365; d++ {
		if !ends[(d+1)*86_400-300] {
			t.Fatalf("day %d has lost its end", d)
		}
	}
	s1, d1 := ratios(all)
	s2, d2 := ratios(a.Equity)
	if math.Abs(s1-s2) > 1e-9 || math.Abs(d1-d2) > 1e-9 {
		t.Errorf("%v %v, %v %v", s1, s2, d1, d2)
	}
}

func slicesOf(list []EquityPoint) []EquityPoint { return append([]EquityPoint(nil), list...) }

func tradesOf(m *Manager, id string) []Trade {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]Trade(nil), m.find(id).Trades...)
}

// A split that was put off is told for its old day: the price opens as before,
// and nothing is converted until it moves like the split.
func TestSplitPutOff(t *testing.T) {
	known := true
	f, m, id := divided(t, &known) // told for the 17th; a target at 480
	f.set("2026-12-17T14:29:00Z")
	m.Poll(ctx)
	m.OnQuote(sym, 400)
	for _, at := range []string{"2026-12-17T14:30:05Z", "2026-12-17T15:10:00Z", "2026-12-18T15:00:00Z"} {
		f.set(at)
		m.OnQuote(sym, 401)
		m.OnQuote(sym, 400)
		m.Poll(ctx)
		v := get(t, m, id)
		if p := v.Positions[sym]; p == nil || p.Qty != 10 || p.Avg != 400 || len(v.Orders) != 3 || v.Figures.Equity != 100_000 {
			t.Fatalf("%s: %+v equity %v", at, p, v.Figures.Equity)
		}
	}
	// Two more at the old price; then it comes, and the source still has the 17th.
	if _, o, err := m.Place(ctx, id, Request{Symbol: sym, Side: Buy, Type: Market, Qty: 2}, nil); err != nil || o.Status != Filled {
		t.Fatalf("%+v %v", o, err)
	}
	f.set("2026-12-21T14:30:05Z")
	m.OnQuote(sym, 103)
	for range 2 {
		v := get(t, m, id)
		if p := v.Positions[sym]; p == nil || p.Qty != 48 || p.Avg != 100 || math.Abs(v.Figures.Equity-100_144) > 1e-6 {
			t.Fatalf("%+v equity %v", p, v.Figures.Equity)
		}
		m.Poll(ctx)
	}
}

// A small split that is known before the open: its price is not one that a
// stop goes off at, though it is too near the old one to wait for.
func TestSmallSplitAtTheOpen(t *testing.T) {
	list := []Split{{At: midnight(t, "2026-12-17"), New: 5, Old: 4}}
	f, m, id := bought(t, t.TempDir(), func() []Split { return list })
	defer m.Close()
	if _, err := m.Protect(ctx, id, sym, []Level{{SL: 360, Percent: 100}}, nil); err != nil {
		t.Fatal(err)
	}
	f.set("2026-12-17T14:29:00Z")
	m.Poll(ctx)
	m.OnQuote(sym, 400.5) // a last word at the old price
	f.set("2026-12-17T14:30:05Z")
	m.OnQuote(sym, 322)
	v := get(t, m, id)
	if p := v.Positions[sym]; p == nil || p.Qty != 12.5 || p.Avg != 320 || len(v.Orders) != 1 || v.Orders[0].Stop != 288 || math.Abs(v.Figures.Equity-100_025) > 1e-6 {
		t.Fatalf("%+v %+v", p, v)
	}
}

// The server was off on the day of the split: the minutes since are gone
// through in the new shares.
func TestSplitWhileTheServerWasOff(t *testing.T) {
	dir := t.TempDir()
	f, m, id := bought(t, dir, func() []Split { return nil })
	if _, err := m.Protect(ctx, id, sym, []Level{{SL: 360, Percent: 100}}, nil); err != nil {
		t.Fatal(err)
	}
	m.Close()
	open := midnight(t, "2026-12-17") + 34_200
	f.add(Bar{T: open, O: 101, H: 102, L: 100, C: 101})
	f.add(Bar{T: open + 60, O: 95, H: 95, L: 88, C: 89})
	f.set("2026-12-18T15:00:00Z")
	c := f.config(dir)
	c.Splits = func(context.Context, string, time.Time) []Split {
		return []Split{{At: midnight(t, "2026-12-17"), New: 4, Old: 1}}
	}
	m, err := Open(c)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	m.Poll(ctx)
	if tr := tradesOf(m, id); len(tr) != 1 || tr[0].Exit != 90 || tr[0].Qty != 40 || tr[0].ExitTime != open+60 {
		t.Fatalf("%+v", tr)
	}
}

func TestMoveLikeSplit(t *testing.T) {
	for _, c := range []struct {
		from, to, f float64
		want        bool
	}{{400, 100, 4, true}, {400, 130, 4, true}, {400, 80, 4, true}, {400, 400, 4, false}, {400, 250, 4, false}, {10, 200, 0.05, true}, {10, 130, 0.05, true}, {10, 11, 0.05, false}, {200, 100, 0.5, false}, {400, 325, 1.25, true}, {400, 390, 1.25, false}} {
		if got := (Move{From: c.from, To: c.to}).like(c.f); got != c.want {
			t.Errorf("%+v", c)
		}
	}
}
