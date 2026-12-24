package bars

import (
	"cmp"
	"math"
	"slices"

	"chartwick/internal/provider"
)

// keepTrades puts into bars the opens, highs and lows of known ones of the same
// time, and says whether that changed any. A source may have only the last
// sessions as they were traded, and make the older bars of the closes of their
// minutes (upstream/work/market/backup_trades.go): what was right while it was
// new would go wrong days after it closed. Such a bar has the close and the
// volume of the right one, and no higher high and no lower low. One that differs
// otherwise is another source's or a correction, and stays.
func keepTrades(bars, known []provider.Bar) bool {
	changed := false
	for i := range bars {
		b := &bars[i]
		n, ok := slices.BinarySearchFunc(known, b.T, func(x provider.Bar, t int64) int { return cmp.Compare(x.T, t) })
		if !ok {
			continue
		}
		a := known[n]
		if !(a.C > 0) || !(a.V > 0) || !(b.C > 0) {
			continue
		}
		r := b.C / a.C // a dividend or a split since
		if math.Abs(r-1) < leastMove {
			r = 1
		}
		if v := b.V / a.V; math.Abs(v-1) > 0.002 && math.Abs(v*r-1) > 0.002 {
			continue
		}
		h, l := a.H*r, a.L*r
		if h < b.H*(1-1e-4) || l > b.L*(1+1e-4) {
			continue
		}
		was := *b
		b.O, b.H, b.L = a.O*r, max(h, b.H), min(l, b.L)
		changed = changed || *b != was
	}
	return changed
}

// keepOpens does the same for the opens of a future's days. The source tells the
// open of the day that goes on with its price; in its list of days it may be the
// close of the day before instead (upstream/work/market/backup_days.go, opens).
// One in known that is not such a close, nor at the edge of its day, where one that
// was outside is put, is right.
func keepOpens(bars, known []provider.Bar) {
	for i := range bars {
		b := &bars[i]
		n, ok := slices.BinarySearchFunc(known, b.T, func(x provider.Bar, t int64) int { return cmp.Compare(x.T, t) })
		if !ok || n == 0 {
			continue
		}
		a := known[n]
		same := func(x, y float64) bool { return math.Abs(x-y) <= 1e-6*math.Abs(y) }
		if same(a.H, b.H) && same(a.L, b.L) && !same(a.O, known[n-1].C) && a.O > b.L && a.O < b.H {
			b.O = a.O
		}
	}
}
