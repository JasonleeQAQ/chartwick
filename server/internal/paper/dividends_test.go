package paper

import (
	"cmp"
	"context"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"
)

// teller is a market with shares that pay dividends.
type teller struct {
	*fakeMarket
	mu     sync.Mutex
	list   []Dividend
	silent bool
	splits []Split
}

func (d *teller) tell(list ...Dividend) { d.mu.Lock(); d.list = list; d.mu.Unlock() }

func (d *teller) open(t *testing.T, dir string) (*Manager, string) {
	t.Helper()
	c := d.config(dir)
	c.Splits = func(context.Context, string, time.Time) []Split { d.mu.Lock(); defer d.mu.Unlock(); return d.splits }
	c.Dividends = func(context.Context, string) ([]Dividend, bool) {
		d.mu.Lock()
		defer d.mu.Unlock()
		return slices.Clone(d.list), !d.silent
	}
	m, err := Open(c)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(m.Close)
	return m, m.accounts[0].ID
}

func (d *teller) trade(t *testing.T, m *Manager, id, at string, side string, qty, price float64) {
	t.Helper()
	d.set(at)
	m.OnQuote(sym, price+0.01)
	m.OnQuote(sym, price)
	if _, o, err := m.Place(ctx, id, Request{Symbol: sym, Side: side, Type: Market, Qty: qty}, nil); err != nil || o.Status != Filled {
		t.Fatalf("%+v %v", o, err)
	}
}

func (d *teller) poll(m *Manager, at string) { d.set(at); m.Poll(ctx) }

func payoutsOf(m *Manager, id string) []Payout {
	m.mu.Lock()
	defer m.mu.Unlock()
	return slices.Clone(m.find(id).Payouts)
}

func newTeller(t *testing.T, dir string) (*teller, *Manager, string) {
	t.Helper()
	d := &teller{fakeMarket: &fakeMarket{bars: map[string][]Bar{}}}
	d.set("2026-12-14T15:00:00Z")
	m, id := d.open(t, dir)
	return d, m, id
}

// The figures of check/cases.json were worked out by check/dividends.py from
// the definition, forwards and in fractions.
func TestDividendReference(t *testing.T) {
	data, err := os.ReadFile("check/cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name, Currency string
		Tax            float64
		Steps          []struct {
			At         int64
			Price, Qty float64
		}
		Dividends []Dividend
		Split     *struct {
			At  int64
			New float64
		}
		Want struct {
			Payouts []struct {
				Ex, Due          int64
				Qty, Tax, Amount float64
			}
			Paid, Equity, Held float64
		}
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		t.Run(c.Name, func(t *testing.T) {
			d := &teller{fakeMarket: &fakeMarket{bars: map[string][]Bar{}}, list: c.Dividends}
			if c.Split != nil {
				d.splits = []Split{{At: c.Split.At, New: c.Split.New, Old: 1}}
			}
			clock := func(at int64) { d.set(time.Unix(at, 0).UTC().Format(time.RFC3339)) }
			clock(c.Steps[0].At - 3600)
			m, id := d.open(t, t.TempDir())
			set := DefaultSettings()
			set.DividendTax = c.Tax
			if _, err := m.Reset(id, AccountInput{Currency: &c.Currency, Settings: &set}); err != nil {
				t.Fatal(err)
			}
			last := 0.0
			for _, x := range c.Steps {
				clock(x.At - 60)
				m.OnQuote(sym, x.Price+0.01)
				clock(x.At)
				m.OnQuote(sym, x.Price)
				if last = x.Price; x.Qty != 0 {
					side := Buy
					if x.Qty < 0 {
						side = Sell
					}
					if _, o, err := m.Place(ctx, id, Request{Symbol: sym, Side: side, Type: Market, Qty: math.Abs(x.Qty)}, nil); err != nil || o.Status != Filled || o.FillPrice != last {
						t.Fatalf("%+v %v", o, err)
					}
				}
				m.Poll(ctx)
			}
			got := payoutsOf(m, id)
			slices.SortFunc(got, func(a, b Payout) int { return cmp.Or(cmp.Compare(a.Pay, b.Pay), cmp.Compare(a.Ex, b.Ex)) })
			if len(got) != len(c.Want.Payouts) || len(got) < 5 {
				t.Fatalf("%d payouts, want %d: %+v", len(got), len(c.Want.Payouts), got)
			}
			near := func(what string, a, b float64) {
				if math.Abs(a-b) > 1e-7 {
					t.Errorf("%s: %v, want %v", what, a, b)
				}
			}
			for i, w := range c.Want.Payouts {
				if got[i].Ex != w.Ex || got[i].Pay != w.Due {
					t.Errorf("payout %d: %+v, want %+v", i, got[i], w)
				}
				near("shares", got[i].Qty, w.Qty)
				near("tax", got[i].Tax, w.Tax)
				near("amount", got[i].Amount, w.Amount)
			}
			v := get(t, m, id)
			near("all dividends", v.Earned, c.Want.Paid)
			// The average price is kept to nine digits, times some hundred shares.
			near("equity", math.Round(v.Figures.Equity*1e5)/1e5, math.Round(c.Want.Equity*1e5)/1e5)
			held := 0.0
			if p := v.Positions[sym]; p != nil {
				held = p.Qty
			}
			near("held", held, c.Want.Held)
		})
	}
}

// Ex on Thursday the 17th, paid on Monday the 21st.
func usual(t *testing.T) Dividend {
	return Dividend{At: midnight(t, "2026-12-17"), Pay: midnight(t, "2026-12-21"), Each: 0.25, Currency: "USD"}
}

func TestDividendIsPaidOnce(t *testing.T) {
	dir := t.TempDir()
	d, m, id := newTeller(t, dir)
	d.tell(usual(t))
	d.trade(t, m, id, "2026-12-16T15:00:00Z", Buy, 10, 100)
	d.poll(m, "2026-12-17T05:01:00Z")
	v := get(t, m, id)
	if len(v.Due) != 1 || v.Due[0].Amount != 2.5 || v.Balance != 100_000 || len(v.Payouts) != 0 {
		t.Fatalf("earned and not paid yet: %+v", v.Due)
	}
	// Bought on the ex-date, and sold before it is paid: neither changes it.
	d.trade(t, m, id, "2026-12-17T15:00:00Z", Buy, 5, 100)
	d.trade(t, m, id, "2026-12-18T15:00:00Z", Sell, 15, 100)
	d.poll(m, "2026-12-21T04:59:00Z")
	if len(payoutsOf(m, id)) != 0 {
		t.Fatal("paid too early")
	}
	paid := func(m *Manager, what string) {
		t.Helper()
		v := get(t, m, id)
		if n := len(payoutsOf(m, id)); n != 1 || v.Balance != 100_002.5 || v.Earned != 2.5 || len(v.Due) != 0 {
			t.Fatalf("%s: %d payouts, balance %v, due %+v", what, n, v.Balance, v.Due)
		}
	}
	d.poll(m, "2026-12-21T05:01:00Z")
	d.poll(m, "2026-12-21T05:02:00Z")
	paid(m, "on the day")
	a := m.find(id)
	if e := a.Equity[len(a.Equity)-1]; e.Equity != 100_002.5 || e.T != m.now()-60 {
		t.Errorf("not on the curve: %+v", e)
	}
	if e := a.Journal[len(a.Journal)-1]; e.Kind != "dividend" || e.Args["amount"] != 2.5 {
		t.Errorf("not in the journal: %+v", e)
	}
	if r := a.Ledger[len(a.Ledger)-1]; r.Kind != "dividend" || r.Amount != 2.5 || r.After != 100_002.5 {
		t.Errorf("not in the balance: %+v", r)
	}

	// The days are corrected afterwards, also far, and it starts again.
	day := usual(t)
	for _, c := range []struct {
		what    string
		ex, pay string
	}{{"ex-date a day later", "2026-12-18", "2026-12-21"}, {"paid later", "2026-12-17", "2027-01-05"}, {"both", "2026-12-15", "2026-12-30"}, {"put off", "2026-12-28", "2027-01-08"}} {
		day.At, day.Pay = midnight(t, c.ex), midnight(t, c.pay)
		d.tell(day)
		m.Close()
		d.set("2027-01-10T15:00:00Z")
		m, _ = d.open(t, dir)
		m.Poll(ctx)
		paid(m, c.what)
		if c.ex != "2026-12-28" { // the old day is remembered beside the new one
			d.tell(usual(t), day)
			m.Poll(ctx)
			paid(m, c.what+", both days told")
		}
	}
	// The next one is another.
	next := Dividend{At: midnight(t, "2027-01-14"), Pay: midnight(t, "2027-01-20"), Each: 0.25, Currency: "USD"}
	d.trade(t, m, id, "2027-01-13T15:00:00Z", Buy, 10, 100)
	d.tell(usual(t), next)
	d.poll(m, "2027-01-20T15:00:00Z")
	if n := len(payoutsOf(m, id)); n != 2 {
		t.Fatalf("%d payouts", n)
	}
}

// forget leaves the file as a version writes it that knows no dividends.
func forget(t *testing.T, dir string) {
	t.Helper()
	path := filepath.Join(dir, fileName)
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Version  int              `json:"version"`
		Accounts []map[string]any `json:"accounts"`
	}
	if err := json.Unmarshal(data, &f); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"payouts", "earned", "paysFrom", "due"} {
		delete(f.Accounts[0], k)
	}
	data, _ = json.Marshal(f)
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

// A version that knows no dividends had the file in between: it keeps balance,
// ledger and journal, and drops the rest. Nothing is paid again.
func TestDividendAfterAnOlderVersion(t *testing.T) {
	dir := t.TempDir()
	d, m, id := newTeller(t, dir)
	d.tell(usual(t))
	d.trade(t, m, id, "2026-12-16T15:00:00Z", Buy, 10, 100)
	d.poll(m, "2026-12-21T15:00:00Z")
	m.Close()
	forget(t, dir)
	// The same day still, and one that is paid later under a corrected day.
	next := usual(t)
	next.At, next.Pay = midnight(t, "2026-12-18"), midnight(t, "2026-12-23")
	d.tell(next)
	m, _ = d.open(t, dir)
	d.poll(m, "2026-12-23T15:00:00Z")
	if v := get(t, m, id); v.Balance != 100_002.5 || v.Earned != 2.5 || len(v.Due) != 0 {
		t.Fatalf("balance %v, earned %v, due %+v", v.Balance, v.Earned, v.Due)
	}
}

// An account from before there were dividends gets those that are paid from
// now on, also for an ex-date before, and none of the past.
func TestDividendsOfAnOldAccount(t *testing.T) {
	dir := t.TempDir()
	d, m, id := newTeller(t, dir)
	d.trade(t, m, id, "2026-12-14T15:00:00Z", Sell, 10, 100)
	m.Close()
	forget(t, dir)
	past := Dividend{At: midnight(t, "2026-12-15"), Pay: midnight(t, "2026-12-16"), Each: 9, Currency: "USD"}
	later := Dividend{At: midnight(t, "2026-12-15") + 5*day, Pay: midnight(t, "2026-12-29"), Each: 0.3, Currency: "USD"}
	d.tell(past, later)
	d.set("2026-12-21T15:00:00Z")
	m, _ = d.open(t, dir)
	m.Poll(ctx)
	m.Close() // off on the day of payment
	d.set("2027-01-02T15:00:00Z")
	m, _ = d.open(t, dir)
	m.Poll(ctx)
	if v, p := get(t, m, id), payoutsOf(m, id); len(p) != 1 || p[0].Amount != -3 || v.Balance != 99_997 {
		t.Fatalf("a short position pays: %+v, balance %v", p, v.Balance)
	}
}

// Without a day of payment it is booked 30 days after the ex-date, unless the
// source has told of one by then; and one that is called off is not paid.
func TestDividendWithoutADayOfPayment(t *testing.T) {
	d, m, id := newTeller(t, t.TempDir())
	x := usual(t)
	x.Pay = 0
	d.tell(x)
	d.trade(t, m, id, "2026-12-16T15:00:00Z", Buy, 10, 100)
	d.poll(m, "2027-01-15T15:00:00Z")
	if v := get(t, m, id); len(v.Due) != 1 || !v.Due[0].Untold || v.Balance != 100_000 {
		t.Fatalf("%+v", v.Due)
	}
	x.Pay = midnight(t, "2027-01-29")
	d.tell(x)
	d.poll(m, "2027-01-20T15:00:00Z")
	if v := get(t, m, id); len(v.Due) != 1 || v.Due[0].Untold || v.Balance != 100_000 {
		t.Fatalf("%+v", v.Due)
	}
	d.mu.Lock()
	d.list, d.silent = nil, true // a source that fails calls nothing off
	d.mu.Unlock()
	m.Poll(ctx)
	if v := get(t, m, id); len(v.Due) != 1 {
		t.Fatal("forgotten")
	}
	d.mu.Lock()
	d.silent = false
	d.mu.Unlock()
	m.Poll(ctx)
	if v := get(t, m, id); len(v.Due) != 0 {
		t.Fatalf("%+v", v.Due)
	}
	x.Pay = 0
	d.tell(x)
	d.poll(m, "2027-01-29T15:00:00Z")
	if v := get(t, m, id); v.Balance != 100_002.5 {
		t.Fatalf("balance %v", v.Balance)
	}
}

// Two dividends close to each other are two when the source tells both, on
// whatever days they are paid, and each is paid once.
func TestTwoDividendsCloseToEachOther(t *testing.T) {
	of := func(ex, pay string, each float64) Dividend {
		return Dividend{At: midnight(t, ex), Pay: midnight(t, pay), Each: each, Currency: "USD"}
	}
	regular := of("2026-12-16", "2026-12-31", 0.5)
	for _, x := range []struct {
		name   string
		before []Dividend // told until the first is paid
		after  []Dividend
		want   float64
	}{
		{"paid on one day", []Dividend{regular, of("2026-12-23", "2026-12-31", 2)}, nil, 25},
		{"two days apart", []Dividend{regular, of("2026-12-18", "2026-12-31", 2)}, nil, 25},
		{"two days apart, the second paid later", []Dividend{regular, of("2026-12-18", "2027-01-05", 2)}, nil, 25},
		{"the special one first", []Dividend{of("2026-12-16", "2027-01-05", 2), of("2026-12-18", "2026-12-31", 0.5)}, nil, 25},
		{"told of only when the first was paid", []Dividend{regular}, []Dividend{regular, of("2026-12-23", "2026-12-31", 2)}, 25},
		{"the first is corrected when it was paid", []Dividend{regular, of("2026-12-18", "2027-01-05", 2)}, []Dividend{of("2026-12-17", "2026-12-31", 0.51), of("2026-12-18", "2027-01-05", 2)}, 25},
		// One, told for two days: the old one is remembered beside the new one.
		{"corrected before it is paid", []Dividend{regular, of("2026-12-17", "2026-12-31", 0.5)}, nil, 5},
		{"corrected, with the amount", []Dividend{of("2026-12-16", "2026-12-31", 0.5), of("2026-12-17", "2027-01-04", 0.51)}, nil, 5},
		{"corrected afterwards", []Dividend{regular}, []Dividend{regular, of("2026-12-18", "2027-01-05", 0.51)}, 5},
		{"another amount and day afterwards", []Dividend{regular}, []Dividend{of("2026-12-18", "2027-01-05", 0.8)}, 5},
		{"another amount and day afterwards, the old one still told", []Dividend{regular}, []Dividend{regular, of("2026-12-18", "2027-01-05", 0.8)}, 5},
		{"a sum that was booked is told as two days since", []Dividend{of("2026-12-16", "2026-12-31", 0.8)}, []Dividend{of("2026-12-16", "2026-12-31", 0.15), of("2026-12-18", "2026-12-31", 0.65)}, 8},
		{"two that were told together, and both corrected", []Dividend{regular, of("2026-12-18", "2027-01-05", 2)}, []Dividend{regular, of("2026-12-18", "2027-01-05", 2.5)}, 30},
		{"two that were told together, and the second put off by a day", []Dividend{regular, of("2026-12-18", "2027-01-05", 2)}, []Dividend{regular, of("2026-12-19", "2027-01-05", 2)}, 25},
		{"the second put off, and told as two", []Dividend{regular, of("2026-12-18", "2027-01-05", 2)}, []Dividend{regular, of("2026-12-19", "2027-01-05", 2), of("2026-12-20", "2027-01-05", 1)}, 25},
		{"one six days later, put nearer by two", []Dividend{regular, of("2026-12-22", "2027-01-05", 2)}, []Dividend{regular, of("2026-12-20", "2027-01-05", 2)}, 25},
		{"two that were told together, both put off", []Dividend{regular, of("2026-12-18", "2027-01-05", 2)}, []Dividend{of("2026-12-17", "2026-12-31", 0.5), of("2026-12-19", "2027-01-05", 2)}, 25},
		{"two that were told together, then one of another amount", []Dividend{regular, of("2026-12-18", "2027-01-05", 2)}, []Dividend{of("2026-12-17", "2026-12-31", 0.6)}, 5},
	} {
		t.Run(x.name, func(t *testing.T) {
			dir := t.TempDir()
			d, m, id := newTeller(t, dir)
			d.tell(x.before...)
			d.trade(t, m, id, "2026-12-15T15:00:00Z", Buy, 10, 100)
			d.poll(m, "2026-12-24T15:00:00Z")
			d.poll(m, "2026-12-31T15:00:00Z")
			if x.after != nil {
				d.tell(x.after...)
			}
			d.poll(m, "2026-12-31T15:01:00Z")
			d.poll(m, "2027-01-06T15:00:00Z")
			check := func(what string) {
				t.Helper()
				if v := get(t, m, id); v.Earned != x.want || v.Balance != 100_000+x.want || len(v.Due) != 0 {
					t.Fatalf("%s: earned %v, want %v; due %+v, paid %+v", what, v.Earned, x.want, v.Due, payoutsOf(m, id))
				}
			}
			check("paid")
			// Also when a version that knows no dividends had the file meanwhile.
			m.Close()
			forget(t, dir)
			m, _ = d.open(t, dir)
			m.find(id).PaysFrom = 0
			m.Poll(ctx)
			check("after an older version")
		})
	}
}

// The journal, which has the splits, keeps a thousand entries. What was held
// on the ex-date stays known when it has forgotten the split since.
func TestDividendWhenTheJournalForgotTheSplit(t *testing.T) {
	d, m, id := newTeller(t, t.TempDir())
	x := usual(t)
	x.Pay = midnight(t, "2027-01-08")
	d.tell(x)
	d.trade(t, m, id, "2026-12-16T15:00:00Z", Buy, 10, 100)
	d.poll(m, "2026-12-17T15:00:00Z")
	d.mu.Lock()
	d.splits = []Split{{At: midnight(t, "2026-12-21"), New: 4, Old: 1}}
	d.mu.Unlock()
	d.set("2026-12-21T15:00:00Z")
	m.OnQuote(sym, 25)
	d.poll(m, "2026-12-21T15:01:00Z")
	v := get(t, m, id)
	if v.Positions[sym].Qty != 40 || len(v.Due) != 1 || v.Due[0].Qty != 10 {
		t.Fatalf("%+v %+v", v.Positions[sym], v.Due)
	}
	fill := func(at string) {
		d.set(at)
		m.mu.Lock()
		s := &step{a: m.find(id), now: m.now(), source: SourceQuote}
		for range maxJournal {
			s.journal("settings", nil)
		}
		m.done(s)
		m.mu.Unlock()
	}
	fill("2026-12-22T15:00:00Z")
	// Another is told of after that; nothing was split since its ex-date.
	next := Dividend{At: midnight(t, "2026-12-22"), Pay: midnight(t, "2027-01-08"), Each: 0.1, Currency: "USD"}
	d.tell(x, next)
	d.poll(m, "2026-12-22T15:01:00Z")
	// The first one's ex-date is corrected: it is the same still.
	x.At = midnight(t, "2026-12-18")
	d.tell(x, next)
	d.poll(m, "2027-01-08T15:00:00Z")
	if v := get(t, m, id); v.Earned != 2.5+4 || len(v.Due) != 0 {
		t.Fatalf("earned %v: %+v", v.Earned, payoutsOf(m, id))
	}
}

// While the minutes of a symbol cannot be had it is not known what was held.
func TestDividendWaitsForThePrices(t *testing.T) {
	d, m, id := newTeller(t, t.TempDir())
	d.tell(usual(t))
	d.trade(t, m, id, "2026-12-16T15:00:00Z", Buy, 10, 100)
	if _, err := m.Protect(ctx, id, sym, []Level{{SL: 90, Percent: 100}}, nil); err != nil {
		t.Fatal(err)
	}
	good := m.cfg.Bars
	m.cfg.Bars = func(context.Context, string, string, bool, int64, int) ([]Bar, error) {
		return nil, context.DeadlineExceeded
	}
	d.poll(m, "2026-12-21T15:00:00Z")
	if v := get(t, m, id); len(v.Due)+len(payoutsOf(m, id)) != 0 {
		t.Fatal("paid for shares that may have been sold")
	}
	// They had been: the stop went off on the day before.
	at, _ := time.Parse(time.RFC3339, "2026-12-16T20:00:00Z")
	d.add(Bar{T: at.Unix(), O: 91, H: 91, L: 89, C: 89})
	m.cfg.Bars = good
	m.Poll(ctx)
	if v := get(t, m, id); len(v.Positions) != 0 || len(v.Due)+len(payoutsOf(m, id)) != 0 {
		t.Fatalf("%+v %+v", v.Positions, v.Due)
	}
}

func TestCents(t *testing.T) {
	for v, want := range map[float64]float64{1.005: 1.01, -1.005: -1.01, 4.85: 4.85, 0.00437: 0.0044, 2.675: 2.68, 0: 0} {
		if got := cents(v); got != want {
			t.Errorf("%v is %v, want %v", v, got, want)
		}
	}
}
