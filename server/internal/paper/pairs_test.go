package paper

import (
	"math"
	"testing"
)

// two is a pair around a price of 100: a stop to buy above and one to sell below.
func two(buy, sell float64) Request {
	return Request{ClientID: "p1", Symbol: sym, Side: Buy, Type: Stop, Stop: buy, Qty: 10, Levels: []Level{{TP: buy + 10, SL: buy - 5, Percent: 100}},
		OCO: &Request{Side: Sell, Type: Stop, Stop: sell, Qty: 10, Levels: []Level{{TP: sell - 10, SL: sell + 5, Percent: 100}}}}
}

func paired(t *testing.T) (*fakeMarket, *Manager, string) {
	t.Helper()
	f := &fakeMarket{bars: map[string][]Bar{}}
	f.set("2026-12-16T15:00:00Z")
	m, id := open(t, f, t.TempDir())
	t.Cleanup(m.Close)
	m.OnQuote(sym, 99)
	m.OnQuote(sym, 100)
	return f, m, id
}

func TestPairOneCancelsTheOther(t *testing.T) {
	for _, c := range []struct {
		to   float64
		side string
		qty  float64
	}{{106, Buy, 10}, {94, Sell, -10}} {
		_, m, id := paired(t)
		_, o, err := m.Place(ctx, id, two(105, 95), nil)
		if err != nil || o.Status != Working || o.Group == "" {
			t.Fatalf("%+v %v", o, err)
		}
		if _, again, _ := m.Place(ctx, id, two(105, 95), nil); again.ID != o.ID || len(get(t, m, id).Orders) != 2 {
			t.Fatal("placed twice")
		}
		// Only one of the two will need its margin: 10 at 105, half of it.
		if need := get(t, m, id).Figures.OrderMargin; math.Abs(need-525) > 1e-9 {
			t.Errorf("margin %v", need)
		}
		m.OnQuote(sym, c.to)
		v := get(t, m, id)
		if p := v.Positions[sym]; p == nil || p.Qty != c.qty || p.Avg != c.to {
			t.Fatalf("%+v", p)
		}
		if len(v.Orders) != 2 || v.Orders[0].Role == "" || v.Orders[1].Role == "" {
			t.Fatalf("only the exits of the one that filled are left: %+v", v.Orders)
		}
		h := m.find(id).History
		if last := h[len(h)-1]; last.Status != Cancelled || last.Reason != ReasonOCO || last.Side == c.side {
			t.Errorf("%+v", last)
		}
	}
}

func TestPairIsRefusedAsAWhole(t *testing.T) {
	_, m, id := paired(t)
	cases := map[string]Request{ReasonWrongSide: two(105, 101), ReasonBracket: two(105, 95), ReasonMargin: two(105, 95), ReasonPairNow: two(105, 95)}
	r := cases[ReasonBracket]
	r.OCO.Levels = []Level{{TP: 120, Percent: 100}}
	r = cases[ReasonMargin]
	r.OCO.Qty = 1e6
	r = cases[ReasonPairNow]
	r.OCO.Type, r.OCO.Limit, r.OCO.Levels = Limit, 99, nil
	for want, r := range cases {
		r.ClientID = want
		_, o, err := m.Place(ctx, id, r, nil)
		if err != nil || o.Status != Rejected || o.Reason != want {
			t.Errorf("%s: %+v %v", want, o, err)
		}
	}
	if v := get(t, m, id); len(v.Orders) != 0 || len(v.Positions) != 0 {
		t.Fatalf("one of a refused pair is there: %+v", v.Orders)
	}
	bad := two(105, 95)
	bad.OCO.OCO = &Request{}
	market := two(105, 95)
	market.OCO = &Request{Side: Buy, Type: Market, Qty: 1}
	for _, r := range []Request{bad, market} {
		if _, _, err := m.Place(ctx, id, r, nil); err == nil {
			t.Errorf("taken: %+v", r.OCO)
		}
	}
}

// Orders that wait become a pair, change partners and part again.
func TestPairOfOrdersThatWait(t *testing.T) {
	f, m, id := paired(t)
	place := func(side string, limit float64) string {
		_, o, err := m.Place(ctx, id, Request{Symbol: sym, Side: side, Type: Limit, Limit: limit, Qty: 1}, nil)
		if err != nil || o.Status != Working {
			t.Fatalf("%+v %v", o, err)
		}
		return o.ID
	}
	a, b, c := place(Buy, 95), place(Sell, 105), place(Buy, 90)
	since := m.find(id).Orders[0].Since
	link := func(o, with string) {
		t.Helper()
		if _, _, err := m.Modify(ctx, id, o, Change{OCO: &with}); err != nil {
			t.Fatal(err)
		}
	}
	groups := func() map[string]string {
		out := map[string]string{}
		for _, o := range get(t, m, id).Orders {
			out[o.ID] = o.Group
		}
		return out
	}
	f.set("2026-12-16T15:05:00Z")
	link(a, b)
	if g := groups(); g[a] == "" || g[a] != g[b] || g[c] != "" {
		t.Fatal(g)
	}
	if m.find(id).Orders[0].Since != since {
		t.Error("prices since the order was made no longer count")
	}
	link(c, b)
	if g := groups(); g[a] != "" || g[c] == "" || g[c] != g[b] {
		t.Fatal(g)
	}
	link(b, "")
	if g := groups(); g[a]+g[b]+g[c] != "" {
		t.Fatal(g)
	}
	link(a, b)
	if _, err := m.Cancel(id, a); err != nil {
		t.Fatal(err)
	}
	if g := groups(); len(g) != 2 || g[b] != "" {
		t.Fatalf("the one that is left is by itself: %v", g)
	}
	for _, with := range []string{b, a, "o99"} {
		if _, _, err := m.Modify(ctx, id, b, Change{OCO: &with}); err == nil {
			t.Errorf("paired with %s", with)
		}
	}
}

// A minute that reaches both: the nearer one fills, and only that one.
func TestPairInsideOneBar(t *testing.T) {
	for _, c := range []struct {
		open, avg, qty float64
	}{{98, 95, -10}, {102, 105, 10}} {
		a := newAccount("a1", "", KindPaper, "USD", 100_000, DefaultSettings(), 0)
		a.Facts[sym] = Facts{Class: "stock", Currency: "USD", Tick: 0.01, Point: 1, Rate: 1}
		a.Marks[sym] = Mark{Price: 100, T: 1}
		s := &step{a: a, now: 1, source: SourceMinute}
		r := two(105, 95)
		r.Levels, r.OCO.Levels = nil, nil
		if o, err := s.place(r, Schedule{}, true); err != nil || o.Status != Working {
			t.Fatalf("%+v %v", o, err)
		}
		s.price(sym, Bar{T: 60, O: c.open, H: 110, L: 90, C: 100}, 60)
		if p := a.Positions[sym]; p == nil || p.Qty != c.qty || p.Avg != c.avg || len(a.Orders) != 0 {
			t.Errorf("%+v %+v", p, a.Orders)
		}
	}
}
