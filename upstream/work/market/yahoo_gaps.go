package market

import (
	"cmp"
	"context"
	"math"
	"slices"
	"sync"
	"time"
)

// Yahoo at times lists a day that is over without its prices, for hours: on
// 23 December 2026 that of the 22nd, of US stocks and indices alike. Left out
// without a word, the close of the day before stands for it wherever the last
// close is looked up. Such a day of the last week is asked of the backup, and
// left out only when that does not have it either.

const (
	gapsBack    = 8 * 86400 // how old, in seconds, a day without prices may be to be asked for
	gapsMost    = 8         // of one answer
	gapFilled   = time.Hour
	gapUnfilled = 10 * time.Minute
	gapWait     = 8 * time.Second
)

type gapKey struct {
	symbol     string
	day        int64
	splitsOnly bool
}

type gapFill struct {
	bar Bar // of no price when the backup did not have the day
	at  time.Time
}

// yahooGaps are the days the backup was asked for, shared by copies of a Yahoo.
type yahooGaps struct {
	mu   sync.Mutex
	days map[gapKey]gapFill
}

func (g *yahooGaps) get(k gapKey) (gapFill, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	f, ok := g.days[k]
	age := gapUnfilled
	if f.bar.C > 0 {
		age = gapFilled
	}
	return f, ok && time.Since(f.at) < age
}

func (g *yahooGaps) put(k gapKey, b Bar) {
	g.mu.Lock()
	defer g.mu.Unlock()
	for old, f := range g.days {
		if time.Since(f.at) >= gapFilled {
			delete(g.days, old)
		}
	}
	g.days[k] = gapFill{bar: b, at: time.Now()}
}

// withGap is missing with the day opening at t: one for each day, the newest
// gapsMost, however many rows without prices an answer has.
func withGap(missing []int64, t int64) []int64 {
	const apart = 20 * 3_600_000 // days are 23 hours apart when the clocks change
	if n := len(missing); n > 0 && t-missing[n-1] < apart {
		return missing
	}
	if len(missing) == gapsMost {
		missing = slices.Delete(missing, 0, 1)
	}
	return append(missing, t)
}

// filled are bars, days oldest first, with those of missing the backup has.
func (y Yahoo) filled(ctx context.Context, in Instrument, bars []Bar, missing []int64, zone string) []Bar {
	if len(missing) == 0 || y.gaps == nil || y.Backup == nil || !y.Backup.Has(in.ID) {
		return bars
	}
	loc, err := time.LoadLocation(zone)
	if err != nil || zone == "" {
		loc = newYork
	}
	var days []Bar // the backup's, asked for once at most
	asked := false
	for _, t := range missing {
		i, there := slices.BinarySearchFunc(bars, t, func(b Bar, t int64) int { return cmp.Compare(b.T, t) })
		if there || i == 0 {
			continue
		}
		key := gapKey{in.ID, t, y.SplitsOnly}
		f, ok := y.gaps.get(key)
		if !ok {
			if !asked {
				asked = true
				wait, stop := context.WithTimeout(ctx, gapWait)
				days, _ = y.Backup.Klines(wait, in.ID, "1d", 0, 12)
				stop()
			}
			if ctx.Err() != nil {
				return bars
			}
			f.bar = dayBetween(days, bars[i-1], t, loc)
			y.gaps.put(key, f.bar)
		}
		if f.bar.C > 0 {
			bars = slices.Insert(bars, i, f.bar)
		}
	}
	return bars
}

// dayBetween is the bar of the day opening at t out of another source's days,
// if that source has the day before it at the price of before, too: else its
// prices are on another basis, and none is better than a wrong one.
func dayBetween(days []Bar, before Bar, t int64, loc *time.Location) Bar {
	// Days open at midnight, at the open, or for a future the evening before:
	// twelve hours on, each is on its day.
	on := func(t int64) int64 { return midnight(time.UnixMilli(t+12*3_600_000), loc) }
	for i, b := range days {
		if on(b.T) != on(t) {
			continue
		}
		if i == 0 || on(days[i-1].T) != on(before.T) || !(math.Abs(days[i-1].C/before.C-1) < 0.01) ||
			!(b.O > 0 && b.H > 0 && b.L > 0 && b.C > 0) {
			break
		}
		b.T = t
		if r := days[i-1].V / before.V; !(r > 0.85 && r < 1.2) {
			b.V = 0 // counted in another way: Naver's of the S&P 500 is six tenths of Yahoo's
		}
		return b
	}
	return Bar{}
}
