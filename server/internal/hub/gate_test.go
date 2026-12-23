package hub

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"chartwick/internal/alerts"
	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// repeating is a source that, like the backup of the US indices, begins every
// connection with the days before.
type repeating struct {
	provider.Provider
	bars  []provider.Bar
	calls atomic.Int32
}

func (r *repeating) Klines(context.Context, string, string, int64, int) ([]provider.Bar, error) {
	return nil, context.DeadlineExceeded // nothing cached: the alerts have the feed alone
}

func (r *repeating) Stream(ctx context.Context, _, _ string, fn func(provider.Bar, bool, int64)) error {
	for _, b := range r.bars {
		fn(b, false, b.T)
	}
	r.calls.Add(1)
	select {
	case <-ctx.Done():
	case <-time.After(20 * time.Millisecond): // and the connection breaks
	}
	return context.DeadlineExceeded
}

func (r *repeating) Watch(ctx context.Context, _ []string, _ func(provider.Ticker)) error {
	<-ctx.Done() // quotes are silent
	return ctx.Err()
}

func (r *repeating) Group(string) string { return "yahoo" }

func day(date string, c float64) provider.Bar {
	t, err := time.Parse("2006-01-02 15:04", date+" 05:00")
	if err != nil {
		panic(err)
	}
	return provider.Bar{T: t.UnixMilli(), O: c, H: c + 5, L: c - 5, C: c, V: 1}
}

// What happened on 21 December 2026: the S&P 500 stood at 7,301.33 since
// Friday. When the first page opened its chart, the source sent the closes of
// the last four days once more, and Tuesday's 6,893.46 fired three alerts.
func TestRepeatedBarsAreNoPrices(t *testing.T) {
	prov := &repeating{bars: []provider.Bar{
		day("2026-12-15", 6893.46), day("2026-12-16", 6974.08), day("2026-12-17", 7196.60), day("2026-12-18", 7301.33),
	}}
	mapper, err := provider.LoadMapper("")
	if err != nil {
		t.Fatal(err)
	}
	store, err := bars.NewStore(prov, bars.Config{})
	if err != nil {
		t.Fatal(err)
	}
	cfg := alerts.Config{DataDir: t.TempDir(), Mapper: mapper, Bars: store}
	m, err := alerts.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	level := 7225.45
	if _, err := m.Create(alerts.UpsertInput{Symbol: "TVC:SPX", Trigger: alerts.TriggerOnce, Conditions: []alerts.Condition{{
		Left: alerts.Operand{Type: alerts.SrcPrice}, Op: alerts.OpCrossing, Right: &alerts.Operand{Type: alerts.SrcValue, Value: &level},
	}}}); err != nil {
		t.Fatal(err)
	}
	m.OnQuote("TVC:SPX", 7301.33)
	m.Close() // the server starts again: no quote has come yet
	if m, err = alerts.Open(cfg); err != nil {
		t.Fatal(err)
	}
	defer m.Close()

	h := New(prov, mapper, store, Config{Alerts: m, ReconnectBase: time.Millisecond})
	defer h.Close()
	h.mu.Lock()
	h.startChartFeedLocked(provider.Series{Symbol: "TVC:SPX", TF: "1D", Interval: "1d"}, false)
	h.mu.Unlock()
	for end := time.Now().Add(10 * time.Second); prov.calls.Load() < 4; time.Sleep(5 * time.Millisecond) {
		if got := m.List(); len(got) != 1 || !got[0].Enabled || got[0].TriggerCount != 0 {
			t.Fatalf("a close of last week fired: %+v", got)
		}
		if time.Now().After(end) {
			t.Fatal("the feed did not reconnect")
		}
	}
}

func TestPriceGate(t *testing.T) {
	spx := provider.Series{Symbol: "TVC:SPX", TF: "1D", Interval: "1d"}
	minute := provider.Series{Symbol: "BITSTAMP:BTCUSD", TF: "1m", Interval: "1m"}
	at := time.Date(2026, 12, 21, 16, 0, 0, 0, time.UTC) // Monday, New York is open
	var g priceGate
	g.reconnect(0)
	for _, b := range []provider.Bar{day("2026-12-17", 7196.6), day("2026-12-18", 7301.33)} {
		if g.current(spx, b, at) {
			t.Fatalf("%v is over", time.UnixMilli(b.T).UTC())
		}
	}
	if !g.current(spx, day("2026-12-21", 7290), at) {
		t.Fatal("today's bar is the price of now")
	}
	g.reconnect(0)
	if g.current(spx, day("2026-12-18", 7301.33), at.Add(time.Minute)) {
		t.Fatal("known to be old from the connection before")
	}

	g = priceGate{}
	now := time.Date(2026, 12, 21, 16, 0, 30, 0, time.UTC)
	bar := func(back int64) provider.Bar {
		return provider.Bar{T: now.UnixMilli()/60_000*60_000 - back*60_000, C: 90_000}
	}
	g.reconnect(0)
	if g.current(minute, bar(1), now) || !g.current(minute, bar(0), now) {
		t.Fatal("the minute before is over, this one is not")
	}
	// A delayed source: its newest bar is always over, but it keeps coming.
	g = priceGate{}
	g.reconnect(0)
	if g.current(minute, bar(15), now) {
		t.Fatal("it may be a repetition")
	}
	if !g.current(minute, bar(15), now.Add(5*time.Second)) || !g.current(minute, bar(14), now.Add(time.Minute)) {
		t.Fatal("delayed prices are prices")
	}
}
