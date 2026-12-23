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
		// 100·(1 - 6Σd²/(n(n²-1))), d a value's rank less its place in time,
		// equal values sharing their mean rank.
		"ta.rci(close, 9)": window(9, func(w []float64) float64 {
			s, d2 := slices.Sorted(slices.Values(w)), 0.0
			for i, v := range w {
				first, last := slices.Index(s, v), len(s)-1
				for s[last] != v {
					last--
				}
				d := float64(first+last)/2 - float64(i)
				d2 += d * d
			}
			return 100 * (1 - 6*d2/(9*80))
		}),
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
