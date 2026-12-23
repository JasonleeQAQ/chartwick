package library

import (
	"context"
	"encoding/csv"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"candle/lang"
	"candle/market"
	"candle/pine"
)

func init() { lang.Set("en") }

const (
	hourMs = int64(3_600_000)
	dayMs  = 24 * hourMs
)

type fixture struct {
	name string
	bars []market.Bar
	env  pine.Env
}

// loadFixtures reads the two series: synth_1h is a market on UTC, stock_1d a
// New York stock whose daily bars open at 09:30, patterns_1d drawn candlesticks,
// shapes_1d drawn chart patterns.
func loadFixtures(t testing.TB) map[string]fixture {
	t.Helper()
	ny, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Skip("no time zone database: ", err)
	}
	out := map[string]fixture{}
	for _, f := range []struct {
		name, ticker, period string
		span                 int64
		loc                  *time.Location
	}{
		{"synth_1h", "TEST:SYNTH", "60", hourMs, time.UTC},
		{"stock_1d", "US:AAPL", "D", dayMs, ny},
		{"patterns_1d", "TEST:PATTERNS", "D", dayMs, time.UTC},
		{"shapes_1d", "TEST:SHAPES", "D", dayMs, time.UTC},
	} {
		file, err := os.Open(filepath.Join("check", "fixtures", f.name+".csv"))
		if err != nil {
			t.Fatal(err)
		}
		rows, err := csv.NewReader(file).ReadAll()
		file.Close()
		if err != nil {
			t.Fatal(err)
		}
		bars := make([]market.Bar, 0, len(rows)-1)
		for _, r := range rows[1:] {
			var v [6]float64
			for i, s := range r {
				if v[i], err = strconv.ParseFloat(s, 64); err != nil {
					t.Fatal(err)
				}
			}
			bars = append(bars, market.Bar{T: int64(v[0]), O: v[1], H: v[2], L: v[3], C: v[4], V: v[5]})
		}
		loc := f.loc
		out[f.name] = fixture{f.name, bars, pine.Env{
			ChartBG: pine.Pack(19, 23, 34, 255), ChartFG: pine.Pack(209, 212, 220, 255),
			Tick: 0.01, Ticker: f.ticker, IntervalMs: f.span, Period: f.period, Loc: loc, LastClosed: true,
			MaxSteps: 50_000_000, MaxArrayElems: 2_000_000,
			DayOf: func(t int64) int64 {
				at := time.UnixMilli(t).In(loc)
				return time.Date(at.Year(), at.Month(), at.Day(), 0, 0, 0, 0, loc).UnixMilli()
			},
		}}
		fx := out[f.name]
		// In view are the bars from the 120th before the end up to the 10th.
		fx.env.VisibleFrom, fx.env.VisibleTo = bars[len(bars)-120].T, bars[len(bars)-10].T
		if f.name == "stock_1d" {
			fx.env.Info = &pine.SymbolInfo{Numbers: map[string]float64{"target_price_high": 300, "target_price_average": 250.5, "target_price_low": 180.25}}
		}
		out[f.name] = fx
	}
	return out
}

// inputValues are the script's defaults with the given ones, by title, put in.
func inputValues(s *pine.Script, set map[string]any) ([]float64, error) {
	vals := make([]float64, len(s.Inputs))
	used := 0
	for i, in := range s.Inputs {
		vals[i] = in.Def
		v, ok := set[in.Title]
		if !ok {
			continue
		}
		used++
		switch v := v.(type) {
		case float64:
			vals[i] = v
		case bool:
			vals[i] = 0
			if v {
				vals[i] = 1
			}
		case string:
			opts := in.Options
			if in.Kind == "source" {
				opts = pine.Sources
			}
			k := slices.Index(opts, v)
			if k < 0 {
				return nil, fmt.Errorf("input %q has no option %q", in.Title, v)
			}
			vals[i] = float64(k)
		}
	}
	if used != len(set) {
		return nil, fmt.Errorf("some of the inputs %v are not the script's", set)
	}
	return vals, nil
}

func run(s *pine.Script, f fixture, vals []float64) *pine.Machine {
	return s.RunData(context.Background(), nil, f.bars, vals, 0, f.env, pine.Requests{Data: source{f}})
}

// series are the values a run gives, by the names reference.py uses.
func series(s *pine.Script, m *pine.Machine) map[string][]float64 {
	out := map[string][]float64{}
	for i, p := range s.Plots {
		out[p.Title] = m.Plots[i]
		if p.OHLC() {
			out[p.Title+":o"], out[p.Title+":h"], out[p.Title+":l"] = m.PlotCandles[i].Open, m.PlotCandles[i].High, m.PlotCandles[i].Low
		}
	}
	for i, sh := range s.Shapes {
		out["shape:"+sh.Title] = m.ShapeVals[i]
	}
	for i, h := range s.Hlines {
		v := make([]float64, m.Bars())
		for j := range v {
			v[j] = m.HlinePrice[i]
		}
		out["hline:"+h.Title] = v
	}
	return out
}

// objects are what a run draws and trades, each a row of numbers.
func objects(m *pine.Machine) map[string][][]float64 {
	out := map[string][][]float64{}
	for _, l := range m.Lines() {
		out["lines"] = append(out["lines"], []float64{float64(l.X1), l.Y1, float64(l.X2), l.Y2})
	}
	for _, l := range m.Labels() {
		out["labels"] = append(out["labels"], []float64{float64(l.X), l.Y})
	}
	for _, b := range m.Boxes() {
		out["boxes"] = append(out["boxes"], []float64{float64(b.Left), b.Top, float64(b.Right), b.Bottom})
	}
	// A table is its cells: place, and the number that the text starts with.
	for _, t := range m.Tables() {
		for i, c := range t.Cells {
			text := strings.TrimSuffix(strings.TrimPrefix(c.Text, "+"), "%")
			if v, err := strconv.ParseFloat(text, 64); err == nil && c.Set {
				out["cells"] = append(out["cells"], []float64{float64(i % t.Cols), float64(i / t.Cols), v})
			}
		}
	}
	if m.Strategy != nil {
		for _, t := range m.Strategy.Trades {
			out["trades"] = append(out["trades"], []float64{float64(t.Side), float64(t.EntryBar), t.Entry, float64(t.ExitBar), t.Exit, t.PnL})
		}
	}
	return out
}

func parseNum(s string) float64 {
	if s == "na" {
		return math.NaN()
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil {
		panic(err)
	}
	return v
}

func fields(s, sep string) []string {
	if s == "" {
		return nil
	}
	return strings.Split(s, sep)
}
