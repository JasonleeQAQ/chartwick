package stats

import (
	"math"

	"chartwick/internal/provider"
)

// Vote is what one average or oscillator says of the last bar.
type Vote struct {
	ID    string   `json:"id"`
	Value *float64 `json:"value"` // null while there are too few bars
	Vote  int      `json:"vote"`  // -1 sell, 0 neutral, 1 buy
}

// Rating is the technical rating of the last bar: the mean of the averages'
// votes, that of the oscillators', and the mean of the two. The rules are
// written down in docs/INDICATORS.md, "Technical rating".
type Rating struct {
	Rating      float64 `json:"rating"`
	Averages    float64 `json:"averages"`
	Oscillators float64 `json:"oscillators"`
	Votes       struct {
		Averages    []Vote `json:"averages"`
		Oscillators []Vote `json:"oscillators"`
	} `json:"votes"`
}

func vote(buy, sell bool) int {
	switch {
	case buy:
		return 1
	case sell:
		return -1
	}
	return 0
}

func number(v float64) *float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return nil
	}
	return &v
}

func mark(list []Vote) float64 {
	s := 0
	for _, v := range list {
		s += v.Vote
	}
	return float64(s) / float64(len(list))
}

// Rate gives the rating of the last of bars, which are oldest first.
func Rate(bars []provider.Bar) Rating {
	n := len(bars)
	h, l, c, v := make([]float64, n), make([]float64, n), make([]float64, n), make([]float64, n)
	for i, b := range bars {
		h[i], l[i], c[i], v[i] = b.H, b.L, b.C, b.V
	}
	var r Rating
	last := at(c, 0)

	averages := &r.Votes.Averages
	against := func(id string, line []float64) {
		m := at(line, 0)
		*averages = append(*averages, Vote{id, number(m), vote(m < last, m > last)})
	}
	for _, p := range []struct {
		n   int
		sma string
		ema string
	}{{10, "sma10", "ema10"}, {20, "sma20", "ema20"}, {30, "sma30", "ema30"}, {50, "sma50", "ema50"}, {100, "sma100", "ema100"}, {200, "sma200", "ema200"}} {
		against(p.ema, ema(c, p.n))
		against(p.sma, sma(c, p.n))
	}
	mid := func(n int) []float64 { return middle(highest(h, n), lowest(l, n)) }
	conversion, base := mid(9), mid(26)
	conv, bas := at(conversion, 0), at(base, 0)
	// The cloud under a bar was drawn from the bars 25 before it.
	spanA, spanB := at(middle(conversion, base), 25), at(mid(52), 25)
	*averages = append(*averages, Vote{"ichimoku", number(bas), vote(
		spanA > spanB && bas > spanA && conv > bas && last > conv,
		spanA < spanB && bas < spanA && conv < bas && last < conv)})
	volume := func(x []float64) []float64 {
		return zip(sma(zip(x, v, func(x, v float64) float64 { return x * v }), 20), sma(v, 20), func(a, b float64) float64 {
			if b == 0 {
				return nan
			}
			return a / b
		})
	}
	against("vwma20", volume(c))
	against("hma9", wma(zip(wma(c, 4), wma(c, 9), func(a, b float64) float64 { return 2*a - b }), 3))

	oscillators := &r.Votes.Oscillators
	add := func(id string, value float64, buy, sell bool) {
		*oscillators = append(*oscillators, Vote{id, number(value), vote(buy, sell)})
	}
	trend := at(ema(c, 50), 0)
	up, down := last > trend, last < trend

	moves := change(c, 1)
	part := func(sign float64) []float64 {
		return wilder(zip(moves, moves, func(m, _ float64) float64 {
			if math.IsNaN(m) {
				return nan
			}
			return max(sign*m, 0)
		}), 14)
	}
	rsi := zip(part(1), part(-1), func(u, d float64) float64 {
		if u+d == 0 {
			return 100
		}
		return 100 * u / (u + d)
	})
	x, before := at(rsi, 0), at(rsi, 1)
	add("rsi", x, x < 30 && x > before, x > 70 && x < before)

	stochastic := func(x, h, l []float64) []float64 {
		top, floor := highest(h, 14), lowest(l, 14)
		return zip(minus(x, floor), minus(top, floor), func(a, b float64) float64 {
			if b == 0 {
				return nan
			}
			return 100 * a / b
		})
	}
	k := sma(stochastic(c, h, l), 3)
	kn, dn := at(k, 0), at(sma(k, 3), 0)
	add("stochastic", kn, kn < 20 && dn < 20 && kn > dn, kn > 80 && dn > 80 && kn < dn)

	typical := zip(middle(h, l), c, func(m, c float64) float64 { return (2*m + c) / 3 })
	cci := zip(minus(typical, sma(typical, 20)), meanDeviation(typical, 20), func(a, d float64) float64 { return a / (0.015 * d) })
	x, before = at(cci, 0), at(cci, 1)
	add("cci", x, x < -100 && x > before, x > 100 && x < before)

	plus, less, adx := directional(h, l, c)
	x, before = at(adx, 0), at(adx, 1)
	p, m := at(plus, 0), at(less, 0)
	add("adx", x, p > m && x > 20 && x > before, p < m && x > 20 && x < before)

	ao := minus(sma(middle(h, l), 5), sma(middle(h, l), 34))
	a0, a1, a2 := at(ao, 0), at(ao, 1), at(ao, 2)
	add("ao", a0, a0 > 0 && a1 <= 0 || a0 > 0 && a1 > 0 && a0 > a1 && a2 > a1, a0 < 0 && a1 >= 0 || a0 < 0 && a1 < 0 && a0 < a1 && a2 < a1)

	momentum := change(c, 10)
	x, before = at(momentum, 0), at(momentum, 1)
	add("momentum", x, x > before, x < before)

	macd := minus(ema(c, 12), ema(c, 26))
	x, signal := at(macd, 0), at(ema(macd, 9), 0)
	add("macd", x, x > signal, x < signal)

	k = sma(stochastic(rsi, rsi, rsi), 3)
	kn, dn = at(k, 0), at(sma(k, 3), 0)
	add("stochRsi", kn, down && kn < 20 && dn < 20 && kn > dn, up && kn > 80 && dn > 80 && kn < dn)

	williams := stochastic(c, h, l)
	x, before = at(williams, 0)-100, at(williams, 1)-100
	add("williams", x, x < -80 && x > before, x > -20 && x < before)

	e := ema(c, 13)
	bull, bear := minus(h, e), minus(l, e)
	b0, b1, s0, s1 := at(bull, 0), at(bull, 1), at(bear, 0), at(bear, 1)
	add("power", b0+s0, up && s0 < 0 && s0 > s1, down && b0 > 0 && b0 < b1)

	x = at(ultimate(h, l, c), 0)
	add("ultimate", x, x > 70, x < 30)

	r.Averages, r.Oscillators = mark(*averages), mark(*oscillators)
	r.Rating = (r.Averages + r.Oscillators) / 2
	return r
}

// directional are +DI, -DI and ADX, all over 14 bars.
func directional(h, l, c []float64) (plus, less, adx []float64) {
	n := len(c)
	up, down, span := make([]float64, n), make([]float64, n), make([]float64, n)
	for i := range c {
		if i == 0 {
			up[i], down[i], span[i] = nan, nan, nan
			continue
		}
		u, d := h[i]-h[i-1], l[i-1]-l[i]
		if u > d && u > 0 {
			up[i] = u
		}
		if d > u && d > 0 {
			down[i] = d
		}
		span[i] = max(h[i], c[i-1]) - min(l[i], c[i-1])
	}
	tr := wilder(span, 14)
	percent := func(a, b float64) float64 { return 100 * a / b }
	plus, less = zip(wilder(up, 14), tr, percent), zip(wilder(down, 14), tr, percent)
	adx = wilder(zip(plus, less, func(p, m float64) float64 { return 100 * math.Abs(p-m) / (p + m) }), 14)
	return plus, less, adx
}

// ultimate is the ultimate oscillator over 7, 14 and 28 bars.
func ultimate(h, l, c []float64) []float64 {
	n := len(c)
	pressure, span := make([]float64, n), make([]float64, n)
	for i := range c {
		if i == 0 {
			pressure[i], span[i] = nan, nan
			continue
		}
		low := min(l[i], c[i-1])
		pressure[i], span[i] = c[i]-low, max(h[i], c[i-1])-low
	}
	part := func(n int) []float64 { return ratio(sma(pressure, n), sma(span, n)) }
	a, b, d := part(7), part(14), part(28)
	out := make([]float64, n)
	for i := range out {
		out[i] = 100 * (4*a[i] + 2*b[i] + d[i]) / 7
	}
	return out
}
