package paper

import (
	"math"
	"math/rand/v2"
	"slices"
	"testing"
)

const sym = "US:TEST"

// always is a market that never closes.
var always = Schedule{Zone: "UTC", Regular: [][2]string{{"00:00", "24:00"}}, Weekend: true, Class: "crypto"}

type rig struct {
	t *testing.T
	s *step
	T int64
}

func newRig(t *testing.T, set func(*Settings)) *rig {
	st := DefaultSettings()
	if set != nil {
		set(&st)
	}
	a := newAccount("a1", "", KindPaper, "USD", 100_000, st, 1000)
	a.Facts[sym] = Facts{Class: "stock", Currency: "USD", Tick: 0.01, Point: 1, Rate: 1}
	a.Marks[sym] = Mark{100, 1000}
	return &rig{t: t, s: &step{a: a, now: 1000, source: SourceReplay}, T: 1020}
}

func (r *rig) place(q Request) *Order {
	r.t.Helper()
	if q.Symbol == "" {
		q.Symbol = sym
	}
	o, err := r.s.place(q, always, true)
	if err != nil {
		r.t.Fatal(err)
	}
	return o
}

// bar plays the next one-minute bar.
func (r *rig) bar(o, h, l, c float64) {
	r.s.now = r.T + 60
	r.s.price(sym, Bar{r.T, o, h, l, c}, 60)
	r.T += 60
}

func (r *rig) near(what string, got, want float64) {
	r.t.Helper()
	if math.Abs(got-want) > 1e-6 {
		r.t.Errorf("%s = %v, want %v", what, got, want)
	}
}

func (r *rig) qty() float64 {
	if p := r.s.a.Positions[sym]; p != nil {
		return p.Qty
	}
	return 0
}

func TestOrderTypes(t *testing.T) {
	type bar [4]float64
	for name, c := range map[string]struct {
		q      Request
		bars   []bar
		status string
		price  float64
	}{
		"market":                  {Request{Side: Buy, Type: Market}, nil, Filled, 100},
		"limit waits":             {Request{Side: Buy, Type: Limit, Limit: 98}, []bar{{100, 101, 98.5, 99}}, Working, 0},
		"limit at its price":      {Request{Side: Buy, Type: Limit, Limit: 98}, []bar{{100, 101, 97, 99}}, Filled, 98},
		"limit gets a better gap": {Request{Side: Buy, Type: Limit, Limit: 98}, []bar{{95, 96, 94, 95}}, Filled, 95},
		"limit already good":      {Request{Side: Buy, Type: Limit, Limit: 102}, nil, Filled, 100},
		"sell limit":              {Request{Side: Sell, Type: Limit, Limit: 103}, []bar{{100, 104, 99, 101}}, Filled, 103},
		"stop":                    {Request{Side: Buy, Type: Stop, Stop: 102}, []bar{{100, 103, 99, 101}}, Filled, 102},
		"stop slips over a gap":   {Request{Side: Buy, Type: Stop, Stop: 102}, []bar{{105, 106, 104, 105}}, Filled, 105},
		"sell stop":               {Request{Side: Sell, Type: Stop, Stop: 97}, []bar{{100, 101, 96, 98}}, Filled, 97},
		"stop on the wrong side":  {Request{Side: Buy, Type: Stop, Stop: 99}, nil, Rejected, 0},
		"stop-limit":              {Request{Side: Buy, Type: StopLimit, Stop: 102, Limit: 103}, []bar{{100, 104, 99, 101}}, Filled, 102},
		"stop-limit gapped over":  {Request{Side: Buy, Type: StopLimit, Stop: 102, Limit: 103}, []bar{{105, 106, 104, 105}}, Working, 0},
		"stop-limit after a gap":  {Request{Side: Buy, Type: StopLimit, Stop: 102, Limit: 103}, []bar{{105, 106, 104, 105}, {104, 105, 102, 103}}, Filled, 103},
		"stop-limit pulls back":   {Request{Side: Buy, Type: StopLimit, Stop: 102, Limit: 101}, []bar{{100, 103, 101.5, 102.5}, {102, 103, 100, 102}}, Filled, 101},
		"trailing sell":           {Request{Side: Sell, Type: Trailing, Trail: &Trail{2, "price"}}, []bar{{100, 105, 99, 105}, {105, 105, 102, 103}}, Filled, 103},
		"trailing by percent":     {Request{Side: Sell, Type: Trailing, Trail: &Trail{10, "percent"}}, []bar{{100, 110, 99, 110}, {110, 110, 98, 100}}, Filled, 99},
		"trailing by ticks, buy":  {Request{Side: Buy, Type: Trailing, Trail: &Trail{100, "ticks"}}, []bar{{100, 100.5, 95, 95.5}, {95, 97, 94, 95}}, Filled, 96},
		"trailing passed by close": {Request{Side: Sell, Type: Trailing, Trail: &Trail{2, "price"}},
			[]bar{{100, 110, 99, 101}}, Filled, 108},
	} {
		t.Run(name, func(t *testing.T) {
			r := newRig(t, nil)
			c.q.Qty = 10
			o := r.place(c.q)
			for _, b := range c.bars {
				r.bar(b[0], b[1], b[2], b[3])
			}
			if o.Status != c.status {
				t.Fatalf("status %s (%s), want %s", o.Status, o.Reason, c.status)
			}
			r.near("price", o.FillPrice, c.price)
		})
	}
}

func TestBracketIsOCO(t *testing.T) {
	r := newRig(t, nil)
	r.place(Request{Side: Buy, Type: Market, Qty: 10, Levels: []Level{{TP: 110, SL: 95, Percent: 100}}})
	if n := len(r.s.a.Orders); n != 2 {
		t.Fatalf("%d exit orders", n)
	}
	r.bar(100, 111, 99, 110)
	if r.qty() != 0 || len(r.s.a.Orders) != 0 {
		t.Fatalf("position %v, orders %d", r.qty(), len(r.s.a.Orders))
	}
	r.near("balance", r.s.a.Balance, 100_100)
	last := r.s.a.History[len(r.s.a.History)-1]
	if last.Status != Cancelled || last.Reason != ReasonOCO || last.Role != RoleSL {
		t.Errorf("the stop: %+v", last)
	}
	if tr := r.s.a.Trades[0]; tr.Why != RoleTP || tr.PnL != 100 || tr.Side != "long" {
		t.Errorf("trade %+v", tr)
	}
}

func TestStopBeforeTarget(t *testing.T) {
	r := newRig(t, nil)
	r.place(Request{Side: Buy, Type: Market, Qty: 10, Levels: []Level{{TP: 110, SL: 95, Percent: 100}}})
	r.bar(100, 112, 90, 111)
	r.near("exit", r.s.a.Trades[0].Exit, 95)
	// A stop gapped over fills at the open.
	r.place(Request{Side: Sell, Type: Market, Qty: 10, Levels: []Level{{TP: 100, SL: 115, Percent: 100}}})
	r.bar(120, 121, 95, 100)
	r.near("exit", r.s.a.Trades[1].Exit, 120)
}

func TestEntryInsideBar(t *testing.T) {
	// The limit was touched on the way down to 90: the stop went off as well.
	r := newRig(t, nil)
	r.place(Request{Side: Buy, Type: Limit, Limit: 98, Qty: 10, Levels: []Level{{TP: 101, SL: 95, Percent: 100}}})
	r.bar(100, 102, 90, 99)
	if len(r.s.a.Trades) != 1 || r.s.a.Trades[0].Exit != 95 {
		t.Fatalf("trades %+v", r.s.a.Trades)
	}
	// The high may have been before the entry: no profit in the same bar.
	r = newRig(t, nil)
	r.place(Request{Side: Buy, Type: Limit, Limit: 98, Qty: 10, Levels: []Level{{TP: 101, SL: 95, Percent: 100}}})
	r.bar(100, 102, 97, 99)
	if len(r.s.a.Trades) != 0 || r.qty() != 10 {
		t.Fatalf("trades %+v", r.s.a.Trades)
	}
	r.bar(99, 101.5, 98, 100)
	if len(r.s.a.Trades) != 1 || r.s.a.Trades[0].Exit != 101 {
		t.Fatalf("trades %+v", r.s.a.Trades)
	}
}

func TestLevels(t *testing.T) {
	r := newRig(t, nil)
	r.place(Request{Side: Buy, Type: Market, Qty: 10, Levels: []Level{
		{TP: 105, SL: 95, Percent: 50}, {TP: 110, SL: 95, Percent: 25}, {TP: 120, Trail: &Trail{5, "price"}, Percent: 25}}})
	sum := 0.0
	for _, o := range r.s.a.Orders {
		if o.Role == RoleTP {
			sum += o.Qty
		}
	}
	r.near("covered", sum, 10)
	r.bar(100, 106, 99, 106)
	r.near("left", r.qty(), 5)
	if n := len(r.s.a.Orders); n != 4 {
		t.Fatalf("%d orders", n)
	}
	r.bar(106, 107, 90, 91)
	r.near("left", r.qty(), 0)
	if n := len(r.s.a.Orders); n != 0 {
		t.Fatalf("%d orders left over", n)
	}
}

func TestNettingAndReversal(t *testing.T) {
	r := newRig(t, nil)
	r.place(Request{Side: Buy, Type: Market, Qty: 10, Levels: []Level{{SL: 90, Percent: 100}}})
	r.bar(110, 110, 110, 110)
	r.place(Request{Side: Buy, Type: Market, Qty: 10})
	r.near("average", r.s.a.Positions[sym].Avg, 105)
	if o := r.s.a.Orders[0]; o.Qty != 20 {
		t.Errorf("the stop covers %v of 20", o.Qty)
	}
	r.place(Request{Side: Sell, Type: Market, Qty: 5})
	r.near("realized", r.s.a.Realized, 25)
	r.near("left", r.qty(), 15)
	r.place(Request{Side: Sell, Type: Market, Qty: 30})
	r.near("turned", r.qty(), -15)
	r.near("average", r.s.a.Positions[sym].Avg, 110)
	r.near("realized", r.s.a.Realized, 100)
	if len(r.s.a.Orders) != 0 {
		t.Error("the long's stop is still there")
	}
}

func TestMarginAndLiquidation(t *testing.T) {
	r := newRig(t, nil) // 2x on stocks
	if o := r.place(Request{Side: Buy, Type: Market, Qty: 2001}); o.Status != Rejected || o.Reason != ReasonMargin {
		t.Fatalf("%+v", o)
	}
	if o := r.place(Request{Side: Buy, Type: Market, Qty: 2000}); o.Status != Filled {
		t.Fatalf("%+v", o)
	}
	// equity 100000 + 2000 (p - 100) = 0.5 * 2000 p / 2  =>  p = 66.67
	liq := r.s.a.liquidation(sym)
	r.near("liquidation", liq, 100_000/1500.0)
	r.bar(100, 101, liq+0.1, 90)
	if r.qty() != 2000 {
		t.Fatal("closed too early")
	}
	r.bar(90, 91, 50, 80)
	if r.qty() != 0 {
		t.Fatal("not closed by force")
	}
	tr := r.s.a.Trades[0]
	r.near("exit", tr.Exit, liq)
	if tr.Why != ReasonLiquidation || r.s.a.Balance < 0 {
		t.Errorf("%+v balance %v", tr, r.s.a.Balance)
	}
	// Closing never needs margin, an order that opens is checked as it fills.
	r = newRig(t, nil)
	r.place(Request{Side: Buy, Type: Market, Qty: 1500})
	late := r.place(Request{Side: Buy, Type: Limit, Limit: 99, Qty: 400})
	r.bar(100, 100, 85, 85)
	if late.Status != Filled {
		t.Errorf("late %s %s", late.Status, late.Reason)
	}
	if o := r.place(Request{Side: Sell, Type: Market, Qty: 1900}); o.Status != Filled {
		t.Errorf("close %s %s", o.Status, o.Reason)
	}
}

func TestStopNearerThanLiquidation(t *testing.T) {
	r := newRig(t, nil)
	r.place(Request{Side: Sell, Type: Market, Qty: 1900, Levels: []Level{{SL: 110, Percent: 100}}})
	r.bar(100, 200, 99, 180)
	r.near("exit", r.s.a.Trades[0].Exit, 110)
}

func TestCommissionSlippagePointRate(t *testing.T) {
	r := newRig(t, func(s *Settings) { s.Commission = Commission{"unit", 0.5}; s.Slippage = 2 })
	r.s.a.Facts[sym] = Facts{Class: "future", Currency: "EUR", Tick: 0.25, Point: 20, Rate: 1.1}
	o := r.place(Request{Side: Buy, Type: Market, Qty: 2})
	r.near("fill", o.FillPrice, 100.5)
	r.near("fee", o.Fee, 1)
	r.bar(110, 110, 110, 110)
	r.place(Request{Side: Sell, Type: Market, Qty: 2})
	// (109.5 - 100.5) * 2 * 20 * 1.1 = 396, less 2 of fees
	r.near("balance", r.s.a.Balance, 100_394)
	r.near("trade", r.s.a.Trades[0].PnL, 394)
	r.near("fees", r.s.a.Fees, 2)
}

func TestIdempotentAndLimits(t *testing.T) {
	r := newRig(t, nil)
	a := r.place(Request{ClientID: "x", Side: Buy, Type: Market, Qty: 1})
	b := r.place(Request{ClientID: "x", Side: Buy, Type: Market, Qty: 1})
	if a != b || r.qty() != 1 {
		t.Fatal("an order was doubled")
	}
	for range MaxOpenOrders {
		r.place(Request{Side: Buy, Type: Limit, Limit: 1, Qty: 1})
	}
	if _, err := r.s.place(Request{Symbol: sym, Side: Buy, Type: Limit, Limit: 1, Qty: 1}, always, true); err != ErrLimit {
		t.Fatalf("err %v", err)
	}
	for _, q := range []Request{
		{Side: "x", Type: Market, Qty: 1}, {Side: Buy, Type: Market}, {Side: Buy, Type: Market, Qty: math.NaN()},
		{Side: Buy, Type: Limit, Qty: 1}, {Side: Buy, Type: Stop, Qty: 1, Stop: math.Inf(1)}, {Side: Buy, Type: Trailing, Qty: 1},
		{Side: Buy, Type: Market, Qty: 1, TIF: "ioc"}, {Side: Buy, Type: Market, Qty: 1, Levels: []Level{{Percent: 100}}},
		{Side: Buy, Type: Market, Qty: 1, Levels: []Level{{TP: 1, Percent: 60}, {TP: 1, Percent: 60}}},
	} {
		if err := q.check(); err == nil {
			t.Errorf("%+v passed", q)
		}
	}
}

func TestModify(t *testing.T) {
	r := newRig(t, nil)
	r.place(Request{Side: Buy, Type: Market, Qty: 10, Levels: []Level{{TP: 110, SL: 95, Percent: 100}}})
	i := slices.IndexFunc(r.s.a.Orders, func(o *Order) bool { return o.Role == RoleSL })
	sl := r.s.a.Orders[i]
	p := func(v float64) *float64 { return &v }
	if _, err := r.s.modify(sl.ID, Change{Stop: p(101)}, always, true); err == nil {
		t.Error("a stop above the price was taken")
	}
	r.near("stop", sl.Stop, 95)
	if _, err := r.s.modify(sl.ID, Change{Stop: p(97)}, always, true); err != nil {
		t.Fatal(err)
	}
	if _, err := r.s.modify(sl.ID, Change{Trail: &Trail{4, "price"}}, always, true); err != nil {
		t.Fatal(err)
	}
	r.near("trailing", sl.Stop, 96)
	r.bar(100, 104, 100, 104)
	r.near("followed", sl.Stop, 100)
	r.bar(103, 104, 99, 103)
	r.near("exit", r.s.a.Trades[0].Exit, 100)
	if _, err := r.s.modify(sl.ID, Change{Stop: p(97)}, always, true); err != ErrConflict {
		t.Errorf("err %v", err)
	}
	if _, err := r.s.cancel("o999"); err != ErrNotFound {
		t.Errorf("err %v", err)
	}
	o := r.place(Request{Side: Buy, Type: Limit, Limit: 90, Qty: 1})
	if _, err := r.s.modify(o.ID, Change{Limit: p(200)}, always, true); err != nil || o.Status != Filled {
		t.Errorf("moved over the price: %v %s", err, o.Status)
	}
}

func TestQuotes(t *testing.T) {
	r := newRig(t, nil)
	r.s.source = SourceQuote
	q := func(p float64) {
		r.s.now++
		r.s.price(sym, Bar{r.s.now, p, p, p, p}, 0)
	}
	lim := r.place(Request{Side: Buy, Type: Limit, Limit: 99, Qty: 10, Levels: []Level{{TP: 102, SL: 97, Percent: 100}}})
	q(98.5)
	r.near("limit", lim.FillPrice, 99)
	q(96.5) // a jump over the stop
	r.near("stop", r.s.a.Trades[0].Exit, 96.5)
}

func TestExpiry(t *testing.T) {
	r := newRig(t, nil)
	o := r.place(Request{Side: Buy, Type: Limit, Limit: 90, Qty: 1, TIF: GTD, ExpiresAt: r.T + 60})
	r.bar(100, 100, 95, 100)
	if o.Status != Working {
		t.Fatal(o.Status)
	}
	r.bar(80, 80, 80, 80)
	if o.Status != Expired {
		t.Fatal(o.Status)
	}
}

// The books must balance whatever comes in: equity is the start plus what was
// won and lost less the fees, open positions at their mark, and the fills
// explain the position and the balance.
func TestBooksBalance(t *testing.T) {
	for seed := range uint64(300) {
		rnd := rand.New(rand.NewPCG(seed, 7))
		r := newRig(t, func(s *Settings) {
			s.Commission = []Commission{{"percent", 0.1}, {"order", 1}, {"unit", 0.02}}[seed%3]
			s.Slippage = float64(seed % 3)
		})
		facts := Facts{Class: "stock", Currency: "USD", Tick: 0.01, Point: 1 + float64(seed%4), Rate: 1 + 0.1*float64(seed%5)}
		r.s.a.Facts[sym] = facts
		price := 100.0
		for range 150 {
			a := r.s.a
			q := Request{Side: Buy, Qty: float64(1 + rnd.IntN(700)), Type: []string{Market, Limit, Stop, StopLimit, Trailing}[rnd.IntN(5)]}
			if rnd.IntN(2) == 0 {
				q.Side = Sell
			}
			up := sign(q.Side)
			switch q.Type {
			case Limit:
				q.Limit = price - up*rnd.Float64()*3
			case Stop:
				q.Stop = price + up*rnd.Float64()*3
			case StopLimit:
				q.Stop = price + up*rnd.Float64()*3
				q.Limit = q.Stop + (rnd.Float64()-0.5)*2
			case Trailing:
				q.Trail = &Trail{0.5 + rnd.Float64()*3, "price"}
			}
			if rnd.IntN(2) == 0 {
				q.Levels = []Level{{TP: price * (1 + up*0.08), SL: price * (1 - up*0.08), Percent: 60}, {SL: price * (1 - up*0.09), Percent: 40}}
			}
			if rnd.IntN(3) == 0 {
				r.place(q)
			}
			if rnd.IntN(12) == 0 && len(a.Orders) > 0 {
				_, _ = r.s.cancel(a.Orders[rnd.IntN(len(a.Orders))].ID)
			}
			if rnd.IntN(12) == 0 {
				_ = r.s.setExits(sym, []Level{{SL: price * 0.9, Percent: 100}}, always)
			}
			o := price * (1 + rnd.NormFloat64()*0.01)
			c := o * (1 + rnd.NormFloat64()*0.02)
			h, l := max(o, c)*(1+rnd.Float64()*0.01), min(o, c)*(1-rnd.Float64()*0.01)
			r.bar(o, h, l, c)
			price = c

			held, cash := 0.0, a.Start
			for _, f := range a.Fills {
				d := sign(f.Side) * f.Qty
				held += d
				cash -= d*f.Price*facts.Point*facts.Rate + f.Fee
			}
			r.near("position from fills", r.qty(), held)
			e, _ := a.totals()
			want := cash + held*price*facts.Point*facts.Rate
			if math.Abs(e-want) > 1e-5*max(1, math.Abs(want)) {
				t.Fatalf("seed %d: equity %v, fills say %v", seed, e, want)
			}
			if d := a.Start + a.Realized - a.Fees - a.Balance; math.Abs(d) > 1e-5 {
				t.Fatalf("seed %d: balance is off by %v", seed, d)
			}
			row := a.Ledger[len(a.Ledger)-1]
			r.near("ledger", row.After, a.Balance)
			for _, o := range a.Orders {
				if o.Role == "" {
					continue
				}
				if sign(o.Side)*r.qty() >= 0 {
					t.Fatalf("seed %d: an exit without a position", seed)
				}
				if o.Qty > math.Abs(r.qty())+1e-9 {
					t.Fatalf("seed %d: an exit for %v of %v", seed, o.Qty, r.qty())
				}
			}
			if t.Failed() {
				t.Fatalf("seed %d", seed)
			}
		}
	}
}

func TestStats(t *testing.T) {
	s := statsOf([]Trade{{PnL: 10}, {PnL: 30}, {PnL: -20}, {PnL: 0}}, "")
	if s.Trades != 4 || s.WinRate != 50 || s.ProfitFactor != 2 || s.Average != 5 || s.WinStreak != 2 || s.LargestLoss != 20 {
		t.Errorf("%+v", s)
	}
}
