package pine

import (
	"fmt"
	"strconv"
	"strings"
	"testing"

	"candle/market"
)

// series are bars that close at the values given, those that are na with a
// volume of 0: x = volume > 0 ? close : na.
func series(values ...float64) []market.Bar {
	bars := testBars(len(values))
	for i, v := range values {
		bars[i].C, bars[i].V = v, 1
		if v != v {
			bars[i].C, bars[i].V = 1000, 0
		}
	}
	return bars
}

// The last values are the last ones there are. All of this is worked out by hand.
func TestValuesThatAreNotThereAreLeftOut(t *testing.T) {
	bars := series(1, 2, na, 4, 3, na, na, 5, 5, 2)
	third := 1.0 / 3
	for expr, want := range map[string][]float64{
		"ta.sma(x, 2)":               {na, 1.5, na, 3, 3.5, na, na, 4, 5, 3.5},
		"math.sum(x, 3)":             {na, na, na, 7, 9, na, na, 12, 13, 12},
		"ta.ema(x, 3)":               {na, na, na, 7 * third, 8 * third, na, na, 23 * third / 2, 53 * third / 4, 77 * third / 8},
		"ta.rma(x, 2)":               {na, 1.5, na, 2.75, 2.875, na, na, 3.9375, 4.46875, 3.234375},
		"ta.wma(x, 2)":               {na, 5 * third, na, 10 * third, 10 * third, na, na, 13 * third, 5, 3}, // by bars: 2 counts for bar 2 too
		"ta.stdev(x, 2)":             {na, 0.5, na, 1, 0.5, na, na, 1, 0, 1.5},
		"ta.highest(x, 3)":           {na, na, 2, 4, 4, 4, 4, 5, 5, 5},
		"ta.lowest(x, 3)":            {na, na, 1, 1, 2, 2, 2, 3, 3, 2},
		"ta.highestbars(x, 3)":       {na, na, -1, 0, -1, -2, -3, 0, 0, -1},
		"ta.range(x, 3)":             {na, na, na, 3, 2, na, na, 2, 2, 3},
		"ta.median(x, 3)":            {na, na, na, 2, 3, 3, 3, 4, 5, 5},
		"ta.mode(x, 3)":              {na, na, na, 1, 2, 2, 2, 3, 5, 5},
		"ta.pivothigh(x, 1, 1)":      {na, na, na, na, 4, na, na, na, na, 5}, // the newer of two alike
		"ta.pivotlow(x, 1, 1)":       {na, na, na, na, na, na, na, na, na, na},
		"ta.rsi(x, 1)":               {na, 100, na, 100, 0, na, na, 100, 100, 0},
		"ta.linreg(x, 2, 0)":         {na, 2, na, na, 3, na, na, na, 5, 2}, // goes by bars
		"ta.vwap(x, bar_index == 0)": {1, 1.5, na, 7 * third, 2.5, na, na, 3, 10 * third, 22 * third * 3 / 7},
	} {
		_, m := run(t, "//@version=6\nindicator(\"t\")\nfloat x = volume > 0 ? close : na\nplot("+expr+")\n", bars)
		for i, w := range want {
			if got := m.Plots[0][i]; !near(got, w) {
				t.Errorf("%s, bar %d: %v, want %v", expr, i, got, w)
			}
		}
	}
}

func TestCrossings(t *testing.T) {
	for _, c := range []struct {
		values             []float64 // against 10
		cross, over, under string
	}{
		{[]float64{9, 11, 9}, "011", "010", "001"},
		{[]float64{11, 10, 11, 10, 9}, "00001", "00100", "00001"}, // back to where it was is no cross
		{[]float64{10, 11, 9}, "001", "010", "001"},               // from where it never was on a side
		{[]float64{9, na, 11, na, na, 9}, "001001", "001000", "000001"},
		{[]float64{9, 10, na, 10.00000000001, 9}, "00011", "00010", "00001"}, // as the numbers are
	} {
		_, m := run(t, "//@version=6\nindicator(\"t\")\nfloat x = volume > 0 ? close : na\nplot(ta.cross(x, 10) ? 1 : 0)\nplot(ta.crossover(x, 10) ? 1 : 0)\nplot(ta.crossunder(x, 10) ? 1 : 0)\n", series(c.values...))
		for k, want := range []string{c.cross, c.over, c.under} {
			got := ""
			for i := range c.values {
				got += string(rune('0' + int(m.Plots[k][i])))
			}
			if got != want {
				t.Errorf("%v, %s: %s, want %s", c.values, []string{"cross", "crossover", "crossunder"}[k], got, want)
			}
		}
	}
}

// Each of the last bars has to be above the one before it.
func TestRisingAndFalling(t *testing.T) {
	_, m := run(t, "//@version=6\nindicator(\"t\")\nplot(ta.rising(close, 2) ? 1 : 0)\nplot(ta.falling(close, 1) ? 1 : 0)\n", series(3, 1, 4, 5, 5.00000000001, 6, 7, 6))
	checkPlot(t, m, 0, 0, 0, 0, 1, 0, 0, 1, 0)
	checkPlot(t, m, 1, 0, 1, 0, 0, 0, 0, 0, 1)
}

// Of equal values one may stand before the pivot, and none after it.
func TestPivotsAmongEquals(t *testing.T) {
	_, m := run(t, "//@version=6\nindicator(\"t\")\nplot(ta.pivothigh(close, 2, 1))\nplot(ta.pivotlow(close, 1, 2))\nplot(ta.pivothigh(close, 1, 0))\n", series(1, 5, 5, 3, 3, 4, 6, 6, 2))
	checkPlot(t, m, 0, na, na, na, 5, na, na, na, na, 6)
	checkPlot(t, m, 1, na, na, na, na, na, na, 3, na, na)
	checkPlot(t, m, 2, na, 5, 5, na, 3, 4, 6, 6, na)
}

// A function called on some bars gives what it does on a chart of those bars
// alone: checked for all that look back.
func TestCalledOnSomeBarsIsAChartOfThem(t *testing.T) {
	all := randomWalk(400, 3_600_000)
	var some []market.Bar
	var at []int
	for i := range all {
		if all[i].V = float64(i*i%7 + 1); all[i].V > 3 {
			some, at = append(some, all[i]), append(at, i)
		}
	}
	args := []string{"close", "hl2", "math.round(close)", "close > open ? close : na"}
	calls := []string{"ta.sma(X, 5)", "ta.ema(X, 5)", "ta.rma(X, 5)", "ta.wma(X, 5)", "ta.hma(X, 9)", "ta.swma(X)", "ta.alma(X, 5, 0.85, 6)", "ta.vwma(X, 5)",
		"ta.highest(X, 5)", "ta.lowest(X, 5)", "ta.rising(X, 2)", "ta.falling(X, 2)", "ta.change(X)", "ta.change(X, 3)", "ta.mom(X, 3)", "ta.roc(X, 3)", "ta.rsi(X, 5)", "ta.cmo(X, 5)",
		"ta.tsi(X, 3, 6)", "ta.cog(X, 5)", "ta.dev(X, 5)", "ta.stdev(X, 5)", "ta.variance(X, 5)", "ta.median(X, 5)", "ta.mode(X, 5)", "ta.range(X, 5)", "ta.percentrank(X, 5)",
		"ta.percentile_nearest_rank(X, 5, 40)", "ta.percentile_linear_interpolation(X, 5, 40)", "ta.linreg(X, 5, 1)", "ta.correlation(X, open, 5)", "ta.cci(X, 5)", "ta.rci(X, 5)",
		"ta.mfi(X, 5)", "ta.stoch(X, high, low, 5)", "ta.cum(X)", "ta.cross(X, open)", "ta.crossover(X, open)", "ta.crossunder(X, open)", "ta.valuewhen(X > open, X, 1)",
		"ta.max(X)", "ta.min(X)", "ta.bbw(X, 5, 2)", "fixnan(X)", "math.sum(X, 5)", "second(X)", "own(X)", "words(X)", "kept(X)", "same(X)[2]", "(same(X) + open)[N]"}
	plots := func(shown string) string {
		n, src := 0, "//@version=6\nindicator(\"x\")\nN = int(volume) % 3\n"+
			"same(s) => s\n"+
			"second(s) =>\n    d = s - s[1]\n    d[2] + s[3]\n"+ // a parameter, and a variable of the function
			"own(s) =>\n    var n = 0.0\n    n := nz(n) + nz(s)\n    n[2]\n"+
			"words(s) =>\n    w = str.tostring(s)\n    str.tonumber(w[2]) + str.length(str.tostring(s[1]))\n"+
			"kept(s) =>\n    a = array.from(s, s + 1)\n    b = a[2]\n    na(b) ? na : b.get(1)\n"
		for _, a := range args {
			for _, call := range calls {
				n++
				src += strings.ReplaceAll(fmt.Sprintf(shown, strings.ReplaceAll(call, "X", a)), "#", strconv.Itoa(n))
			}
		}
		return src
	}
	num := "num(float v) => v\nnum(bool v) => v ? 1 : 0\n"
	_, whole := run(t, strings.Replace(plots("plot(num(%s))\n"), "\n", "\n"+num, 2), some)
	for how, shown := range map[string]string{
		"?:": "plot(volume > 3 ? num(%s) : na)\n",
		"if": "x# = if volume > 3\n    num(%s)\nplot(x#)\n",
	} {
		_, m := run(t, strings.Replace(plots(shown), "\n", "\n"+num, 2), all)
		bad := 0
		for j := range m.Plots {
			for k, i := range at {
				if k < 12 { // how soon some begin goes by the bar's number
					continue
				}
				if got, want := m.Plots[j][i], whole.Plots[j][k]; !near(got, want) {
					t.Errorf("%s: %s of %s, time %d: %v, want %v", how, calls[j%len(calls)], args[j/len(calls)], k, got, want)
					bad++
					break
				}
			}
		}
		if bad == 0 && len(m.Plots) != len(args)*len(calls) {
			t.Errorf("%d plots", len(m.Plots))
		}
	}
}
