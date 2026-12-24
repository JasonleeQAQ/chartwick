package profile

import (
	"errors"
	"math"

	"chartwick/internal/provider"
)

// PrintSpec are the options of a volume footprint, as those of the chart
// (web/src/chart/profile/footprint.ts, whose choices these are).
type PrintSpec struct {
	RowSize   float64 `json:"rowSize,omitempty"`   // 0 for a fifth of the usual range of a bar
	Imbalance float64 `json:"imbalance,omitempty"` // percent
	Stack     int     `json:"stack,omitempty"`     // rows
	ValueArea float64 `json:"valueArea,omitempty"` // percent
}

// Complete puts in what the chart takes where nothing is said, and is an error
// where something cannot be.
func (s *PrintSpec) Complete() error {
	if s.Imbalance == 0 {
		s.Imbalance = 300
	}
	if s.Stack == 0 {
		s.Stack = 3
	}
	if s.ValueArea == 0 {
		s.ValueArea = 70
	}
	if !(s.RowSize >= 0) || math.IsInf(s.RowSize, 0) || !(s.Imbalance >= 100 && s.Imbalance <= 10_000) ||
		s.Stack < 2 || s.Stack > 50 || !(s.ValueArea > 0 && s.ValueArea <= 100) {
		return errors.New("an option of the footprint is out of range")
	}
	return nil
}

// A Print is the volume footprint of one bar.
type Print struct {
	Bought, Sold  float64
	POC, VAH, VAL float64
	// Rows that outweigh their diagonal neighbour, and how many of them stand
	// in stacks.
	BuyImbalances, SellImbalances int
	BuyStacked, SellStacked       int
}

// AutoRow is the size of a row where none is said: for bars up to now.
func AutoRow(bars []provider.Bar, tick float64) float64 {
	const n = 14
	sum, atr := 0.0, 0.0
	for i, b := range bars {
		prev := b.O
		if i > 0 {
			prev = bars[i-1].C
		}
		tr := max(b.H, prev) - min(b.L, prev)
		if i < n {
			sum += tr
			atr = sum / float64(i+1)
		} else {
			atr = (atr*(n-1) + tr) / n
		}
	}
	return niceStep(atr*0.2, tick)
}

// Footprint is that of a bar made of the finer bars inside it, each of which
// says how much of it was bought. False where there is no volume.
func (s PrintSpec) Footprint(inside []provider.Bar) (Print, bool) {
	low, high := priceRange(inside)
	g, ok := gridOf(low, high, s.RowSize, 0)
	if !ok || !(s.RowSize > 0) {
		return Print{}, false
	}
	sum := make([]float64, g.count)
	up, down := make([]float64, g.count), make([]float64, g.count)
	total := 0.0
	for i := range inside {
		b := &inside[i]
		if !(b.V > 0) {
			continue
		}
		share := max(0, min(1, b.Buy/b.V))
		v, all := g.volumes(inside[i : i+1])
		total += all
		for k := range v {
			sum[k] += v[k]
			up[k] += float64(v[k] * share)
			down[k] += float64(v[k] * (1 - share))
		}
	}
	if !(total > 0) {
		return Print{}, false
	}
	var p Print
	for k := range up {
		p.Bought += up[k]
		p.Sold += down[k]
		sum[k] = up[k] + down[k]
	}
	poc := fullestRow(sum)
	lo, hi := valueArea(sum, poc, p.Bought+p.Sold, s.ValueArea)
	p.POC, p.VAH, p.VAL = g.edge(float64(poc)+0.5), g.edge(float64(hi+1)), g.edge(float64(lo))
	over := func(a, b float64) bool { return a > 0 && a > float64(b*(s.Imbalance/100)) }
	count := func(is func(i int) bool) (n, stacked int) {
		run := 0
		for i := 0; i <= g.count; i++ {
			if i < g.count && is(i) {
				run++
				n++
				continue
			}
			if run >= s.Stack {
				stacked += run
			}
			run = 0
		}
		return n, stacked
	}
	p.BuyImbalances, p.BuyStacked = count(func(i int) bool { return i > 0 && over(up[i], down[i-1]) })
	p.SellImbalances, p.SellStacked = count(func(i int) bool { return i < g.count-1 && over(down[i], up[i+1]) })
	return p, true
}
