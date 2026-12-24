package market

import (
	"strings"
	"time"
)

// usHoliday is whether the New York stock exchanges stay closed on a day that
// is no weekend, by their standing rules (one-off closures are not in it), and
// usEarly whether they close at 13:00.
func usHoliday(d time.Time) bool {
	y, m, n := d.Date()
	nth := func(wd time.Weekday, k int) bool { return d.Weekday() == wd && (n-1)/7+1 == k }
	// One on a Saturday is kept on Friday, one on a Sunday on Monday.
	kept := func(month time.Month, day int) bool {
		h := time.Date(y, month, day, 0, 0, 0, 0, time.UTC)
		switch h.Weekday() {
		case time.Saturday:
			h = h.AddDate(0, 0, -1)
		case time.Sunday:
			h = h.AddDate(0, 0, 1)
		}
		return h.Year() == y && h.Month() == m && h.Day() == n
	}
	// New Year's Day on a Saturday is not made up for: the Friday is the last
	// day of the year, which h.Year() above leaves out.
	switch m {
	case time.January:
		return kept(time.January, 1) || nth(time.Monday, 3)
	case time.February:
		return nth(time.Monday, 3)
	case time.March, time.April:
		em, ed := easter(y)
		f := time.Date(y, em, ed-2, 0, 0, 0, 0, time.UTC)
		return f.Month() == m && f.Day() == n
	case time.May:
		return d.Weekday() == time.Monday && n+7 > 31
	case time.June:
		return y >= 2022 && kept(time.June, 19)
	case time.July:
		return kept(time.July, 4)
	case time.September:
		return nth(time.Monday, 1)
	case time.November:
		return nth(time.Thursday, 4)
	case time.December:
		return kept(time.December, 25)
	}
	return false
}

func usEarly(d time.Time) bool {
	_, m, n := d.Date()
	switch {
	case m == time.July && n == 3, m == time.December && n == 24:
		return true
	case m == time.November && d.Weekday() == time.Friday:
		return (n-2)/7+1 == 4 && n > 1 // the day after the fourth Thursday
	}
	return false
}

// easter is Easter Sunday (Gregorian, after Butcher).
func easter(y int) (time.Month, int) {
	a, b, c := y%19, y/100, y%100
	g := (8*b + 13) / 25
	h := (19*a + b - b/4 - g + 15) % 30
	l := (32 + 2*(b%4) + 2*(c/4) - h - c%4) % 7
	m := (a + 11*h + 19*l) / 433
	month := (h + l - 7*m + 90) / 25
	return time.Month(month), (h + l - 7*m + 33*month + 19) % 32
}

// USSessionOf is the regular session of the New York stock exchanges on the day
// holding t (Unix ms) there: when it opens and closes, false on weekends and
// holidays.
func USSessionOf(t int64) (open, closes int64, ok bool) {
	d := time.UnixMilli(t).In(newYork)
	if wd := d.Weekday(); wd == time.Saturday || wd == time.Sunday || usHoliday(d) {
		return 0, 0, false
	}
	at := func(h, m int) int64 { return time.Date(d.Year(), d.Month(), d.Day(), h, m, 0, 0, newYork).UnixMilli() }
	if usEarly(d) {
		return at(9, 30), at(13, 0), true
	}
	return at(9, 30), at(16, 0), true
}

// USExtended is the pre-market or after-hours of the New York stock exchanges
// running at t (Unix ms) and when it begins and ends, false outside of both.
func USExtended(t int64) (s Session, from, to int64, ok bool) {
	open, closes, ok := USSessionOf(t)
	if !ok {
		return 0, 0, 0, false
	}
	d := time.UnixMilli(t).In(newYork)
	pre := time.Date(d.Year(), d.Month(), d.Day(), 4, 0, 0, 0, newYork).UnixMilli()
	end := closes + 4*3_600_000
	switch {
	case t >= pre && t < open:
		return SessionPre, pre, open, true
	case t >= closes && t < end:
		return SessionPost, closes, end, true
	}
	return 0, 0, 0, false
}

// lastUSOpen is the open of the newest regular session that has begun by t.
func lastUSOpen(t int64) int64 {
	for back := range 10 {
		d := time.UnixMilli(t).In(newYork).AddDate(0, 0, -back)
		if open, _, ok := USSessionOf(d.UnixMilli()); ok && open <= t {
			return open
		}
	}
	return 0
}

// LastUSClose is when the newest regular session that is over by t closed.
func LastUSClose(t int64) int64 {
	for back := range 10 {
		d := time.UnixMilli(t).In(newYork).AddDate(0, 0, -back)
		if _, closes, ok := USSessionOf(d.UnixMilli()); ok && closes <= t {
			return closes
		}
	}
	return 0
}

// A Calendar is what a market on New York's clock makes of the holidays and
// short days of the stock exchanges there; "" is none of it.
type Calendar string

const (
	CalendarShares  Calendar = "us"        // shares, funds and the indices made of them
	CalendarVIX     Calendar = "vix"       // it is told in the night of most holidays too
	CalendarIndices Calendar = "cme-index" // the CME's futures on indices
	CalendarGoods   Calendar = "cme-goods" // its metals and its oil
)

// CalendarOf is the calendar id keeps.
func CalendarOf(id string) Calendar {
	switch {
	case IsUSStock(id), IsUSIndex(id):
		return CalendarShares
	case id == "CBOE:VIX":
		return CalendarVIX
	}
	if in, ok := InstrumentOf(id); ok && in.Future && strings.HasPrefix(id, "CME:") {
		switch strings.TrimSuffix(in.Code, nextMonth) {
		case "GC", "MGC", "SI", "CL", "MCL":
			return CalendarGoods
		}
		return CalendarIndices
	}
	return ""
}

// usEndings is when trading ends, in minutes of the day, on short days and on
// the holidays on which it goes on: until the first there were trades, after the
// second none. Where the two differ the minute is not known.
//
// They were read off bars of past days, for the CME lets no program read its
// calendar (docs/DATA-SOURCES.md, "Holiday hours"). The page has the same table
// (chart/sessions.ts); testdata/hours.json of the alerts holds both to it.
var usEndings = map[Calendar]struct{ short, holiday [2]int }{
	CalendarVIX:     {[2]int{13*60 + 15, 13*60 + 15}, [2]int{11*60 + 30, 11*60 + 30}},
	CalendarIndices: {[2]int{13 * 60, 14 * 60}, [2]int{13 * 60, 13 * 60}},
	CalendarGoods:   {[2]int{14 * 60, 15 * 60}, [2]int{14 * 60, 15 * 60}},
}

// usShut is whether a holiday is one on which nothing at all trades: New Year's
// Day, Good Friday and Christmas. (Futures did for some hours on a Good Friday
// with a report on jobs, as on 3 April 2026. That is not in it.)
func usShut(d time.Time) bool {
	switch m := d.Month(); m {
	case time.January:
		return d.Day() < 15
	case time.March, time.April, time.December:
		return true
	}
	return false
}

// Cut is what is left on the day of d of hours that are usually from–to, in
// minutes from its midnight, below 0 on the evening before. Until sure there is
// trading; between that and until it ends, at a minute that is not known. It is
// false when nothing is left.
func (c Calendar) Cut(d time.Time, from, to int) (start, until, sure int, ok bool) {
	day := time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, time.UTC)
	holiday := usHoliday(day)
	if c == "" || !holiday && !usEarly(day) {
		return from, to, to, true
	}
	if holiday && (c == CalendarShares || usShut(day)) {
		return 0, 0, 0, false
	}
	if c == CalendarShares {
		// Late trading begins and ends three hours earlier too.
		if from >= 16*60 {
			from -= 3 * 60
		}
		if to > 16*60 {
			to -= 3 * 60
		} else {
			to = min(to, 13*60)
		}
		return from, to, to, true
	}
	end := usEndings[c].short
	if holiday {
		end = usEndings[c].holiday
	}
	return from, min(to, end[1]), min(to, end[0]), from < end[0]
}
