package market

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"time"
)

// Of many US shares, most of those listed since 2020, Sina makes the longer
// bars out of the last price of each minute: the open is the price a minute
// after the open, the high and the low are those of the minutes' closes. So are
// all its bars of 5 minutes to an hour that reach beyond the first hour of a day,
// or, since 2 November 2026, beyond some minutes before its end: that is every
// first hour, and of the shorter ones the last before 10:30 on some days. Its
// bars of a minute and of a day are made of the trades, and closes and volumes
// are right in all of them (docs/DATA-SOURCES.md).

const firstHour = int64(3_600_000)

var firstHoursWrong = time.Date(2026, 11, 2, 0, 0, 0, 0, newYork).UnixMilli()

// ofTrades are bars of so many minutes with the opens, highs and lows of the
// trades as far as Sina has them: all of the last sessions, of which there are
// minutes, and the first hour of a day for as long as there are shorter bars.
// Of one before that only the open is known, which is the day's.
//
// Where Sina's own are of closes, from is the first that is sure, else 0.
func (b Backup) ofTrades(ctx context.Context, m backupMarket, bars []Bar, minutes int) (out []Bar, from int64) {
	size := int64(minutes) * 60_000
	bars = slices.Clone(bars)
	b.firstHours(ctx, m, bars, minutes)
	ones, err := kept(b, "minutes "+m.id+" 1", onesAge(b.time()), func() ([]Bar, error) { return b.sinaRawMinutes(ctx, m, 1) })
	if err == nil {
		from = withTrades(bars, ones, size)
	}
	return bars, from
}

// firstHours puts the trades of the first hour of each day since 2 November into
// bars, from shorter ones: each has them up to its last before that moment, so the
// shortest there is of a day says most, and none says too much. Today's hour is not
// waited for: there are minutes of it.
func (b Backup) firstHours(ctx context.Context, m backupMarket, bars []Bar, minutes int) {
	var lists [][]Bar
	reach := b.time().UnixMilli()
	for _, n := range []int{5, 15, 30} {
		if n >= minutes || reach <= firstHoursWrong {
			break
		}
		list, err := kept(b, fmt.Sprintf("minutes %s %d", m.id, n), opensAge, func() ([]Bar, error) { return b.sinaRawMinutes(ctx, m, n) })
		if err == nil && len(list) > 0 {
			lists, reach = append(lists, list), min(reach, list[0].T)
		}
	}
	for _, list := range slices.Backward(lists) { // the open is that of the shortest, the last
		withTrades(bars, slices.DeleteFunc(slices.Clone(list), func(x Bar) bool {
			open, _, ok := USSessionOf(x.T)
			return !ok || x.T >= open+firstHour
		}), int64(minutes)*60_000)
	}
	if before := between(bars, firstHoursWrong, reach); minutes == 60 && len(lists) > 0 && len(before) > 0 {
		if days, err := b.rawDays(ctx, m); err == nil {
			openOfDays(before, days)
		}
	}
}

// onesAge is how old the minutes under longer bars may be: they matter when a
// bar ends, after the last multiple of five minutes.
func onesAge(now time.Time) time.Duration {
	return min(max(now.Sub(now.Truncate(5*time.Minute)), minutesAge), histAge)
}

// withTrades puts the opens, highs and lows of shorter bars, which are made of
// trades, into those of size ms they are part of. A bar whose first minutes may
// be missing is left as it is, and so is one of other prices. When most of them
// were made of something else, it gives the time of the first that is right now.
func withTrades(bars, short []Bar, size int64) (from int64) {
	var made []Bar
	for _, x := range short {
		open, _, ok := USSessionOf(x.T)
		if !ok || x.T < open {
			continue
		}
		t := open + (x.T-open)/size*size
		if n := len(made); n > 0 && made[n-1].T == t {
			made[n-1] = joinBar(made[n-1], x)
			continue
		}
		if x.T = t; len(made) > 0 || t >= short[0].T {
			made = append(made, x)
		}
	}
	compared, differ := 0, 0
	for _, x := range made {
		i, ok := slices.BinarySearchFunc(bars, x.T, func(b Bar, t int64) int { return cmp.Compare(b.T, t) })
		if !ok || !within(x.C, bars[i].C, 0.005) {
			continue
		}
		b := &bars[i]
		if open, _, _ := USSessionOf(x.T); x.V == b.V && x.T >= open+firstHour {
			compared++
			if !within(x.O, b.O, 1e-4) || !within(x.H, b.H, 1e-4) || !within(x.L, b.L, 1e-4) {
				differ++
			}
		}
		if x.V > b.V { // the minutes are the newer
			b.C, b.V = x.C, x.V
		}
		b.O, b.H, b.L = x.O, max(b.H, x.H), min(b.L, x.L)
	}
	if compared >= 3 && 2*differ > compared {
		return made[0].T
	}
	return 0
}

// between is the part of bars from one time to before another.
func between(bars []Bar, from, to int64) []Bar {
	at := func(t int64) int {
		n, _ := slices.BinarySearchFunc(bars, t, func(b Bar, t int64) int { return cmp.Compare(b.T, t) })
		return n
	}
	return bars[at(from):max(at(from), at(to))]
}

// openOfDays gives the first bar of each day the open of the day.
func openOfDays(bars, days []Bar) {
	for i := range bars {
		b := &bars[i]
		if open, _, ok := USSessionOf(b.T); !ok || b.T != open {
			continue
		}
		at := midnight(time.UnixMilli(b.T), newYork)
		n, ok := slices.BinarySearchFunc(days, at, func(d Bar, t int64) int { return cmp.Compare(d.T, t) })
		if !ok {
			continue
		}
		if d := days[n]; d.O > 0 && b.C >= d.L*0.999 && b.C <= d.H*1.001 { // of the same prices
			b.O, b.H, b.L = d.O, max(b.H, d.O), min(b.L, d.O)
		}
	}
}

// within is whether a and b are of one price but for a part.
func within(a, b, part float64) bool { return b > 0 && a/b-1 < part && 1-a/b < part }
