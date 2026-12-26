package bars

import (
	"cmp"
	"math"
	"slices"
	"time"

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

// A keeping says which known bars keepRanges may prefer.
type keeping struct {
	size int64
	from int64   // none that begins then or later (provider.Doubted),
	mins []int64 // nor one that has one of these minutes
	// Of those from today on none with another open than the source's, and of those
	// before only one that was right as far as can be told: of the first over, which
	// had ended when they were last asked for, at asked, and that after the prices of
	// their session were known to be its own, and within its range (provider.SessionSeen).
	today int64
	over  int
	asked int64
	seen  func(t int64) (from int64, high, low float64)
}

// right is whether the nth known bar, a, of a day before today, is.
func (k keeping) right(n int, a provider.Bar) bool {
	if a.T >= k.today || n >= k.over {
		return false
	}
	from, high, low := k.seen(a.T)
	return from > 0 && k.asked >= from && a.H <= high*(1+1e-6) && a.L >= low*(1-1e-6)
}

// keepRanges puts into the bars of an index, whose sources have one price a minute,
// the highs and lows of known ones: those may have the prices between, as they were
// seen while they were new. Open and close are always the source's. A known bar
// counts only with the same close, and in the session of today only with the same
// open: with another one its range may be made of a wrong open that was put right.
// The days before come from another source, whose bars open with the last price of
// their first minute, and so never where the known ones do: there the open says
// nothing, and the known bar must be right. Volumes say nothing here: the sources
// count them differently.
func keepRanges(bars, known []provider.Bar, k keeping) bool {
	changed := false
	for i := range bars {
		b := &bars[i]
		n, ok := slices.BinarySearchFunc(known, b.T, func(x provider.Bar, t int64) int { return cmp.Compare(x.T, t) })
		if !ok {
			continue
		}
		a := known[n]
		if !(a.C > 0) || !(a.L > 0) || !(b.C > 0) || math.Abs(b.C/a.C-1) > sameClose || a.H <= b.H && a.L >= b.L {
			continue
		}
		if m, _ := slices.BinarySearch(k.mins, b.T); b.T >= k.from || m < len(k.mins) && k.mins[m] < b.T+k.size {
			continue
		}
		if math.Abs(a.O-b.O) > 1e-6*b.O && !k.right(n, a) {
			continue
		}
		b.H, b.L = max(a.H, b.H), min(a.L, b.L)
		changed = true
	}
	return changed
}

// keepSeen is keepRanges for the bars of k, whose known ones were last asked for at
// asked, when the first over had ended; it does nothing for those that are no index's,
// or with the ranges switched off.
func (s *Store) keepSeen(k cacheKey, bars, known []provider.Bar, over int, asked time.Time) bool {
	if s.noRanges || !intradayOnePrice(k) {
		return false
	}
	loc, err := time.LoadLocation(provider.ZoneOf(k.symbol))
	if err != nil {
		return false
	}
	d := s.now().In(loc)
	r := keeping{size: provider.IntervalMs(k.interval), over: over, asked: asked.UnixMilli(), today: time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, loc).UnixMilli()}
	r.from, r.mins = provider.Doubted(s.prov, k.symbol)
	r.seen = func(t int64) (int64, float64, float64) { return provider.SessionSeen(s.prov, k.symbol, t) }
	return keepRanges(bars, known, r)
}

// withoutRanges takes the ranges noted out of the minutes of an index: at the
// source they go from one price to the next.
func withoutRanges(mins, noted []provider.Bar) {
	for _, r := range noted {
		if n, ok := slices.BinarySearchFunc(mins, r.T, func(x provider.Bar, t int64) int { return cmp.Compare(x.T, t) }); ok {
			b := &mins[n]
			b.H, b.L = max(b.O, b.C), min(b.O, b.C)
		}
	}
}

// narrowed takes them out of longer bars; made are those of such minutes.
func narrowed(bars, made, noted []provider.Bar, size int64) bool {
	changed := false
	for _, m := range made {
		first, _ := slices.BinarySearchFunc(noted, m.T, func(x provider.Bar, t int64) int { return cmp.Compare(x.T, t) })
		n, ok := slices.BinarySearchFunc(bars, m.T, func(x provider.Bar, t int64) int { return cmp.Compare(x.T, t) })
		if !ok || first == len(noted) || noted[first].T >= m.T+size {
			continue
		}
		b := &bars[n]
		if !(b.C > 0) || math.Abs(m.C/b.C-1) > sameClose {
			continue
		}
		h, l := max(min(b.H, m.H), b.O, b.C), min(max(b.L, m.L), b.O, b.C)
		changed = changed || h != b.H || l != b.L
		b.H, b.L = h, l
	}
	return changed
}

// OnePrice is whether the bars of a series are made of one price a minute, and
// from when on the prices between were seen, Unix ms, 0 never.
func (s *Store) OnePrice(symbol, interval string) (bool, int64) {
	return provider.RangesOf(s.prov, symbol, interval)
}

// sameClose is how far apart two sources' closes of a bar of an index may be.
const sameClose = 3e-4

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
