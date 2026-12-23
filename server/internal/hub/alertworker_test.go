package hub

import (
	"context"
	"sync"
	"testing"
	"time"

	"chartwick/internal/alerts"
	"chartwick/internal/bars"
	"chartwick/internal/indicators"
	"chartwick/internal/provider"
)

// halfStuck has bars of BTCUSDT, whose high goes up, and never answers for
// another symbol.
type halfStuck struct {
	repeating
	once  sync.Once
	stuck chan struct{} // closed once it is asked for another
}

func (p *halfStuck) Klines(ctx context.Context, symbol, _ string, _ int64, _ int) ([]provider.Bar, error) {
	if symbol != "BTCUSDT" {
		p.once.Do(func() { close(p.stuck) })
		<-ctx.Done()
		return nil, ctx.Err()
	}
	var out []provider.Bar
	for t := time.Now().UnixMilli()/60_000 - 50; len(out) <= 50; t++ {
		out = append(out, provider.Bar{T: t * 60_000, O: 100, H: 100, L: 100, C: 100, V: 1})
	}
	return out, nil
}

func (p *halfStuck) Stream(ctx context.Context, _, _ string, fn func(provider.Bar, bool, int64)) error {
	for high := 100.0; ; {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(20 * time.Millisecond):
		}
		select {
		case <-p.stuck: // the page's script waits now
			high = 200
		default:
		}
		now := time.Now().UnixMilli()
		fn(provider.Bar{T: now / 60_000 * 60_000, O: 100, H: high, L: 100, C: 100, V: 1}, false, now)
	}
}

// A script on a page whose data does not come must not hold up the alerts on
// the same bars.
func TestAlertsDoNotWaitForPages(t *testing.T) {
	prov := &halfStuck{stuck: make(chan struct{})}
	mapper, err := provider.LoadMapper("")
	if err != nil {
		t.Fatal(err)
	}
	store, err := bars.NewStore(prov, bars.Config{})
	if err != nil {
		t.Fatal(err)
	}
	m, err := alerts.Open(alerts.Config{DataDir: t.TempDir(), Mapper: mapper, Bars: store})
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	h := New(prov, mapper, store, Config{Alerts: m, Indicators: indicators.NewEngine(store, mapper, nil, indicators.Config{}), IndicatorThrottle: time.Millisecond})
	defer h.Close()

	series, err := provider.ResolveSeries(mapper, "BTCUSDT", "1m", "")
	if err != nil {
		t.Fatal(err)
	}
	src := "//@version=6\nindicator(\"x\")\nplot(request.security(\"BINANCE:ETHUSDT\", \"60\", close))\n"
	c := &client{charts: map[string]*clientChart{"a": {series: series, subs: []*indicatorSub{{IndicatorSub: IndicatorSub{Key: "k", Source: src}}}}}, send: make(chan []byte, 1000), closed: make(chan struct{})}
	h.mu.Lock()
	h.startChartFeedLocked(series, false).clients[c] = map[string]struct{}{"a": {}}
	h.mu.Unlock()
	select {
	case <-prov.stuck:
	case <-time.After(10 * time.Second):
		t.Fatal("the script did not ask for its data")
	}
	level := 150.0
	if _, err := m.Create(alerts.UpsertInput{Symbol: "BTCUSDT", TF: "1m", Trigger: alerts.TriggerOnce, Conditions: []alerts.Condition{{
		Left: alerts.Operand{Type: alerts.SrcPrice, Field: "high"}, Op: alerts.OpGreater, Right: &alerts.Operand{Type: alerts.SrcValue, Value: &level},
	}}}); err != nil {
		t.Fatal(err)
	}
	h.mu.Lock()
	feeds := len(h.charts)
	h.mu.Unlock()
	if feeds != 1 {
		t.Fatalf("%d feeds, the page and the alert are to share one", feeds)
	}
	for end := time.Now().Add(6 * time.Second); m.List()[0].TriggerCount == 0; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("the alert waits for the script of the page")
		}
	}
}
