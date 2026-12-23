package paper

import (
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"chartwick/internal/provider"
)

func replayAccount(t *testing.T, m *Manager) string {
	t.Helper()
	raw, err := m.Create(AccountInput{Kind: KindReplay})
	if err != nil {
		t.Fatal(err)
	}
	var v full
	_ = json.Unmarshal(raw, &v)
	return v.ID
}

// One infinite number in one account, and none can be written any more.
func TestHugePricesAreNone(t *testing.T) {
	f := &fakeMarket{bars: map[string][]Bar{}}
	f.set("2026-12-16T15:00:00Z")
	m, id := open(t, f, t.TempDir())
	defer m.Close()
	rep := replayAccount(t, m)
	if _, o, err := m.Place(ctx, rep, Request{Symbol: sym, Side: Buy, Type: Market, Qty: 1000}, &Feed{Symbol: sym, Size: 60, Bars: []Bar{{1000, 1, 1, 1, 1}}}); err != nil || o.Status != Filled {
		t.Fatalf("%+v %v", o, err)
	}
	for _, b := range []Bar{{2000, 1e307, 1e307, 1e307, 1e307}, {2000, 5e-324, 1, 5e-324, 1}, {1 << 62, 1, 1, 1, 1}} {
		if _, _, err := m.Replay(ctx, rep, Feed{Symbol: sym, Size: 60, Bars: []Bar{b}}); !errors.Is(err, ErrInvalid) {
			t.Errorf("%v: %v", b, err)
		}
	}
	m.OnQuote(sym, 1e307)
	if _, err := m.Update(id, AccountInput{}); err != nil {
		t.Error(err)
	}
	tick := 1e308
	if f := factsOf(provider.Info{Tick: &tick}); f.Tick != 0.01 {
		t.Errorf("tick %v", f.Tick)
	}
}

func TestDamagedAccount(t *testing.T) {
	f := &fakeMarket{bars: map[string][]Bar{}}
	f.set("2026-12-16T15:00:00Z")
	dir := t.TempDir()
	path := filepath.Join(dir, "paper.json")
	if err := os.WriteFile(path, []byte(`{"version":1,"accounts":[{"id":"a1","kind":"paper","positions":{"US:TEST":null},"orders":[null],"history":[null]}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	m, id := open(t, f, dir)
	m.OnQuote(sym, 5)
	m.Poll(ctx)
	if _, err := m.History(id); err != nil {
		t.Error(err)
	}
	m.Close()
	half := []byte(`{"version":1,"acc`)
	if err := os.WriteFile(path, half, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(f.config(dir)); err == nil {
		t.Error("half a file was read")
	}
	if got, _ := os.ReadFile(path); string(got) != string(half) {
		t.Error("it was written over")
	}
}

// A stop that trails moves with every price; the file is not written as often.
func TestTrailingWritesSeldom(t *testing.T) {
	f := &fakeMarket{bars: map[string][]Bar{}}
	f.set("2026-12-16T15:00:00Z")
	m, id := open(t, f, t.TempDir())
	defer m.Close()
	var told atomic.Int32
	m.Connect(func([]string) {}, func(Message) { told.Add(1) })
	m.OnQuote(sym, 99)
	m.OnQuote(sym, 100)
	if _, _, err := m.Place(ctx, id, Request{Symbol: sym, Side: Sell, Type: Trailing, Qty: 1, Trail: &Trail{1, "percent"}}, nil); err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond) // for its own message
	told.Store(0)
	start := time.Now()
	for i := range 150 {
		m.OnQuote(sym, 100+float64(i+1)/100)
		time.Sleep(10 * time.Millisecond)
	}
	time.Sleep(lazily + 200*time.Millisecond)
	if n, most := int(told.Load()), int(time.Since(start)/lazily)+1; n < 1 || n > most {
		t.Errorf("written %d times, want 1 to %d", n, most)
	}
	if o := get(t, m, id).Orders[0]; o.Extreme != 101.5 {
		t.Errorf("trails %v", o.Extreme)
	}
}

func TestSymbolsAreLimited(t *testing.T) {
	f := &fakeMarket{bars: map[string][]Bar{}}
	f.set("2026-12-16T15:00:00Z")
	m, id := open(t, f, t.TempDir())
	defer m.Close()
	var pins atomic.Int32
	m.Connect(func(p []string) { pins.Store(int32(len(p))) }, nil)
	m.mu.Lock()
	for i := range MaxSymbols {
		s := fmt.Sprintf("US:S%d", i)
		m.find(id).Orders = append(m.find(id).Orders, &Order{ID: s, Symbol: s, Side: Buy, Type: Limit, Limit: 1, Qty: 1, Status: Working})
	}
	m.mu.Unlock()
	m.OnQuote(sym, 100)
	if _, _, err := m.Place(ctx, id, Request{Symbol: sym, Side: Buy, Type: Limit, Limit: 1, Qty: 1}, nil); !errors.Is(err, ErrLimit) {
		t.Errorf("one symbol too many: %v", err)
	}
	if _, _, err := m.Place(ctx, id, Request{Symbol: "US:S1", Side: Buy, Type: Limit, Limit: 1, Qty: 1}, nil); err != nil {
		t.Errorf("a second order of a symbol: %v", err)
	}
	if n := pins.Load(); n != MaxSymbols {
		t.Errorf("%d feeds", n)
	}
	// Looking at symbols leaves no trace for good.
	for i := range maxKnown + 50 {
		if _, err := m.About(ctx, id, fmt.Sprintf("US:L%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	if n := len(get(t, m, id).Facts); n > maxKnown+1 {
		t.Errorf("%d symbols are kept", n)
	}
}

// What entries will bring counts too: a feed of bars goes through all of it
// while the prices of everything else wait.
func TestExitsCountAsOrders(t *testing.T) {
	r := newRig(t, nil)
	var lv []Level
	for i := range MaxLevels {
		lv = append(lv, Level{TP: 200 + float64(i), SL: 50 - float64(i), Percent: 25})
	}
	n := 0
	for ; ; n++ {
		if _, err := r.s.place(Request{Symbol: sym, Side: Buy, Type: Limit, Limit: 90, Qty: 4, Levels: lv}, always, true); err != nil {
			break
		}
	}
	if n != MaxOpenOrders/9 {
		t.Errorf("%d entries", n)
	}
	r.bar(100, 101, 80, 100)
	if k := len(r.s.a.Orders); k > MaxOpenOrders || k < 8*n {
		t.Errorf("%d orders after they filled", k)
	}
	for r.s.a.room() > 0 {
		r.place(Request{Side: Buy, Type: Limit, Limit: 1, Qty: 1})
	}
	more := []Level{{TP: 500, Percent: 100}}
	if _, err := r.s.modify(r.s.a.Orders[len(r.s.a.Orders)-1].ID, Change{Levels: &more}, always, true); err != ErrLimit {
		t.Errorf("levels on a full account: %v", err)
	}
	if o := r.place(Request{Side: Sell, Type: Market, Qty: r.qty()}); o.Status != Filled || r.qty() != 0 {
		t.Errorf("a full account cannot be closed: %+v", o)
	}
}

// Quotes that only repeat the last close, as on a holiday or after a restart,
// fill nothing; and there is no price of now without a bar of now.
func TestNoTradingNoFill(t *testing.T) {
	f := &fakeMarket{bars: map[string][]Bar{}}
	f.set("2026-12-24T20:59:00Z")
	f.add(Bar{f.now.Unix() - 60, 100, 100, 100, 100})
	f.set("2026-12-25T15:00:00Z") // Christmas, a Friday
	dir := t.TempDir()
	m, id := open(t, f, dir)
	place := func(q Request) *Order {
		t.Helper()
		q.Symbol, q.Qty = sym, 1
		_, o, err := m.Place(ctx, id, q, nil)
		if err != nil {
			t.Fatal(err)
		}
		return o
	}
	if o := place(Request{Side: Buy, Type: Market}); o.Status != Working {
		t.Errorf("%s by the close of the day before", o.Status)
	}
	for range 3 {
		m.OnQuote(sym, 100)
	}
	m.Poll(ctx)
	if a, _ := m.About(ctx, id, sym); a.Open || a.Price != 100 {
		t.Errorf("%+v", a)
	}
	m.Close()
	m, id = open(t, f, dir)
	defer m.Close()
	m.Poll(ctx) // learns the hours
	m.OnQuote(sym, 100)
	if v := get(t, m, id); len(v.Positions) != 0 || len(v.Orders) != 1 {
		t.Fatalf("filled on a holiday: %+v", v.Positions)
	}
	// Monday
	f.set("2026-12-28T14:30:10Z")
	m.OnQuote(sym, 100)
	if len(get(t, m, id).Positions) != 0 {
		t.Fatal("nothing has traded yet")
	}
	m.OnQuote(sym, 103)
	if p := get(t, m, id).Positions[sym]; p == nil || p.Avg != 103 {
		t.Fatalf("%+v", p)
	}
}

// Whatever is asked, the account can be written, and nothing breaks.
func TestAnyRequests(t *testing.T) {
	seed := uint64(time.Now().UnixNano())
	r := rand.New(rand.NewPCG(seed, 1))
	odd := []float64{0, -1, 1, 1e-9, 1e-10, 5e-324, 1e12, 1e11, 0.5, 1e6, 1e-7, 1e300}
	pick := func(list ...float64) float64 { return list[r.IntN(len(list))] }
	last := 100.0
	v := func() float64 {
		if r.IntN(12) == 0 {
			return pick(odd...)
		}
		return last * (0.97 + 0.06*r.Float64())
	}
	trail := func() *Trail {
		if r.IntN(4) > 0 {
			return nil
		}
		return &Trail{pick(1, 5, 1e12, 1e-9, 50), []string{"price", "ticks", "percent"}[r.IntN(3)]}
	}
	levels := func() (l []Level) {
		for range r.IntN(3) {
			l = append(l, Level{TP: pick(0, v()), SL: pick(0, v()), Trail: trail(), Percent: pick(25, 50, 33.3, 1e-9)})
		}
		return l
	}
	trades := 0
	for range 150 {
		st := DefaultSettings()
		st.Slippage = pick(0, 1, 1000)
		st.Commission = Commission{[]string{"order", "unit", "percent"}[r.IntN(3)], pick(0, 0.1, 10)}
		st.Leverage["stock"] = pick(1, 2, 500)
		a := newAccount("a", "", KindReplay, "USD", pick(1, 1e5, 1e12), st, 1)
		a.Facts[sym] = Facts{Class: "stock", Currency: "USD", Tick: 0.01, Point: pick(1, 20000), Rate: pick(1, 1e-4, 150)}
		last = 100
		a.Marks[sym] = Mark{last, 1}
		now := int64(1000)
		for range 200 {
			s := &step{a: a, now: now, source: []string{SourceQuote, SourceMinute, SourceReplay}[r.IntN(3)]}
			switch r.IntN(6) {
			case 0, 1:
				_, _ = s.place(Request{Symbol: sym, Side: []string{Buy, Sell}[r.IntN(2)], Type: []string{Market, Limit, Stop, StopLimit, Trailing}[r.IntN(5)],
					Qty: pick(1, 10, 0.5, v()), Limit: v(), Stop: v(), Trail: &Trail{pick(1, 5), "price"}, Levels: levels()}, always, r.IntN(4) > 0)
			case 2:
				if len(a.Orders) > 0 {
					q, p, l := pick(1, 3, v()), v(), levels()
					c := []Change{{Qty: &q}, {Stop: &p}, {Limit: &p}, {Trail: trail()}, {Levels: &l}}[r.IntN(5)]
					_, _ = s.modify(a.Orders[r.IntN(len(a.Orders))].ID, c, always, true)
				}
			case 3:
				_ = s.setExits(sym, levels(), always)
			default:
				now += 60
				s.now = now
				if p := v(); s.source == SourceQuote {
					s.price(sym, Bar{now, p, p, p, p}, 0)
				} else {
					s.price(sym, Bar{now, p, v(), v(), v()}, 60)
				}
				if p := a.Marks[sym].Price; p > 1 && p < 1e4 {
					last = p
				}
			}
			if len(a.Orders) > MaxOpenOrders+2*MaxLevels || slices.Contains(a.Orders, nil) {
				t.Fatalf("seed %d: %d orders", seed, len(a.Orders))
			}
		}
		if _, err := json.Marshal(a); err != nil {
			t.Fatalf("seed %d: cannot be saved: %v", seed, err)
		}
		if _, err := json.Marshal(a.report()); err != nil {
			t.Fatalf("seed %d: %v", seed, err)
		}
		trades += len(a.Trades)
	}
	if trades < 100 {
		t.Errorf("only %d trades: it tests nothing", trades)
	}
}

func TestLongFeed(t *testing.T) {
	r := newRig(t, func(s *Settings) { s.Leverage["stock"] = 500 })
	for r.s.a.room() > 9 {
		r.place(Request{Side: Buy, Type: Limit, Limit: 90, Qty: 1, Levels: []Level{{TP: 200, SL: 50, Percent: 50}, {TP: 201, Trail: &Trail{60, "price"}, Percent: 50}}})
	}
	bars := make([]Bar, maxFeed)
	for i := range bars {
		p := 100 + float64(i%7)
		if i == 5 {
			p = 80
		}
		bars[i] = Bar{int64(2000 + 60*i), p, p + 1, p - 1, p}
	}
	f := &fakeMarket{bars: map[string][]Bar{}}
	f.set("2026-12-16T15:00:00Z")
	m, _ := open(t, f, t.TempDir())
	defer m.Close()
	m.mu.Lock()
	m.accounts = append(m.accounts, r.s.a)
	r.s.a.Kind = KindReplay
	m.mu.Unlock()
	done := make(chan error)
	at := time.Now()
	go func() {
		_, _, err := m.Replay(ctx, r.s.a.ID, Feed{Symbol: sym, Size: 60, Bars: bars})
		done <- err
	}()
	for longest := time.Duration(0); ; time.Sleep(time.Millisecond) {
		select {
		case err := <-done:
			took := time.Since(at)
			t.Logf("%d bars with %d orders in %v, a quote waited %v", len(bars), len(r.s.a.Orders), took, longest)
			if err != nil || len(r.s.a.Orders) < 100 || r.s.a.Checked[sym] != bars[maxFeed-1].T+60 {
				t.Errorf("%v, %d orders", err, len(r.s.a.Orders))
			}
			if took > time.Second && longest > took/2 {
				t.Error("quotes wait for all of it")
			}
			return
		default:
			start := time.Now()
			m.OnQuote("US:OTHER", 1)
			longest = max(longest, time.Since(start))
		}
	}
}
