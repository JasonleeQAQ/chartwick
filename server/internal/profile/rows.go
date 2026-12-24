// Package profile works out the levels of volume and market profiles from bars:
// the point of control, the value area, single prints, poor highs and lows. The
// chart does the same in web/src/chart/profile; testdata/levels.json, which both
// sides are tested with, keeps them together. The choices are explained there.
package profile

import (
	"math"

	"chartwick/internal/provider"
)

const mostRows = 1000

// grid is count rows of step from low up.
type grid struct {
	low, step float64
	count     int
}

// jsRound is Math.round: halves go up.
func jsRound(v float64) float64 {
	f := math.Floor(v)
	if v-f >= 0.5 {
		return f + 1
	}
	return f
}

// round takes the noise of binary fractions off prices.
func round(v float64) float64 { return jsRound(v*1e10) / 1e10 }

// niceStep is the next larger "round" size that is a whole number of ticks.
func niceStep(raw, tick float64) float64 {
	if !(raw > tick) {
		return tick
	}
	base := math.Pow(10, math.Floor(math.Log10(raw)))
	for _, n := range []float64{1, 2, 2.5, 5, 10} {
		v := n * base
		ticks := jsRound(v / tick)
		if v >= raw*(1-1e-9) && math.Abs(float64(ticks*tick)-v) < tick*1e-6 {
			return round(ticks * tick)
		}
	}
	return round(math.Ceil(raw/tick-1e-9) * tick)
}

func priceRange(bars []provider.Bar) (low, high float64) {
	low, high = math.Inf(1), math.Inf(-1)
	for _, b := range bars {
		low, high = min(low, b.L), max(high, b.H)
	}
	return low, high
}

// gridOf are rows of size, or as many as rows says where size is 0.
func gridOf(low, high, size float64, rows int) (grid, bool) {
	if math.IsInf(low, 0) || math.IsInf(high, 0) || !(high >= low) {
		return grid{}, false
	}
	if size > 0 {
		step := size * max(1, math.Ceil((high-low)/size/mostRows))
		first := math.Floor(low/step + 1e-9)
		return grid{round(first * step), step, max(1, int(math.Ceil(high/step-1e-9)-first))}, true
	}
	if high == low { // a single price still gets a row
		return grid{low, max(math.Abs(low)*1e-6, 1e-9), 1}, true
	}
	n := max(1, min(mostRows, rows))
	return grid{low, (high - low) / float64(n), n}, true
}

func (g grid) edge(i float64) float64 { return round(g.low + float64(i*g.step)) }

// span are the first and the last row a bar touches. A price on the border
// between two rows belongs to the upper, unless the bar comes from below.
func (g grid) span(b provider.Bar) (first, last int) {
	clamp := func(v float64) int { return max(0, min(g.count-1, int(v))) }
	first = clamp(math.Floor((b.L-g.low)/g.step + 1e-9))
	return first, max(first, clamp(math.Ceil((b.H-g.low)/g.step-1e-9)-1))
}

// fullestRow is the nearest to the middle among equals, then the upper.
func fullestRow(v []float64) int {
	mid, best := float64(len(v)-1)/2, 0
	for i := 1; i < len(v); i++ {
		if v[i] > v[best] || v[i] == v[best] && math.Abs(float64(i)-mid) <= math.Abs(float64(best)-mid) {
			best = i
		}
	}
	return best
}

// valueArea grows from the row poc towards the fuller neighbour until it holds
// percent of total; equal ones: the nearer to poc, then the upper.
func valueArea(v []float64, poc int, total, percent float64) (lo, hi int) {
	want := total * max(0, min(100, percent)) / 100
	lo, hi = poc, poc
	for sum := v[poc]; sum < want-float64(total*1e-12) && (lo > 0 || hi < len(v)-1); {
		above, below := -1.0, -1.0
		if hi < len(v)-1 {
			above = v[hi+1]
		}
		if lo > 0 {
			below = v[lo-1]
		}
		if above > below || above == below && hi-poc <= poc-lo {
			hi++
			sum += above
		} else {
			lo--
			sum += below
		}
	}
	return lo, hi
}

// volumes spreads the volume of each bar evenly over its low to high.
func (g grid) volumes(bars []provider.Bar) (sum []float64, total float64) {
	sum = make([]float64, g.count)
	for _, b := range bars {
		if !(b.V > 0) {
			continue
		}
		total += b.V
		first, last := g.span(b)
		if first == last {
			sum[first] += b.V
			continue
		}
		per, rest := b.V/(b.H-b.L), b.V
		for i := first; i < last; i++ {
			from := b.L
			if i > first {
				from = g.low + float64(float64(i)*g.step)
			}
			v := min(rest, float64((g.low+float64(float64(i+1)*g.step)-from)*per))
			sum[i] += v
			rest -= v
		}
		sum[last] += rest
	}
	return sum, total
}

// levels are the point of control and the value area of filled rows.
func (g grid) levels(sum []float64, total, percent float64) Levels {
	poc := fullestRow(sum)
	lo, hi := valueArea(sum, poc, total, percent)
	return Levels{POC: g.edge(float64(poc) + 0.5), VAH: g.edge(float64(hi + 1)), VAL: g.edge(float64(lo))}
}
