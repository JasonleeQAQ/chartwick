package stats

import (
	"bufio"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"chartwick/internal/provider"
)

func atMidnight(bars []provider.Bar) []provider.Bar {
	for i := range bars {
		bars[i].T -= bars[i].T % 86_400_000
	}
	return bars
}

// The figures of the last 60 bars against check/reference.py, which works them
// out in Python from the definitions and shares nothing with this package.
func TestFiguresAgainstReference(t *testing.T) {
	const name = "stock_1d"
	bars := atMidnight(readBars(t, name))
	of := func(script, title string) []float64 { return reference(t, script+" default "+name, title) }
	want := map[string][]float64{
		"RSI": of("rsi", "RSI"), "CCI": of("cci", "CCI"), "ADX": of("adx", "ADX"), "AO": of("awesome", "AO"), "Momentum": of("momentum", "MOM"),
		"Stochastic": of("stochastic", "%D"), // the rating's %K is smoothed over 3 bars, as this
		"MACD":       of("macd", "MACD"), "MACDSignal": of("macd", "Signal line"), "MACDHist": of("macd", "Histogram"),
		"ATR": of("atr", "ATR"), "ATRPercent": of("atr", "ATR % of price"),
		"Rating": of("technical_ratings", "Rating"),
		"Week":   of("performance", "1W"), "Month": of("performance", "1M"), "Quarter": of("performance", "3M"), "Half": of("performance", "6M"), "YTD": of("performance", "YTD"), "Year": of("performance", "1Y"),
	}
	closes := make([]float64, len(bars))
	for i, b := range bars {
		closes[i] = b.C
	}
	closes = closes[len(closes)-60:]
	for id, script := range map[string]string{"Bollinger": "bollinger", "Keltner": "keltner"} {
		up, low := of(script, "Upper"), of(script, "Lower")
		want[id] = make([]float64, 60)
		for i := range want[id] {
			u, l := up[len(up)-60+i], low[len(low)-60+i]
			want[id][i] = 100 * (closes[i] - l) / (u - l)
		}
	}
	for i := range 60 {
		got := reflect.ValueOf(FiguresOf(bars[:len(bars)-59+i], true))
		for id, list := range want {
			g, w := got.FieldByName(id).Float(), list[len(list)-60+i]
			if !(math.Abs(g-w) <= 1e-8*max(1, math.Abs(w))) {
				t.Errorf("bar %d from the end: %s %v, want %v", 59-i, id, g, w)
			}
		}
	}
}

// found reads the bars on which a script of the library finds its pattern, by
// the same calculation in Python.
func found(t *testing.T, script, name string) map[int]bool {
	t.Helper()
	file, err := os.Open(filepath.Join(check, "expected.txt"))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	sc := bufio.NewScanner(file)
	sc.Buffer(nil, 1<<22)
	in := false
	for sc.Scan() {
		line := sc.Text()
		if strings.HasPrefix(line, "@ ") {
			in = strings.HasPrefix(line, "@ "+script+" ") && strings.HasSuffix(line, " "+name+" {}")
		} else if body, ok := strings.CutPrefix(line, "e Found\t"); ok && in {
			out := map[int]bool{}
			for s := range strings.FieldsSeq(body) {
				var i int
				if _, err := fmt.Sscanf(s, "%d:1", &i); err != nil {
					t.Fatal(err)
				}
				out[i] = true
			}
			return out
		}
	}
	t.Fatalf("no %s of %s", script, name)
	return nil
}

// Every pattern on every bar of three series, each found at least once.
func TestCandlesAgainstReference(t *testing.T) {
	seen := make([]int, len(Patterns))
	for _, name := range []string{"stock_1d", "synth_1h", "patterns_1d"} {
		bars := readBars(t, name)
		want := make([]map[int]bool, len(Patterns))
		for k, p := range Patterns {
			want[k] = found(t, "pattern_"+p.ID, name)
		}
		for i := range bars {
			got := Candles(bars[max(0, i-59) : i+1])
			if i < 60 {
				got = Candles(bars[:i+1])
			}
			for k, p := range Patterns {
				has := got>>k&1 == 1
				if has {
					seen[k]++
				}
				if has != want[k][i] {
					t.Errorf("%s bar %d: %s is %v, want %v", name, i, p.ID, has, want[k][i])
				}
			}
		}
	}
	codes := map[int]string{}
	for k, p := range Patterns {
		if seen[k] == 0 {
			t.Errorf("%s was never found", p.ID)
		}
		if codes[p.Code] != "" || p.Code == 0 {
			t.Errorf("%s has the code %d of %s", p.ID, p.Code, codes[p.Code])
		}
		codes[p.Code] = p.ID
	}
	if len(Patterns) > 53 { // the page reads the bits out of a number
		t.Errorf("%d patterns", len(Patterns))
	}
}

func TestFiguresOfFewBars(t *testing.T) {
	bars := atMidnight(readBars(t, "stock_1d"))
	for n := range 25 {
		f := reflect.ValueOf(FiguresOf(bars[:n], true))
		for i := range f.NumField() {
			if v := f.Field(i); v.Kind() == reflect.Float64 && math.IsInf(v.Float(), 0) {
				t.Errorf("%d bars: %s %v", n, f.Type().Field(i).Name, v.Float())
			}
		}
	}
	f := FiguresOf(bars[:30], true)
	if !math.IsNaN(f.SMA50) || !math.IsNaN(f.Quarter) || !math.IsNaN(f.YearSwing) || math.IsNaN(f.RSI) || math.IsNaN(f.Week) {
		t.Errorf("30 bars: %+v", f)
	}
	none := FiguresOf(nil, true)
	if !math.IsNaN(none.Rating) || !math.IsNaN(none.NewHigh) || none.Candles != 0 {
		t.Errorf("no bars: %+v", none)
	}
}

func TestNewHighs(t *testing.T) {
	day := func(i int, h, l float64) provider.Bar {
		return provider.Bar{T: time.Date(2026, 1, 1+i, 0, 0, 0, 0, time.UTC).UnixMilli(), O: l, H: h, L: l, C: h, V: 1}
	}
	f := FiguresOf([]provider.Bar{day(0, 9, 1), day(1, 7, 3), day(2, 8, 5), day(3, 8.5, 6)}, true)
	if f.NewHigh != 3 || f.NewLow != 1 {
		t.Errorf("the highest of %v days, the lowest of %v", f.NewHigh, f.NewLow)
	}
	f = FiguresOf([]provider.Bar{day(0, 9, 1), day(1, 9, 1)}, true) // as high as before is no new high
	if f.NewHigh != 1 || f.NewLow != 1 {
		t.Errorf("the highest of %v days, the lowest of %v", f.NewHigh, f.NewLow)
	}
}

func BenchmarkFigures(b *testing.B) {
	bars := atMidnight(readBars(b, "stock_1d"))
	bars = bars[len(bars)-640:]
	b.ReportAllocs()
	for b.Loop() {
		FiguresOf(bars, true)
	}
}
