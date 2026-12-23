package hub

import (
	"context"
	"encoding/json"
	"sync/atomic"
	"testing"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/paper"
	"chartwick/internal/provider"
)

// restless begins every connection, of bars and of quotes, with the closes of
// the days before.
type restless struct {
	repeating
	now    atomic.Bool // then a connection stays, and goes on with prices of now
	starts atomic.Int32
}

func (r *restless) Watch(ctx context.Context, symbols []string, fn func(provider.Ticker)) error {
	for _, b := range r.bars {
		fn(provider.Ticker{Symbol: symbols[0], Last: b.C})
	}
	r.starts.Add(1)
	if !r.now.Load() {
		time.Sleep(10 * time.Millisecond)
		return context.DeadlineExceeded
	}
	for p := 7215.0; ; p -= 0.25 {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(50 * time.Millisecond):
			fn(provider.Ticker{Symbol: symbols[0], Last: p})
		}
	}
}

// As TestRepeatedBarsAreNoPrices, for the orders of paper trading: neither
// after a restart nor after a new connection does an old close fill one.
func TestRepeatedClosesFillNothing(t *testing.T) {
	prov := &restless{repeating: repeating{bars: []provider.Bar{
		day("2026-12-15", 6893.46), day("2026-12-16", 6974.08), day("2026-12-17", 7196.60), day("2026-12-18", 7301.33),
	}}}
	store, err := bars.NewStore(prov, bars.Config{})
	if err != nil {
		t.Fatal(err)
	}
	const sym = "TVC:SPX"
	now := time.Date(2026, 12, 21, 16, 0, 0, 0, time.UTC) // Monday, New York is open
	minute := []paper.Bar{{T: now.Unix() - 120, O: 7300, H: 7302, L: 7299, C: 7301.33}}
	cfg := paper.Config{
		DataDir: t.TempDir(), Now: func() time.Time { return now },
		Normalize: func(s string) (string, bool) { return s, true },
		Info:      func(_ context.Context, s string) (provider.Info, error) { return provider.StaticInfo(s) },
		Bars: func(_ context.Context, _, tf string, _ bool, from int64, _ int) ([]paper.Bar, error) {
			if from > 0 { // asked for what came since, the source repeats itself
				var old []paper.Bar
				for _, b := range prov.bars {
					old = append(old, paper.Bar{T: b.T / 1000, O: b.O, H: b.H, L: b.L, C: b.C})
				}
				return append(old, minute...), nil
			}
			return minute, nil
		},
	}
	m, err := paper.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	var list struct{ ID string }
	_ = json.Unmarshal(m.Accounts()[0], &list)
	ctx := context.Background()
	levels := []paper.Level{{SL: 7225.45, Percent: 100}}
	if _, o, err := m.Place(ctx, list.ID, paper.Request{Symbol: sym, Side: paper.Buy, Type: paper.Market, Qty: 1, Levels: levels}, nil); err != nil || o.Status != paper.Filled || o.FillPrice != 7301.33 {
		t.Fatalf("%+v %v", o, err)
	}
	m.Close()
	if m, err = paper.Open(cfg); err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	h := New(prov, nil, store, Config{ReconnectBase: time.Millisecond})
	defer h.Close()
	h.ListenQuotes(m.OnQuote)
	m.Connect(h.PinQuotes, nil)
	h.mu.Lock()
	h.startChartFeedLocked(provider.Series{Symbol: sym, TF: "1D", Interval: "1d"}, false)
	h.mu.Unlock()
	held := func() bool {
		raw, _ := m.Get(list.ID)
		var a paper.Account
		if err := json.Unmarshal(raw, &a); err != nil {
			t.Fatal(err)
		}
		return a.Positions[sym] != nil
	}
	wait := func(what string, done func() bool) {
		t.Helper()
		for end := time.Now().Add(30 * time.Second); !done(); time.Sleep(5 * time.Millisecond) {
			if time.Now().After(end) {
				t.Fatal(what)
			}
		}
	}
	wait("no new connections", func() bool {
		if !held() {
			t.Fatal("a close of last week filled the stop-loss")
		}
		return prov.starts.Load() >= 4 && prov.calls.Load() >= 4
	})
	m.Poll(ctx)
	if !held() {
		t.Fatal("a bar of last week filled the stop-loss")
	}
	prov.now.Store(true)
	wait("the price of now does not fill it", func() bool { return !held() })
}
