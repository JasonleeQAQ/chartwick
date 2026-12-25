package bars

import (
	"cmp"
	"math"
	"slices"
	"time"

	venues "candle/market"

	"chartwick/internal/provider"
)

const (
	// recheck is how long live bars alone keep a series up to date.
	recheck = time.Hour
	// dayGap is what lies between the sessions of a market at least.
	dayGap = 4 * 3_600_000
)

// rebased is whether the source gives the bars there are at other prices than
// before: a dividend or a split since has moved all of them. Such bars cannot
// be joined, there would be a jump that never happened. A correction or another
// source moves this price or that, not every one the same way.
func rebased(old, got []provider.Bar) bool {
	if len(old) == 0 {
		return false
	}
	m := movedBy(old[:len(old)-1], got) // the last was still being made
	return m.shares() != 1 || m.bars >= 2 && (m.low > leastMove && m.high < 1.5*m.low || m.high < -leastMove && m.low > 1.5*m.high)
}

// leastMove is less than any dividend is of a price, and more than what is lost
// in rounding.
const leastMove = 5e-5

// A move is how the first bars two runs share, three at most, differ. For the
// volumes others may have to do: before the open there are hardly any.
type move struct {
	bars                  int
	low, high             float64 // the least and the most of new/old-1
	lowStep, highStep, at float64 // of new-old, and a price of the old ones
	volumes               int
	fewer, more           float64 // the least and the most of new/old volume, of the first three that are large enough to tell
}

// shares is how many of today's shares one of the old was, 1 nearly always: a
// split changes all volumes the same way. Another source changes each a little.
func (m move) shares() float64 {
	if m.volumes < 3 || m.more > 1.002*m.fewer || m.fewer > 0.9 && m.more < 1.1 {
		return 1
	}
	return (m.fewer + m.more) / 2
}

func movedBy(old, got []provider.Bar) move {
	inf := math.Inf(1)
	m := move{low: inf, high: -inf, lowStep: inf, highStep: -inf, fewer: inf, more: -inf}
	for _, b := range got {
		i, ok := slices.BinarySearchFunc(old, b.T, func(x provider.Bar, t int64) int { return cmp.Compare(x.T, t) })
		if !ok {
			continue
		}
		a := old[i]
		if m.volumes < 3 && a.V >= 1000 && b.V >= 1000 {
			m.volumes, m.fewer, m.more = m.volumes+1, min(m.fewer, b.V/a.V), max(m.more, b.V/a.V)
		}
		if m.bars == 3 {
			if m.volumes == 3 {
				break
			}
			continue
		}
		for _, p := range [][2]float64{{a.O, b.O}, {a.H, b.H}, {a.L, b.L}, {a.C, b.C}} {
			if !(p[0] > 0) || !(p[1] > 0) {
				return move{}
			}
			r, d := p[1]/p[0]-1, p[1]-p[0]
			m.low, m.high, m.lowStep, m.highStep = min(m.low, r), max(m.high, r), min(m.lowStep, d), max(m.highStep, d)
			m.at = p[0]
		}
		m.bars++
	}
	return m
}

// moved are the bars of old from before got's first, moved as those they share
// were: by a ratio, or by a sum as one of the sources adjusts for dividends. A
// split changes the volumes too. An index of symbol has neither: another source counts
// its volumes in another way, and its prices stay as they are.
func moved(symbol string, old, got []provider.Bar) []provider.Bar {
	m := movedBy(old, got)
	if len(got) == 0 || m.bars < 2 {
		return nil
	}
	n, _ := slices.BinarySearchFunc(old, got[0].T, func(x provider.Bar, t int64) int { return cmp.Compare(x.T, t) })
	r, d := 1+(m.low+m.high)/2, 0.0
	if m.highStep-m.lowStep < (m.high-m.low)*m.at {
		r, d = 1, (m.lowStep+m.highStep)/2
	}
	if in, ok := venues.InstrumentOf(symbol); ok && in.Index {
		r, d = 1, 0
	}
	out, shares := slices.Clone(old[:n]), m.shares()
	for i := range out {
		b := &out[i]
		if shares != 1 {
			b.V = math.Round(b.V * shares)
		}
		b.O, b.H, b.L, b.C = b.O*r+d, b.H*r+d, b.L*r+d, b.C*r+d
		if !(b.L > 0) {
			return nil
		}
	}
	return out
}

func refreshTTL(interval string) time.Duration {
	ms := provider.IntervalMs(interval)
	switch {
	case ms <= 0:
		return 15 * time.Second
	case ms <= 60_000:
		return 5 * time.Second
	case ms < 86_400_000:
		return 15 * time.Second
	default:
		return 60 * time.Second
	}
}

// estimateDeltaLimit is how many bars to ask for to catch up elapsedMs.
func estimateDeltaLimit(interval string, elapsedMs int64) int {
	ivMs := provider.IntervalMs(interval)
	if ivMs <= 0 || elapsedMs <= 0 {
		return 20
	}
	return int(max(20, min(elapsedMs/ivMs+10, 5000)))
}

func sortAndDedupe(in []provider.Bar) []provider.Bar {
	if len(in) == 0 {
		return nil
	}
	out := slices.Clone(in)
	slices.SortStableFunc(out, func(a, b provider.Bar) int { return cmp.Compare(a.T, b.T) })
	k := 0
	for i := range out {
		if k > 0 && out[k-1].T == out[i].T {
			out[k-1] = out[i] // newer overwrites
		} else {
			out[k] = out[i]
			k++
		}
	}
	return out[:k]
}

// withoutLeftOut is old without those of its newest two days, or longer bars,
// that got leaves out between bars of its own: they were kept while they were
// being made, and the source does not say what became of them.
func withoutLeftOut(old, got []provider.Bar, interval string) []provider.Bar {
	if len(got) == 0 || provider.IntervalMs(interval) < 86_400_000 {
		return old
	}
	newest := old[max(len(old)-2, 0):]
	kept := slices.DeleteFunc(slices.Clone(newest), func(b provider.Bar) bool {
		_, there := slices.BinarySearchFunc(got, b.T, func(x provider.Bar, t int64) int { return cmp.Compare(x.T, t) })
		return !there && got[0].T < b.T && b.T < got[len(got)-1].T
	})
	return append(slices.Clone(old[:len(old)-len(newest)]), kept...)
}

// mergeBars combines a and b sorted by T; when timestamps match, b wins.
func mergeBars(a, b []provider.Bar) []provider.Bar {
	if len(a) == 0 {
		return sortAndDedupe(b)
	}
	if len(b) == 0 {
		return slices.Clone(a)
	}
	combined := make([]provider.Bar, 0, len(a)+len(b))
	combined = append(combined, a...)
	combined = append(combined, b...)
	return sortAndDedupe(combined)
}
