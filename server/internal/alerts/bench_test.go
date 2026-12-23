package alerts

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/fixture"
	"chartwick/internal/indicators"
	"chartwick/internal/provider"
)

// BenchmarkSecond is what a second costs with 200 alerts on 60 symbols: a new
// price for each symbol and a new state of each row of bars. Making the
// prices up is not counted.
func BenchmarkSecond(b *testing.B) {
	mapper, _ := provider.LoadMapper("")
	dir := b.TempDir()
	now := fixture.DefaultNow
	clock := func() time.Time { return now }
	market := fixture.New(now, 0)
	store, err := bars.NewStore(market, bars.Config{Now: clock})
	if err != nil {
		b.Fatal(err)
	}
	scripts, _ := indicators.OpenScriptStore(dir)
	root := filepath.Join("..", "..", "..")
	m, err := Open(Config{DataDir: dir, Mapper: mapper, Bars: store, Now: clock, Indicators: indicators.NewEngine(store, mapper, scripts, indicators.Config{
		UpstreamFS: os.DirFS(filepath.Join(root, "upstream", "work", "indicators")), Now: clock,
	})})
	if err != nil {
		b.Fatal(err)
	}
	defer m.Close()
	add := func(in UpsertInput) {
		b.Helper()
		if _, err := m.Create(in); err != nil {
			b.Fatal(err)
		}
	}
	plot := func(id string) Operand { return Operand{Type: SrcPlot, IndicatorID: id} }
	for i := range 60 {
		sym := fmt.Sprintf("US:T%c%c", 'A'+i/26, 'A'+i%26)
		add(on(sym, "", TriggerEvery, cond(OpCrossing, 1e6)))
		add(on(sym, "", TriggerPerBar, cond(OpGreater, 1e6)))
		sma := plot("lib:sma")
		add(on(sym, "1m", TriggerEvery, Condition{Left: price(), Op: OpCrossing, Right: &sma}, cond(OpGreater, 1e6)))
		if i < 20 {
			add(on(sym, "5m", TriggerBarClose, Condition{Left: plot("lib:rsi"), Op: OpGreater, Right: number(101)}))
		}
	}
	quotes, charts := m.RequiredFeeds()
	last := map[provider.Series]provider.Bar{}
	for _, s := range charts {
		list, _, err := store.Get(context.Background(), s.Symbol, s.Interval, 0, bars.DefaultLimit)
		if err != nil {
			b.Fatal(err)
		}
		last[s] = list[len(list)-1]
		m.OnBars(context.Background(), s, 0)
	}
	b.ReportMetric(float64(len(m.List())), "alerts")
	b.ReportMetric(float64(len(charts)), "series")
	b.ReportAllocs()
	b.ResetTimer()
	for i := range b.N {
		for _, q := range quotes {
			m.OnQuote(q, 100+float64(i%7)/100)
		}
		for _, s := range charts {
			bar := last[s]
			bar.C += float64(i%7+1) / 100
			bar.H = max(bar.H, bar.C)
			store.MergeLive(s.Symbol, s.Interval, bar, false)
			m.OnBars(context.Background(), s, 0)
		}
	}
}
