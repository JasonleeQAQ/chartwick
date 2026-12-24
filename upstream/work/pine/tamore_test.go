package pine

import (
	"fmt"
	"math"
	"math/rand"
	"slices"
	"testing"

	"candle/market"
)

// randomWalk is n bars of a random walk, the same at each run.
func randomWalk(n int, step int64) []market.Bar {
	r := rand.New(rand.NewSource(7))
	bars := make([]market.Bar, n)
	c := 100.0
	for i := range bars {
		o := c
		c = math.Round((c+r.NormFloat64()*2)*100) / 100
		h, l := max(o, c)+math.Round(r.Float64()*100)/100, min(o, c)-math.Round(r.Float64()*100)/100
		bars[i] = market.Bar{T: 1_699_974_000_000 + int64(i)*step, O: o, H: h, L: l, C: c, V: float64(1000 + r.Intn(5000))}
	}
	return bars
}

// The reference of each function is worked out here on its own, from the
// definition, over the whole window at each bar.
func TestMoreTaAgainstDefinitions(t *testing.T) {
	bars := randomWalk(120, 3_600_000)
	window := func(n int, f func(w []float64) float64) func(i int) float64 {
		return func(i int) float64 {
			if i < n-1 {
				return na
			}
			var w []float64
			for _, b := range bars[i-n+1 : i+1] {
				w = append(w, b.C)
			}
			return f(w)
		}
	}
	sum := func(f func(i int) float64) func(i int) float64 {
		return func(i int) float64 {
			s := 0.0
			for j := 0; j <= i; j++ {
				if v := f(j); !math.IsNaN(v) {
					s += v
				}
			}
			return s
		}
	}
	for expr, want := range map[string]func(i int) float64{
		// Σ wᵢ·(age+1) / Σ wᵢ, negative.
		"ta.cog(close, 10)": window(10, func(w []float64) float64 {
			num, den := 0.0, 0.0
			for age := range w {
				p := w[len(w)-1-age]
				num += p * float64(age+1)
				den += p
			}
			return -num / den
		}),
		"ta.mode(close, 10)": window(10, func(w []float64) float64 {
			best, times := na, 0
			for _, v := range slices.Sorted(slices.Values(w)) {
				n := 0
				for _, u := range w {
					if u == v {
						n++
					}
				}
				if n > times {
					best, times = v, n
				}
			}
			return best
		}),
		"ta.rci(close, 9)": window(9, rankCorrelation),
		"ta.percentile_nearest_rank(close, 10, 35)": window(10, func(w []float64) float64 {
			return slices.Sorted(slices.Values(w))[3] // ⌈0.35·10⌉ = 4th
		}),
		"ta.percentile_linear_interpolation(close, 10, 50)": window(10, func(w []float64) float64 {
			s := slices.Sorted(slices.Values(w))
			return (s[4] + s[5]) / 2
		}),
		"ta.iii": func(i int) float64 {
			b := bars[i]
			return (2*b.C - b.H - b.L) / ((b.H - b.L) * b.V)
		},
		"ta.wvad": func(i int) float64 {
			b := bars[i]
			return (b.C - b.O) / (b.H - b.L) * b.V
		},
		"ta.pvt": sum(func(i int) float64 {
			if i == 0 {
				return na
			}
			return (bars[i].C/bars[i-1].C - 1) * bars[i].V
		}),
		"ta.wad": sum(func(i int) float64 {
			if i == 0 {
				return na
			}
			b, p := bars[i], bars[i-1].C
			if b.C > p {
				return b.C - math.Min(b.L, p)
			} else if b.C < p {
				return b.C - math.Max(b.H, p)
			}
			return 0
		}),
	} {
		_, m := run(t, "//@version=6\nindicator(\"t\")\nplot("+expr+")\n", bars)
		for i := range bars {
			got, w := m.Plots[0][i], want(i)
			if math.IsNaN(got) != math.IsNaN(w) || math.Abs(got-w) > 1e-6*math.Max(1, math.Abs(w)) {
				t.Errorf("%s at %d: %v, want %v", expr, i, got, w)
				break
			}
		}
	}
}

// rankCorrelation is that of rank and place, in percent, equal values sharing
// their mean rank; na when one is na, and when all are alike.
func rankCorrelation(w []float64) float64 {
	n := float64(len(w))
	var xy, xx, yy float64
	for i, v := range w {
		rank := -(n - 1) / 2
		for _, u := range w {
			if u != u {
				return na
			} else if u < v {
				rank++
			} else if u == v {
				rank += 0.5
			}
		}
		rank -= 0.5 // v itself
		place := float64(i) - (n-1)/2
		xy, xx, yy = xy+rank*place, xx+rank*rank, yy+place*place
	}
	if xx == 0 {
		return na
	}
	return 100 * xy / math.Sqrt(xx*yy)
}

// Prices with many equal ones and holes, over lengths that hold, change and
// begin late: what is kept from the bar before is what the ranks give.
func TestRankCorrelationAsTheBarsGoOn(t *testing.T) {
	bars := randomWalk(400, 3_600_000)
	for i := range bars {
		bars[i].C = math.Round(bars[i].C / 2)
	}
	value := func(i int) float64 {
		if i%91 == 40 {
			return na
		}
		return bars[i].C
	}
	for length, of := range map[string]func(i int) int{
		"1": func(int) int { return 1 }, "2": func(int) int { return 2 }, "3": func(int) int { return 3 }, "50": func(int) int { return 50 },
		"bar_index % 60 < 30 ? 9 : 14": func(i int) int {
			if i%60 < 30 {
				return 9
			}
			return 14
		},
	} {
		// The second is not worked out on every bar, and knows only those on which it is.
		_, m := run(t, "//@version=6\nindicator(\"t\")\nfloat x = bar_index % 91 == 40 ? na : close\nplot(ta.rci(x, "+length+"))\nplot(bar_index % 91 != 40 ? ta.rci(close, "+length+") : na)\n", bars)
		var called []float64
		for i := range bars {
			want, some := na, na
			n := of(i)
			if n > 1 && i >= n-1 {
				var w []float64
				for k := i - n + 1; k <= i; k++ {
					w = append(w, value(k))
				}
				want = rankCorrelation(w)
			}
			if i%91 != 40 {
				if called = append(called, bars[i].C); n > 1 && len(called) >= n {
					some = rankCorrelation(called[len(called)-n:])
				}
			}
			for k, want := range []float64{want, some} {
				if got := m.Plots[k][i]; !(math.Abs(got-want) < 1e-9) && !(got != got && want != want) {
					t.Fatalf("length %s, plot %d, bar %d: %v, want %v", length, k, i, got, want)
				}
			}
		}
	}
}

// The same of what is kept of the highest and the lowest value.
func TestExtremesAsTheBarsGoOn(t *testing.T) {
	bars := randomWalk(500, 3_600_000)
	for i := range bars {
		bars[i].C = math.Round(bars[i].C / 2)
	}
	src := "//@version=6\nindicator(\"t\")\nfloat x = bar_index % 50 < 12 and bar_index > 100 ? na : close\nn = bar_index % 60 < 30 ? 9 : 4\n"
	lengths := []func(i int) int{func(int) int { return 1 }, func(int) int { return 7 }, func(i int) int {
		if i%60 < 30 {
			return 9
		}
		return 4
	}}
	for _, n := range []string{"1", "7", "n"} {
		src += "plot(ta.highest(x, " + n + "))\nplot(ta.lowest(x, " + n + "))\nplot(ta.stoch(x, x, x, " + n + "))\n" +
			"float h" + n + " = na\nif bar_index % 5 != 2\n    h" + n + " := ta.highest(x + 1, " + n + ")\nplot(h" + n + ")\n"
	}
	_, m := run(t, src, bars)
	if m.Err != nil {
		t.Fatal(m.Err)
	}
	var there, called []float64 // the values there are, and those the calls in the if were given
	for i := range bars {
		x := bars[i].C
		if i%50 < 12 && i > 100 {
			x = na
		} else {
			there = append(there, x)
			if i%5 != 2 {
				called = append(called, x+1)
			}
		}
		for k, length := range lengths {
			hi, lo, some := na, na, na
			if n := length(i); i >= n-1 {
				w := there[max(0, len(there)-n):]
				hi, lo, some = slices.Max(w), slices.Min(w), slices.Max(called[max(0, len(called)-n):])
			}
			stoch := 100 * (x - lo) / (hi - lo)
			if hi == lo || x != x {
				stoch = na
			}
			if i%5 == 2 {
				some = na
			}
			for j, want := range []float64{hi, lo, stoch, some} {
				if got := m.Plots[4*k+j][i]; got != want && !(got != got && want != want) {
					t.Fatalf("length %d, plot %d, bar %d: %v, want %v", length(i), j, i, got, want)
				}
			}
		}
	}
}

// The value is compared with as many before it as the length says, and is not
// among them.
func TestPercentRankCountsTheValuesBefore(t *testing.T) {
	bars := randomWalk(12, 3_600_000)
	for i, c := range []float64{50, 10, 20, 30, 40, 60, 40, 70, 80, 90, 10, 95} {
		bars[i].C = c
	}
	_, m := run(t, `//@version=6
indicator("t")
plot(ta.percentrank(close, 3))
plot(ta.percentrank(close, bar_index >= 9 ? 9 : 3))
float inIf = na
if bar_index > 5
    inIf := ta.percentrank(close, 3)
plot(inIf)
plot(ta.percentrank(close, 0))
`, bars)
	third := 100.0 / 3
	want := []float64{na, na, na, 2 * third, 100, 100, 2 * third, 100, 100, 100, 0, 100}
	for i, w := range want {
		if got := m.Plots[0][i]; !near(got, w) {
			t.Errorf("bar %d: %v, want %v", i, got, w)
		}
		if got := m.Plots[2][i]; i > 8 && !near(got, w) || i <= 8 && got == got { // it needs four calls
			t.Errorf("in an if, bar %d: %v, want %v", i, got, w)
		}
		if got := m.Plots[3][i]; got == got {
			t.Errorf("of none, bar %d: %v", i, got)
		}
	}
	if got := m.Plots[1][10]; !near(got, 100.0/9) { // only the 10 of bar 1 is not above it
		t.Errorf("nine: %v", got)
	}
}

// The functions neither the tests above nor the library's scripts use, each
// against its definition.
func TestTheOtherTaFunctions(t *testing.T) {
	bars := randomWalk(150, 3_600_000)
	for i := 90; i < 100; i++ { // ten rises
		bars[i].C = bars[i-1].C + 1
	}
	const n = 7
	mean := func(at func(i int) float64) func(i int) float64 {
		return func(i int) float64 {
			s := 0.0
			for k := i - n + 1; k <= i; k++ {
				if k < 0 {
					return na
				}
				s += at(k) / n
			}
			return s
		}
	}
	price := func(i int) float64 { return bars[i].C }
	off := func(power float64) func(i int) float64 { // the mean distance from the mean, or its square
		return func(i int) float64 {
			mu := mean(price)(i)
			return mean(func(k int) float64 { return math.Pow(math.Abs(bars[k].C-mu), power) })(i)
		}
	}
	ema := func(at func(i int) float64) func(i int) float64 {
		return func(i int) float64 {
			if i < n-1 {
				return na
			}
			v := mean(at)(n - 1)
			for k := n; k <= i; k++ {
				v += (at(k) - v) * 2 / (n + 1)
			}
			return v
		}
	}
	width := ema(func(i int) float64 { return bars[i].H - bars[i].L })
	moves := func(weight func(k int) float64) func(i int) (up, down float64) {
		return func(i int) (up, down float64) {
			for k := i - n + 1; k <= i; k++ {
				if k < 1 {
					return na, na
				}
				if d := bars[k].C - bars[k-1].C; d > 0 {
					up += weight(k)
				} else if d < 0 {
					down += weight(k)
				}
			}
			return up, down
		}
	}
	so := func(better func(a, b float64) float64) func(i int) float64 {
		return func(i int) float64 {
			v := bars[0].C
			for k := range i + 1 {
				v = better(v, bars[k].C)
			}
			return v
		}
	}
	for expr, want := range map[string]func(i int) float64{
		"ta.dev(close, 7)":      off(1),
		"ta.variance(close, 7)": off(2),
		"ta.variance(close, 7, false)": func(i int) float64 {
			return off(2)(i) * n / (n - 1)
		},
		"ta.bbw(close, 7, 2)": func(i int) float64 { return 100 * 4 * math.Sqrt(off(2)(i)) / mean(price)(i) }, // in percent
		"ta.max(close)":       so(math.Max),
		"ta.min(close)":       so(math.Min),
		"ta.range(close, 7)": func(i int) float64 {
			if i < n-1 {
				return na
			}
			hi, lo := price(i), price(i)
			for k := i - n + 1; k < i; k++ {
				hi, lo = max(hi, price(k)), min(lo, price(k))
			}
			return hi - lo
		},
		"ta.kcw(close, 7, 1.5, false)": func(i int) float64 { return 3 * width(i) / ema(price)(i) }, // a ratio
		"kc(7)":                        func(i int) float64 { return 3*ema(price)(i) + 10*width(i) },
		"ta.cmo(close, 7)": func(i int) float64 {
			up, down := moves(func(k int) float64 { return math.Abs(bars[k].C - bars[k-1].C) })(i)
			return 100 * (up - down) / (up + down)
		},
		"ta.mfi(close, 7)": func(i int) float64 { // 100 where all have risen; the first bar, without a change, is on both sides
			money := func(k int) float64 { return bars[k].C * bars[k].V }
			if i == n-1 {
				up, down := 0.0, 0.0
				for k := range n {
					if k == 0 || bars[k].C > bars[k-1].C {
						up += money(k)
					}
					if k == 0 || bars[k].C < bars[k-1].C {
						down += money(k)
					}
				}
				return 100 * up / (up + down)
			}
			up, down := moves(money)(i)
			return 100 * up / (up + down)
		},
		"ta.falling(close, 2) ? 1 : 0": func(i int) float64 {
			if i > 1 && price(i) < price(i-1) && price(i-1) < price(i-2) {
				return 1
			}
			return 0
		},
	} {
		_, m := run(t, `//@version=6
indicator("t")
kc(n) =>
    [mid, top, bottom] = ta.kc(close, n, 1.5, false)
    mid + top + bottom + 10 * (top - mid) / 1.5
plot(`+expr+`)
`, bars)
		for i := range bars {
			got, w := m.Plots[0][i], want(i)
			if math.IsNaN(got) != math.IsNaN(w) || math.Abs(got-w) > 1e-8*math.Max(1, math.Abs(w)) {
				t.Errorf("%s at %d: %v, want %v", expr, i, got, w)
				break
			}
		}
	}
}

// Alan Hull's own formula (alanhull.com/hull-moving-average) is
//
//	Integer(SquareRoot(Period)) WMA [2 x Integer(Period/2) WMA(Price) - Period WMA(Price)]
//
// so both lengths are rounded down. The numbers below were cut by hand: for each
// of these periods the nearest whole number is another for the root or the half.
func TestHullRoundsDown(t *testing.T) {
	bars := randomWalk(120, 3_600_000)
	weighted := func(at func(i int) float64, n int) func(i int) float64 {
		return func(i int) float64 {
			sum, weights := 0.0, 0.0
			for k := range n {
				if i-k < 0 {
					return na
				}
				sum += at(i-k) * float64(n-k)
				weights += float64(n - k)
			}
			return sum / weights
		}
	}
	price := func(i int) float64 { return bars[i].C }
	for _, c := range []struct{ period, half, root int }{
		{7, 3, 2}, {8, 4, 2}, {9, 4, 3}, {13, 6, 3}, {14, 7, 3}, {15, 7, 3}, {21, 10, 4}, {24, 12, 4}, {55, 27, 7},
	} {
		short, long := weighted(price, c.half), weighted(price, c.period)
		want := weighted(func(i int) float64 { return 2*short(i) - long(i) }, c.root)
		_, m := run(t, fmt.Sprintf("//@version=6\nindicator(\"t\")\nplot(ta.hma(close, %d))\n", c.period), bars)
		for i := range bars {
			if got, w := m.Plots[0][i], want(i); math.IsNaN(got) != math.IsNaN(w) || math.Abs(got-w) > 1e-8 {
				t.Errorf("period %d at %d: %v, want %v", c.period, i, got, w)
				break
			}
		}
	}
}

// Pivot points of a day that opened at 10 and went 14, 8, 12, the next
// opening at 11, by each formula.
func TestPivotPointLevels(t *testing.T) {
	day := int64(86_400_000)
	bars := []market.Bar{
		{T: 0, O: 10, H: 13, L: 9, C: 11, V: 1}, {T: day / 2, O: 11, H: 14, L: 8, C: 12, V: 1},
		{T: day, O: 11, H: 12, L: 10, C: 11.5, V: 1},
	}
	const o, h, l, c, now = 10.0, 14.0, 8.0, 12.0, 11.0
	p := (h + l + c) / 3
	for kind, want := range map[string][]float64{
		"Traditional": {p, 2*p - l, 2*p - h, p + (h - l), p - (h - l), h + 2*(p-l), l - 2*(h-p), p*3 + (h - 3*l), p*3 - (3*h - l), p*4 + (h - 4*l), p*4 - (4*h - l)},
		"Fibonacci":   {p, p + 0.382*(h-l), p - 0.382*(h-l), p + 0.618*(h-l), p - 0.618*(h-l), p + (h - l), p - (h - l), na, na, na, na},
		"Woodie":      {(h + l + 2*now) / 4, 2*(h+l+2*now)/4 - l, 2*(h+l+2*now)/4 - h, (h+l+2*now)/4 + (h - l), (h+l+2*now)/4 - (h - l)},
		"Classic":     {p, 2*p - l, 2*p - h, p + (h - l), p - (h - l), p + 2*(h-l), p - 2*(h-l), p + 3*(h-l), p - 3*(h-l), na, na},
		"DM":          {(2*h + l + c) / 4, (2*h+l+c)/2 - l, (2*h+l+c)/2 - h, na, na, na, na, na, na, na, na},
		"Camarilla":   {p, c + 1.1*(h-l)/12, c - 1.1*(h-l)/12, c + 1.1*(h-l)/6, c - 1.1*(h-l)/6, c + 1.1*(h-l)/4, c - 1.1*(h-l)/4, c + 1.1*(h-l)/2, c - 1.1*(h-l)/2, h / l * c, 2*c - h/l*c},
	} {
		src := "//@version=6\nindicator(\"t\")\nv = ta.pivot_point_levels(\"" + kind + "\", timeframe.change(\"D\"))\n"
		for i := range want {
			src += fmt.Sprintf("plot(v.get(%d))\n", i)
		}
		_, m := run(t, src, bars)
		for i, w := range want {
			if got := m.Plots[i][2]; !near(got, w) {
				t.Errorf("%s level %d: %v, want %v", kind, i, got, w)
			}
		}
	}
}
