package provider

import (
	"math"
	"slices"
	"time"

	"candle/market"
)

// A change is where bars shorter than a day go over to the next month: those
// before at are of the month before. With within, the one at at has both: it
// opened in the one month and closed in the other.
type change struct {
	at     int64
	within bool
}

// around are the times between which bars shorter than a day may go over to the
// month of r: the evening its day's session begins, and the evening after it.
// The days of a source tell the new month from r.Day on; its minutes follow
// when they like: Sina's of 14 December 2026 went over at 16:45 (NQ) and at
// 18:00 (ES), those of the second month, put together here, the evening before.
func around(r market.Roll) (from, to int64) {
	d := time.UnixMilli(r.Day).In(newYork)
	at := func(day, hour int) int64 {
		return time.Date(d.Year(), d.Month(), day, hour, 0, 0, 0, newYork).UnixMilli()
	}
	return at(d.Day()-1, 18), at(d.Day(), 19)
}

// changeOf finds the jump of r in bars of size ms. It looks only where the
// session begins and ends, for in between the price itself may move by as much:
// NQ's first quarter of an hour on 14 December 2026 did. A gap that is hardly more than the
// price moves anyway cannot be told from it: then the day's close, 17:00, is
// taken, which is off by a few bars at most and by no more than that gap.
func changeOf(bars []Bar, r market.Roll, size int64) change {
	from, to := around(r)
	hour := time.Hour.Milliseconds()
	edge := func(from1, to1 int64) bool { // whether a stretch of time touches the first hour, or 16:00 to 19:00
		return from1 <= from+hour && to1 >= from || from1 <= to && to1 >= to-3*hour
	}
	var moves []float64
	best, off := change{at: to - 2*hour}, math.Abs(r.Gap)/4
	for i, b := range bars {
		if b.T < from || b.T > to {
			continue
		}
		moves = append(moves, math.Abs(b.C-b.O))
		if d := math.Abs(b.C - b.O - r.Gap); d < off && edge(b.T, b.T+size-1) {
			best, off = change{b.T, true}, d
		}
		if i > 0 && edge(b.T, b.T) {
			if d := math.Abs(b.O - bars[i-1].C - r.Gap); d < off {
				best, off = change{b.T, false}, d
			}
		}
	}
	if len(moves) > 0 {
		slices.Sort(moves)
		if math.Abs(r.Gap) >= 6*moves[len(moves)/2] {
			return best
		}
	}
	return change{at: to - 2*hour}
}

// backMinutes moves bars of size ms, less than a day, by the gaps of the rolls
// after them. A roll counts once its evening is over: until then the live bars
// may still be of the month before, and all bars are on its prices. more has
// bars up to a time, for a page that shows only a part of such a day.
func backMinutes(bars []Bar, known []market.Roll, size, end int64, now time.Time, more func(end int64, limit int) ([]Bar, error)) []Bar {
	raw := slices.Clone(bars)
	first, last := raw[0].T, raw[len(raw)-1].T
	for _, r := range known {
		from, to := around(r)
		if r.Gap == 0 || now.UnixMilli() <= to || first > to {
			continue
		}
		c := change{at: math.MaxInt64}
		if last >= from {
			look := raw
			if first >= from || end > 0 && last < to {
				if got, err := more(to, int((to-from)/size)+10); err == nil && len(got) > 0 {
					look = got
				}
			}
			c = changeOf(look, r, size)
		}
		for i, b := range bars {
			switch {
			case b.T < c.at:
				bars[i] = moved(b, r.Gap)
			case b.T == c.at && c.within:
				bars[i] = halfMoved(b, r.Gap)
			}
		}
	}
	return bars
}

// halfMoved is a bar that opened before a jump of by and closed after it. The
// end of it on the side the price came from is of the month before.
func halfMoved(b Bar, by float64) Bar {
	b.O += by
	if by > 0 {
		b.L += by
	} else {
		b.H += by
	}
	b.H, b.L = max(b.H, b.O, b.C), min(b.L, b.O, b.C)
	return b
}
