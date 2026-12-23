//go:build network

package markets

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"candle/market"

	"chartwick/internal/stats"
)

// TestLiveDays reads the days of 24 stocks, holds eight of them against the
// chart's, and writes all with their figures into CHARTWICK_FIGURES for
// scripts/check-figures.py, which works the figures out by itself. A stock whose
// file is there already is not asked for again.
//
//	CHARTWICK_FIGURES=dir go test -tags network -run TestLiveDays -timeout 20m -v ./internal/markets
func TestLiveDays(t *testing.T) {
	dir := os.Getenv("CHARTWICK_FIGURES")
	if dir == "" {
		dir = t.TempDir()
	}
	w := NewWeb(dir)
	b := market.NewBackup(&http.Client{Timeout: 30 * time.Second})
	stocks := []Listed{
		// These paid a dividend on 22 December 2026.
		{Symbol: "US:POR", Venue: "NYSE"}, {Symbol: "US:BCPC", Venue: "NASDAQ"}, {Symbol: "US:SEIC", Venue: "NASDAQ"}, {Symbol: "US:OLP", Venue: "NYSE"},
		// Splits within the days kept, one of them ten into one.
		{Symbol: "US:AVGO", Venue: "NASDAQ"}, {Symbol: "US:FAST", Venue: "NASDAQ"}, {Symbol: "US:LCID", Venue: "NASDAQ"}, {Symbol: "US:COST", Venue: "NASDAQ"},
		{Symbol: "US:AAPL", Venue: "NASDAQ"}, {Symbol: "US:BRK-B", Venue: "NYSE"}, {Symbol: "US:PFE", Venue: "NYSE"}, {Symbol: "US:KO", Venue: "NYSE"}, {Symbol: "US:XOM", Venue: "NYSE"},
		{Symbol: "US:JPM", Venue: "NYSE"}, {Symbol: "US:NVDA", Venue: "NASDAQ"}, {Symbol: "US:TSLA", Venue: "NASDAQ"}, {Symbol: "US:MAIN", Venue: "NYSE"}, {Symbol: "US:F", Venue: "NYSE"},
		{Symbol: "US:NVR", Venue: "NYSE"}, {Symbol: "US:TSM", Venue: "NYSE"}, {Symbol: "US:WMT", Venue: "NASDAQ"}, {Symbol: "US:CSCO", Venue: "NASDAQ"}, {Symbol: "US:GE", Venue: "NYSE"}, {Symbol: "US:T", Venue: "NYSE"},
	}
	type dump struct {
		Bars    []DayBar
		Codes   []float64
		Figures map[string]float64
	}
	for i, stock := range stocks {
		file := filepath.Join(dir, codeOf(stock.Symbol)+".json")
		var had dump
		data, err := os.ReadFile(file)
		if err == nil {
			err = json.Unmarshal(data, &had)
		}
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		bars := had.Bars
		if err != nil {
			if i > 0 {
				time.Sleep(4 * time.Second)
			}
			if bars, err = w.Days(ctx, stock); err != nil {
				t.Fatalf("%s: %v", stock.Symbol, err)
			}
		}
		f := stats.FiguresOf(ofDay(bars), true)
		out := dump{Bars: bars, Codes: patternsOf(&f), Figures: map[string]float64{}}
		for id, of := range technicals {
			if v := *of(&f); !math.IsNaN(v) {
				out.Figures[id] = v
			}
		}
		if data, err = json.Marshal(out); err == nil {
			err = os.WriteFile(file, data, 0o600)
		}
		if err != nil {
			t.Fatal(err)
		}
		if i < 8 && len(had.Bars) == 0 && !t.Failed() { // a refusal is not asked again
			chart, err := b.Klines(ctx, stock.Symbol, "1d", 0, 2000)
			if err != nil {
				t.Errorf("%s: the chart's days: %v", stock.Symbol, err)
			} else {
				againstChart(t, stock.Symbol, bars, chart)
			}
		}
		cancel()
	}
}

// Stocks that went to another exchange, one of them after a company was split
// off: their days are not under the new one.
func TestLiveElsewhere(t *testing.T) {
	w := NewWeb(t.TempDir())
	for _, symbol := range []string{"US:HON", "US:CBOE", "US:CFR", "US:DDS"} {
		days, err := w.Elsewhere(context.Background(), Listed{Symbol: symbol})
		if err != nil || len(days) < 100 {
			t.Errorf("%s: %d days, %v", symbol, len(days), err)
			continue
		}
		f := stats.FiguresOf(ofDay(days), true)
		t.Logf("%s: %d days from %s, last %+v; RSI %.2f, year %.2f %%", symbol, len(days), time.UnixMilli(int64(days[0].Day)*dayMs).UTC().Format(time.DateOnly), days[len(days)-1], f.RSI, f.Year)
	}
}

// againstChart holds the days against those of the chart, and says how far the
// figures are from those of the chart's whole history.
func againstChart(t *testing.T, symbol string, bars []DayBar, chart []market.Bar) {
	// The day that runs has another price in each source.
	over := lastOver(time.Now()).day
	bars = slices.DeleteFunc(slices.Clone(bars), func(b DayBar) bool { return b.Day > over })
	by := map[int32]market.Bar{}
	var all []DayBar
	for _, c := range chart {
		if day := newYorkDay(c.T + 12*3_600_000); day <= over {
			all = append(all, DayBar{Day: day, O: float32(c.O), H: float32(c.H), L: float32(c.L), C: float32(c.C), V: float32(c.V)})
			by[day] = c
		}
	}
	worst, at, missing := 0.0, int32(0), 0
	for _, b := range bars {
		c, ok := by[b.Day]
		if !ok {
			missing++
			continue
		}
		for _, p := range [][2]float64{{float64(b.O), c.O}, {float64(b.H), c.H}, {float64(b.L), c.L}, {float64(b.C), c.C}} {
			if d := math.Abs(p[0]/p[1] - 1); d > worst {
				worst, at = d, b.Day
			}
		}
	}
	mine, whole := stats.FiguresOf(ofDay(bars), true), stats.FiguresOf(ofDay(all), true)
	far := ""
	for _, id := range slices.Sorted(maps.Keys(technicals)) {
		if a, b := *technicals[id](&mine), *technicals[id](&whole); math.Abs(a-b) > 0.01 || math.IsNaN(a) != math.IsNaN(b) {
			far += fmt.Sprintf(" %s %.3f/%.3f", id, a, b)
		}
	}
	t.Logf("%-8s %d days, %d not among the %d of the chart, prices differ by at most %.3f%% (%s); figures that differ by more than 0.01:%s",
		symbol, len(bars), missing, len(all), 100*worst, dateText(at), far)
}
