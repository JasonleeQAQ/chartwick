package alerts

import (
	"time"

	"candle/market"

	"chartwick/internal/indicators"
	"chartwick/internal/provider"
)

const dayMs = 86_400_000

// barOpen is when the bar holding time t (Unix ms) opened, for alerts judged
// on quotes: it only tells bars apart, so weeks begin on Mondays and months on
// the first whatever the source says.
func barOpen(symbol, interval string, t int64) int64 {
	size, _ := provider.SplitInterval(interval)
	iv, ok := market.ParseInterval(size)
	if !ok {
		return t - t%60_000
	}
	day := t - t%dayMs
	if start := provider.DayStart(symbol, interval); start != nil {
		day = start(t)
	}
	if iv.Intraday() {
		ms := iv.Ms()
		n := (t - day) / ms
		if (t-day)%ms < 0 {
			n--
		}
		return day + n*ms
	}
	// Noon keeps the date clear of where the session begins.
	d := time.UnixMilli(day + dayMs/2).UTC()
	days := int(d.Unix() / 86_400)
	switch iv.Unit {
	case 'd':
		days -= days % iv.N
	case 'w':
		week := (days + 3) / 7
		days = (week-week%iv.N)*7 - 3
	case 'M':
		month := d.Year()*12 + int(d.Month()) - 1
		month -= month % iv.N
		return time.Date(month/12, time.Month(month%12+1), 1, 0, 0, 0, 0, time.UTC).UnixMilli()
	}
	return int64(days) * dayMs
}

// BarEnd is when the bar opening at t is complete though no newer one may
// follow for a long time: at the end of its session if that comes first.
func BarEnd(symbol, interval string, t int64) int64 { return indicators.BarEnd(symbol, interval, t) }

// sameBar is whether two opens name one bar: sources disagree on where a day
// begins, and one may stand in for the other.
func sameBar(a, b, size int64) bool {
	d := a - b
	return max(d, -d)*2 < size
}
