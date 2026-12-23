package stats

import (
	"math"

	"chartwick/internal/provider"
)

// strength is the relative strength index of n bars.
func strength(c []float64, n int) []float64 {
	moves := change(c, 1)
	part := func(sign float64) []float64 {
		return wilder(zip(moves, moves, func(m, _ float64) float64 {
			if math.IsNaN(m) {
				return nan
			}
			return max(sign*m, 0)
		}), n)
	}
	return zip(part(1), part(-1), func(u, d float64) float64 {
		if u+d == 0 {
			return 100
		}
		return 100 * u / (u + d)
	})
}

// Lines are the figures that Line has the past of; those that are true are of
// a number of bars that is chosen.
var Lines = map[string]bool{"price": false, "macd": false, "macdSignal": false, "sma": true, "ema": true, "rsi": true}

// Line is the last k values of a line of Lines over bars, oldest first, NaN
// where there are too few bars. k is at most 64.
func Line(bars []provider.Bar, id string, n, k int) []float64 {
	c := make([]float64, len(bars))
	for i, b := range bars {
		c[i] = b.C
	}
	line := c
	switch id {
	case "sma":
		line = sma(c, n)
	case "ema":
		line = ema(c, n)
	case "rsi":
		line = strength(c, n)
	case "macd", "macdSignal":
		line = minus(ema(c, 12), ema(c, 26))
		if id == "macdSignal" {
			line = ema(line, 9)
		}
	}
	out := make([]float64, k)
	for i := range out {
		out[i] = at(line, k-1-i)
	}
	return out
}
