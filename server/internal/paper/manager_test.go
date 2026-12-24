package paper

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"chartwick/internal/provider"
)

// market is a source of prices the tests steer.
type fakeMarket struct {
	mu   sync.Mutex
	now  time.Time
	bars map[string][]Bar
}

func (f *fakeMarket) set(at string) {
	t, err := time.Parse(time.RFC3339, at)
	if err != nil {
		panic(err)
	}
	f.mu.Lock()
	f.now = t
	f.mu.Unlock()
}

func (f *fakeMarket) add(b Bar) {
	f.mu.Lock()
	f.bars[sym] = append(f.bars[sym], b)
	f.mu.Unlock()
}

func (f *fakeMarket) config(dir string) Config {
	return Config{
		DataDir:   dir,
		Every:     time.Hour,
		Now:       func() time.Time { f.mu.Lock(); defer f.mu.Unlock(); return f.now },
		Normalize: func(s string) (string, bool) { return s, s != "" },
		Info:      func(_ context.Context, s string) (provider.Info, error) { return provider.StaticInfo(s) },
		Bars: func(_ context.Context, s, tf string, _ bool, from int64, limit int) ([]Bar, error) {
			f.mu.Lock()
			defer f.mu.Unlock()
			if tf == "1D" {
				if s == "FX:EURUSD" {
					return []Bar{{1, 1.25, 1.25, 1.25, 1.25}}, nil
				}
				return nil, errors.New("no such pair")
			}
			var out []Bar
			for _, b := range f.bars[s] {
				if b.T >= from {
					out = append(out, b)
				}
			}
			if from == 0 {
				return out[max(0, len(out)-limit):], nil
			}
			return out[:min(limit, len(out))], nil
		},
	}
}

type full struct {
	Account
	Figures Figures
}

func open(t *testing.T, f *fakeMarket, dir string) (*Manager, string) {
	t.Helper()
	m, err := Open(f.config(dir))
	if err != nil {
		t.Fatal(err)
	}
	return m, m.accounts[0].ID
}

func get(t *testing.T, m *Manager, id string) full {
	t.Helper()
	raw, ok := m.Get(id)
	if !ok {
		t.Fatal("no account")
	}
	var v full
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

var ctx = context.Background()

func TestQuoteFillsOnlyInSession(t *testing.T) {
	f := &fakeMarket{bars: map[string][]Bar{}}
	f.set("2026-12-16T14:00:00Z") // 9:00 in New York
	m, id := open(t, f, t.TempDir())
	defer m.Close()
	var mu sync.Mutex
	var last []string
	m.Connect(func(p []string) { mu.Lock(); last = p; mu.Unlock() }, nil)
	pinned := func() []string { mu.Lock(); defer mu.Unlock(); return last }
	m.OnQuote(sym, 100)
	_, o, err := m.Place(ctx, id, Request{Symbol: sym, Side: Buy, Type: Market, Qty: 5}, nil)
	if err != nil || o.Status != Working {
		t.Fatalf("%+v %v", o, err)
	}
	if pins := pinned(); len(pins) != 1 || pins[0] != sym {
		t.Errorf("pins %v", pins)
	}
	m.OnQuote(sym, 101)
	if len(get(t, m, id).Positions) != 0 {
		t.Fatal("filled before the open")
	}
	f.set("2026-12-16T14:30:01Z")
	m.OnQuote(sym, 102)
	if p := get(t, m, id).Positions[sym]; p == nil || p.Avg != 102 {
		t.Fatalf("%+v", p)
	}
	// With extended hours it fills at any time of the day's session.
	f.set("2026-12-16T22:00:00Z")
	ext := DefaultSettings()
	ext.Extended = true
	if _, err := m.Update(id, AccountInput{Settings: &ext}); err != nil {
		t.Fatal(err)
	}
	m.OnQuote(sym, 103)
	if _, o, err = m.ClosePosition(ctx, id, sym, "c1", 0, false, nil); err != nil || o.Status != Filled {
		t.Fatalf("%+v %v", o, err)
	}
	if _, o2, _ := m.ClosePosition(ctx, id, sym, "c1", 0, false, nil); o2.ID != o.ID {
		t.Error("closed twice")
	}
	if pins := pinned(); len(pins) != 0 {
		t.Errorf("pins %v", pins)
	}
}

// While the server is off the bars go on: after the start the orders fill as
// if it had been on, once.
func TestRestart(t *testing.T) {
	f := &fakeMarket{bars: map[string][]Bar{}}
	dir := t.TempDir()
	f.set("2026-12-16T15:00:30Z")
	start := f.now.Unix() - 30
	m, id := open(t, f, dir)
	m.Connect(func([]string) {}, nil)
	m.OnQuote(sym, 99) // it moves: there is trading
	m.OnQuote(sym, 100)
	if _, _, err := m.Place(ctx, id, Request{Symbol: sym, Side: Buy, Type: Market, Qty: 10, Levels: []Level{{TP: 105, SL: 95, Percent: 100}}}, nil); err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.Place(ctx, id, Request{Symbol: sym, Side: Sell, Type: Limit, Limit: 104, Qty: 3}, nil); err != nil {
		t.Fatal(err)
	}
	m.Close()

	f.add(Bar{start, 200, 200, 1, 100})         // mostly from before the order
	f.add(Bar{start + 60, 100, 104.5, 99, 104}) // the limit
	f.add(Bar{start + 120, 104, 106, 103, 105}) // the target
	f.add(Bar{start + 180, 105, 105, 90, 90})   // still open
	f.set("2026-12-16T15:03:30Z")
	for range 2 {
		m, id = open(t, f, dir)
		m.Connect(func([]string) {}, nil)
		m.Poll(ctx)
		m.Poll(ctx)
		v := get(t, m, id)
		if len(v.Positions) != 0 || len(v.Orders) != 0 {
			t.Fatalf("positions %v orders %v", v.Positions, v.Orders)
		}
		if want := 100_000 + 3*4.0 + 7*5.0; v.Balance != want {
			t.Fatalf("balance %v, want %v", v.Balance, want)
		}
		raw, err := m.History(id)
		if err != nil {
			t.Fatal(err)
		}
		var h Lists
		if err := json.Unmarshal(raw, &h); err != nil || len(h.Fills) != 3 || h.Fills[1].Source != SourceMinute {
			t.Fatalf("%v %+v", err, h.Fills)
		}
		m.Close()
	}
}

func TestSavedBeforeTold(t *testing.T) {
	f := &fakeMarket{bars: map[string][]Bar{}}
	f.set("2026-12-16T15:00:30Z")
	dir := t.TempDir()
	m, id := open(t, f, dir)
	defer m.Close()
	told := make(chan Message, 10)
	m.Connect(func([]string) {}, func(x Message) {
		data, _ := os.ReadFile(filepath.Join(dir, "paper.json"))
		var on struct{ Accounts []Account }
		if err := json.Unmarshal(data, &on); err != nil || len(x.Events) > 0 && len(on.Accounts[0].Fills) == 0 {
			t.Errorf("told of what is not on disk: %v", err)
		}
		told <- x
	})
	m.OnQuote(sym, 99) // it moves: there is trading
	m.OnQuote(sym, 100)
	if _, _, err := m.Place(ctx, id, Request{Symbol: sym, Side: Buy, Type: Market, Qty: 10}, nil); err != nil {
		t.Fatal(err)
	}
	select {
	case x := <-told:
		if x.Type != "paper" || x.ID != id || len(x.Events) != 1 || x.Events[0].Kind != Filled {
			t.Errorf("%+v", x)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no message")
	}
}

func TestAccounts(t *testing.T) {
	f := &fakeMarket{bars: map[string][]Bar{}}
	f.set("2026-12-16T15:00:30Z")
	m, id := open(t, f, t.TempDir())
	defer m.Close()
	if err := m.Delete(id); !errors.Is(err, ErrInvalid) {
		t.Errorf("the last account went: %v", err)
	}
	name, eur, start := "Second", "EUR", 5000.0
	raw, err := m.Create(AccountInput{Name: &name, Currency: &eur, Start: &start})
	if err != nil {
		t.Fatal(err)
	}
	var v full
	_ = json.Unmarshal(raw, &v)
	m.OnQuote(sym, 99) // it moves: there is trading
	m.OnQuote(sym, 100)
	if _, o, err := m.Place(ctx, v.ID, Request{Symbol: sym, Side: Buy, Type: Market, Qty: 10}, nil); err != nil || o.Status != Filled {
		t.Fatalf("%+v %v", o, err)
	}
	v = get(t, m, v.ID)
	if v.Facts[sym].Rate != 0.8 || v.Figures.Used != 400 {
		t.Errorf("rate %v used %v", v.Facts[sym].Rate, v.Figures.Used)
	}
	// Won cannot be turned into dollars by any pair there is.
	if _, o, err := m.Place(ctx, v.ID, Request{Symbol: "KRX:005930", Side: Buy, Type: Market, Qty: 1}, nil); err != nil || o.Reason != ReasonNoRate {
		t.Errorf("%+v %v", o, err)
	}
	if raw, err = m.Reset(v.ID, AccountInput{}); err != nil {
		t.Fatal(err)
	}
	b := m.Backups()
	if len(b) != 1 || b[0].Name != "Second" {
		t.Fatalf("%+v", b)
	}
	v = get(t, m, v.ID)
	if v.Balance != 5000 || len(v.Positions) != 0 {
		t.Errorf("%+v", v)
	}
	if _, err := m.Restore("../paper.json"); !errors.Is(err, ErrNotFound) {
		t.Errorf("%v", err)
	}
	if raw, err = m.Restore(b[0].File); err != nil {
		t.Fatal(err)
	}
	v = full{}
	_ = json.Unmarshal(raw, &v)
	if v.Positions[sym] == nil {
		t.Error("the position did not come back")
	}
	for err == nil {
		_, err = m.Create(AccountInput{})
	}
	if !errors.Is(err, ErrLimit) || len(m.Accounts()) != MaxAccounts {
		t.Errorf("%v with %d", err, len(m.Accounts()))
	}
	if err := m.Delete(v.ID); err != nil {
		t.Error(err)
	}
	bad := DefaultSettings()
	bad.Leverage = map[string]float64{"stock": 1e9}
	if _, err := m.Update(id, AccountInput{Settings: &bad}); !errors.Is(err, ErrInvalid) {
		t.Errorf("%v", err)
	}
}

func TestReplayAccount(t *testing.T) {
	f := &fakeMarket{bars: map[string][]Bar{}}
	f.set("2026-12-16T15:00:30Z")
	m, _ := open(t, f, t.TempDir())
	defer m.Close()
	raw, err := m.Create(AccountInput{Kind: KindReplay})
	if err != nil {
		t.Fatal(err)
	}
	var v full
	_ = json.Unmarshal(raw, &v)
	first := Feed{Size: 300, Symbol: sym, Bars: []Bar{{3000, 50, 51, 49, 50}}}
	// The live price has nothing to say here.
	m.OnQuote(sym, 100)
	if _, o, err := m.Place(ctx, v.ID, Request{Symbol: sym, Side: Buy, Type: Market, Qty: 10, Levels: []Level{{TP: 60, SL: 45, Percent: 100}}}, &first); err != nil || o.FillPrice != 50 {
		t.Fatalf("%+v %v", o, err)
	}
	next := Feed{Size: 300, Symbol: sym, Bars: []Bar{{3000, 50, 51, 1, 50}, {3300, 50, 55, 50, 55}, {3600, 55, 61, 55, 60}}}
	for i := range 2 { // sent again it changes nothing
		_, ev, err := m.Replay(ctx, v.ID, next)
		if err != nil || i == 0 && len(ev) == 0 || i == 1 && len(ev) != 0 {
			t.Fatalf("%v %+v", err, ev)
		}
	}
	v = get(t, m, v.ID)
	if v.Balance != 100_100 || v.Clock != 3900 {
		t.Errorf("balance %v clock %v", v.Balance, v.Clock)
	}
	raw, err = m.History(v.ID)
	if err != nil {
		t.Fatal(err)
	}
	var h struct{ Equity []EquityPoint }
	_ = json.Unmarshal(raw, &h)
	if n := len(h.Equity); n < 3 || h.Equity[0].T != 2999 || h.Equity[0].Equity != 100_000 || h.Equity[n-1].Equity != 100_100 {
		t.Errorf("the curve does not follow the replay: %+v", h.Equity)
	}
}

func TestConcurrentUse(t *testing.T) {
	f := &fakeMarket{bars: map[string][]Bar{}}
	f.set("2026-12-16T15:00:30Z")
	m, id := open(t, f, t.TempDir())
	m.Connect(func([]string) {}, func(Message) {})
	m.OnQuote(sym, 100)
	var wg sync.WaitGroup
	for g := range 6 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range 25 {
				switch g % 3 {
				case 0:
					q := Request{ClientID: fmt.Sprintf("c%d", i), Symbol: sym, Side: Buy, Type: Market, Qty: 1}
					if _, _, err := m.Place(ctx, id, q, nil); err != nil {
						t.Error(err)
					}
				case 1:
					m.OnQuote(sym, 100+float64(i%3))
					m.Accounts()
				case 2:
					m.Poll(ctx)
					_, _ = m.History(id)
				}
			}
		}()
	}
	wg.Wait()
	// Two goroutines sent the same 25 orders.
	if p := get(t, m, id).Positions[sym]; p == nil || p.Qty != 25 {
		t.Errorf("%+v", p)
	}
	m.Close()
}

func TestSchedule(t *testing.T) {
	at := func(s string) int64 { x, _ := time.Parse(time.RFC3339, s); return x.Unix() }
	stock := Schedule{Zone: "America/New_York", Regular: [][2]string{{"09:30", "16:00"}}, Extended: [][2]string{{"04:00", "09:30"}, {"16:00", "20:00"}}, Class: "stock"}
	fut := Schedule{Zone: "America/New_York", Regular: [][2]string{{"09:30", "16:15"}}, Extended: [][2]string{{"18:00", "17:00"}}, Class: "future"}
	fx := Schedule{Zone: "Europe/London", Regular: [][2]string{{"00:00", "24:00"}}, Class: "fx"}
	for _, c := range []struct {
		h    Schedule
		at   string
		ext  bool
		open bool
		end  string
	}{
		{stock, "2026-12-16T15:00:00Z", false, true, "2026-12-16T21:00:00Z"},
		{stock, "2026-12-16T22:00:00Z", false, false, "2026-12-17T21:00:00Z"},
		{stock, "2026-12-16T22:00:00Z", true, true, "2026-12-17T01:00:00Z"},
		{stock, "2026-12-19T15:00:00Z", false, false, "2026-12-21T21:00:00Z"}, // Saturday
		{stock, "2026-07-01T13:45:00Z", false, true, "2026-07-01T20:00:00Z"},  // summer time
		{fut, "2026-12-20T23:30:00Z", false, true, "2026-12-21T22:00:00Z"},    // Sunday evening
		{fut, "2026-12-18T23:30:00Z", false, false, "2026-12-21T22:00:00Z"},
		{fx, "2026-12-20T23:00:00Z", false, true, "2026-12-21T22:00:00Z"},
		{fx, "2026-12-19T12:00:00Z", false, false, "2026-12-21T22:00:00Z"},
		{always, "2026-12-19T12:00:00Z", false, true, "2026-12-20T00:00:00Z"},
	} {
		if got := c.h.Open(at(c.at), c.ext); got != c.open {
			t.Errorf("%s %s open = %v", c.h.Class, c.at, got)
		}
		if got := c.h.DayEnd(at(c.at), c.ext); got != at(c.end) {
			t.Errorf("%s %s ends %s", c.h.Class, c.at, time.Unix(got, 0).UTC())
		}
	}
}

// The bars of a jump come one symbol after the other. What the second one does on
// the way happens at the time of its own bars, not where the first has ended: the
// stop of an entry is there from the bar of the entry on.
func TestAJumpWithTwoSymbols(t *testing.T) {
	const held, bought, start = "BINANCE:ETHUSDT", "BINANCE:BTCUSDT", int64(1_700_000_000)
	prices := []float64{100, 99, 97.5, 97, 96, 94, 96, 99, 103, 105}
	for _, step := range []int{1, 3, len(prices)} {
		f := &fakeMarket{bars: map[string][]Bar{}}
		f.set("2026-12-16T15:00:30Z")
		m, _ := open(t, f, t.TempDir())
		id := replayAccount(t, m)
		feed := func(sym string, price func(i int) float64, from, to int) {
			t.Helper()
			var bars []Bar
			for i := from; i < to; i++ {
				o, c := price(max(i-1, 0)), price(max(i, 0))
				bars = append(bars, Bar{T: start + int64(i)*60, O: o, H: max(o, c), L: min(o, c), C: c})
			}
			if _, _, err := m.Replay(ctx, id, Feed{Symbol: sym, Size: 60, Bars: bars}); err != nil {
				t.Fatal(err)
			}
		}
		flat, moving := func(int) float64 { return 100 }, func(i int) float64 { return prices[i] }
		feed(held, flat, -1, 0)
		feed(bought, moving, -1, 0)
		for _, r := range []Request{
			{Symbol: held, Side: Buy, Type: Market, Qty: 1},
			{Symbol: bought, Side: Buy, Type: Limit, Limit: 98, Qty: 1, Levels: []Level{{Percent: 100, TP: 110, SL: 95}}},
		} {
			if _, _, err := m.Place(ctx, id, r, nil); err != nil {
				t.Fatal(err)
			}
		}
		for i := 0; i < len(prices); i += step {
			feed(held, flat, i, min(i+step, len(prices)))
			feed(bought, moving, i, min(i+step, len(prices)))
		}
		a := m.find(id)
		var sold []float64
		for _, f := range a.Fills {
			if f.Symbol == bought && f.Side == Sell {
				sold = append(sold, f.Price)
				if at := (f.At - start) / 60; at != 6 { // the end of the sixth bar, which reached 94
					t.Errorf("%d bars at a time: sold at the end of bar %d", step, at)
				}
			}
		}
		if len(sold) != 1 || sold[0] != 95 || a.Positions[bought] != nil || a.Clock != start+600 {
			t.Errorf("%d bars at a time: sold at %v, want 95; clock %d", step, sold, a.Clock-start)
		}
	}
}
