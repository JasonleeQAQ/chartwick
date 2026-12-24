package alerts

import (
	"math"
	"reflect"
	"strconv"
	"strings"
	"time"

	"candle/market"

	"chartwick/internal/provider"
)

// openings tells where bars open that are not there: those still to come, and
// those older than the first. The page counts them the same way (its
// chart/openings.ts), so that an alert is on the line its user sees.
type openings struct {
	info   provider.Info
	loc    *time.Location
	eth    bool
	always bool  // no breaks, not even at weekends
	n      int64 // days, weeks or months in a bar
	unit   byte  // of market.Interval; 'm' for all that is shorter than a day
	step   int64 // ms, of those

	known map[[2]int64]float64
	till  dayCount // bars of each day, or trading days
}

// dayCount counts what days have a number of, from a fixed day into both
// directions, and each day once.
type dayCount struct {
	of             func(day int) int64
	base           int
	later, earlier []int64
}

// before is how many there are from the fixed day up to the beginning of this
// one, negative before it.
func (c *dayCount) before(day int) int64 {
	if c.later == nil {
		c.base, c.later, c.earlier = day, []int64{0}, []int64{0}
	}
	for n := len(c.later); n <= day-c.base; n++ {
		c.later = append(c.later, c.later[n-1]+c.of(c.base+n-1))
	}
	for n := len(c.earlier); n <= c.base-day; n++ {
		c.earlier = append(c.earlier, c.earlier[n-1]-c.of(c.base-n))
	}
	if day < c.base {
		return c.earlier[c.base-day]
	}
	return c.later[day-c.base]
}

// openSlack absorbs times rounded to seconds; farDays is where only damaged
// drawings lie.
const (
	openSlack = 0.02
	farDays   = 20_000
)

// openingsOf is nil where bars simply follow at their usual distance: the
// market never closes, or its hours are not known.
func openingsOf(symbol, interval string) *openings {
	size, session := provider.SplitInterval(interval)
	iv, ok := market.ParseInterval(size)
	info, err := provider.StaticInfo(symbol)
	if !ok || err != nil {
		return nil
	}
	o := &openings{info: info, n: int64(iv.N), unit: iv.Unit, known: map[[2]int64]float64{}}
	o.always = info.Kind == "crypto" || info.Hours.Weekend && info.Hours.AllDay
	o.eth = session == provider.SessionETH || session == "" && info.DefaultSession == provider.SessionETH
	o.till.of = o.tradingDay
	if iv.Intraday() {
		o.unit, o.step, o.till.of = 'm', iv.Ms(), o.count
	}
	if o.always && o.unit == 'm' || !o.always && !hasHours(info.Hours) {
		return nil
	}
	if o.loc, err = time.LoadLocation(info.Timezone); err != nil {
		return nil
	}
	return o
}

// openingsOf is that of a series, kept from look to look: to count the days of
// a line that begins years ago takes a while. The caller holds l.
func (l *seriesLock) openingsOf(symbol, interval string) *openings {
	if o := openingsOf(symbol, interval); o == nil || l.open == nil || !reflect.DeepEqual(o.info, l.open.info) {
		l.open = o
	}
	return l.open
}

func hasHours(h provider.Hours) bool {
	for _, s := range h.Regular {
		if s[0] != "" && s[1] != "" {
			return true
		}
	}
	return h.AllDay
}

// from is how many bars after the one that opened at bar t is (both Unix ms),
// with the part of the last one that is gone; false when it is too far away.
func (o *openings) from(bar, t int64) (float64, bool) {
	if o == nil {
		return 0, false
	}
	key := [2]int64{bar, t}
	v, ok := o.known[key]
	if !ok {
		base := o.dayAt(bar)
		v = o.place(base, bar, t) - math.Floor(o.place(base, bar, bar)+openSlack)
		if len(o.known) > 1000 {
			clear(o.known)
		}
		o.known[key] = v
	}
	return v, finite(v)
}

func (o *openings) place(base int, bar, t int64) float64 {
	if d := o.dayAt(t) - base; d > farDays || d < -farDays {
		return math.NaN()
	}
	if o.unit == 'm' {
		return o.steps(base, t)
	}
	return o.periods(bar, t)
}

func (o *openings) dayAt(t int64) int {
	y, m, d := time.UnixMilli(t).In(o.loc).Date()
	return int(time.Date(y, m, d, 0, 0, 0, 0, time.UTC).Unix() / 86_400)
}

func (o *openings) utc(day int, clock time.Duration) int64 {
	d := time.Unix(int64(day)*86_400, 0).UTC()
	h, m := int(clock/time.Hour), int(clock%time.Hour/time.Minute)
	return time.Date(d.Year(), d.Month(), d.Day(), h, m, int(clock%time.Minute/time.Second), 0, o.loc).UnixMilli()
}

// windows are the hours of trading that belong to a day, in order.
func (o *openings) windows(day int) []span64 {
	wd := time.Unix(int64(day)*86_400, 0).UTC().Weekday()
	if !o.info.Hours.Weekend && (wd == time.Saturday || wd == time.Sunday) {
		return nil
	}
	list := o.info.Hours.Regular
	if o.info.Hours.AllDay && len(list) == 0 {
		return []span64{{o.utc(day, 0), o.utc(day+1, 0)}}
	}
	var out []span64
	if o.eth {
		list = append(append([][2]string{}, o.info.Hours.Extended...), list...)
	}
	for _, s := range list {
		a, ok := clockOf(s[0])
		b, known := clockOf(s[1])
		if !ok || !known {
			continue
		}
		from, to := int(a/time.Minute), int(b/time.Minute)
		if to <= from { // overnight: the day it is named after is the one it ends on
			from -= 24 * 60
		}
		from, to, _, trades := o.info.Hours.Calendar.Cut(time.Unix(int64(day)*86_400, 0).UTC(), from, to)
		if !trades {
			continue
		}
		w := span64{o.utc(day, time.Duration(from)*time.Minute), o.utc(day, time.Duration(to)*time.Minute)}
		i := len(out)
		for i > 0 && out[i-1].from > w.from {
			i--
		}
		out = append(out[:i], append([]span64{w}, out[i:]...)...)
	}
	return out
}

type span64 struct{ from, to int64 }

func clockOf(s string) (time.Duration, bool) {
	h, m, ok := strings.Cut(s, ":")
	hours, err := strconv.Atoi(h)
	minutes, wrong := strconv.Atoi(m)
	return time.Duration(hours)*time.Hour + time.Duration(minutes)*time.Minute, ok && err == nil && wrong == nil
}

// cells are the runs of steps from the opening of a day that have trading in
// them, and when the day opens.
func (o *openings) cells(day int) (runs []span64, open int64) {
	w := o.windows(day)
	var end int64
	for _, s := range w {
		a := max(end, (s.from-w[0].from)/o.step)
		end = max(a, (s.to-w[0].from+o.step-1)/o.step)
		runs = append(runs, span64{a, end})
	}
	if len(w) > 0 {
		open = w[0].from
	}
	return runs, open
}

func (o *openings) count(day int) (n int64) {
	runs, _ := o.cells(day)
	for _, r := range runs {
		n += r.to - r.from
	}
	return n
}

// steps is the number of the bar t is in, from the first of the day base, and
// how much of the way to the next one is gone.
func (o *openings) steps(base int, t int64) float64 {
	day := o.dayAt(t) + 1 // an overnight session opens on the evening before
	runs, open := o.cells(day)
	for i := 0; len(runs) == 0 || open > t; i++ {
		if i > 15 {
			return math.NaN()
		}
		day--
		runs, open = o.cells(day)
	}
	before := o.till.before(day) - o.till.before(base)
	k := (t - open) / o.step
	var n, mine int64
	next := int64(-1)
	for _, r := range runs {
		if k >= r.from {
			n += min(r.to, k+1) - r.from
			mine = min(r.to-1, k)
		}
		if after := max(r.from, mine+1); next < 0 && after < r.to {
			next = open + after*o.step
		}
	}
	for d := day + 1; next < 0 && d < day+16; d++ {
		if later, at := o.cells(d); len(later) > 0 {
			next = at
		}
	}
	return float64(before+n-1) + part(t, open+mine*o.step, next)
}

func part(t, from, to int64) float64 {
	if to <= from {
		return 0
	}
	return max(0, min(1, float64(t-from)/float64(to-from)))
}

func (o *openings) trades(day int) bool { return o.always || len(o.windows(day)) > 0 }

func (o *openings) tradingDay(day int) int64 {
	if o.trades(day) {
		return 1
	}
	return 0
}

// periods is the same for days, weeks and months, counted from the one bar
// stands for. Sources stamp a day with its opening, with midnight there or with
// midnight UTC.
func (o *openings) periods(bar, t int64) float64 {
	const day = int64(dayMs)
	first := o.dayAt(bar)
	label := func(d int) int64 { return o.utc(d, time.Duration(bar-o.utc(first, 0))*time.Millisecond) }
	if w := o.windows(first); len(w) > 0 && w[0].from == bar {
		label = func(d int) int64 {
			if w := o.windows(d); len(w) > 0 {
				return w[0].from
			}
			return o.utc(d, 0)
		}
	} else if bar%day == 0 {
		first = int(bar / day)
		label = func(d int) int64 { return int64(d) * day }
	}
	d := o.dayAt(t) + 1
	for label(d) > t {
		d--
	}
	if o.unit == 'd' {
		return o.days(first, d, t, label)
	}
	a, b := o.period(first), o.period(d)
	k := floorDiv(b-a, o.n)
	open := func(k int64) int64 {
		p := a + k*o.n
		d := int(p*7 - 3)
		if o.unit == 'M' {
			d = int(time.Date(int(floorDiv(p, 12)), time.Month(p-floorDiv(p, 12)*12+1), 1, 0, 0, 0, 0, time.UTC).Unix() / 86_400)
		}
		for i := 0; i < 10 && !o.trades(d); i++ {
			d++
		}
		return label(d)
	}
	return float64(k) + part(t, open(k), open(k+1))
}

func (o *openings) days(first, d int, t int64, label func(int) int64) float64 {
	n := o.till.before(d+1) - o.till.before(first) - 1 // trading days after first, up to and with d
	k := floorDiv(n, o.n)
	// When this bar opened and the next one will: so many trading days away.
	walk := func(by int64) int64 {
		x := d
		for i := 0; !o.trades(x) && i < 15; i++ {
			x--
		}
		for i := 0; by != 0 && i < farDays; i++ {
			if by > 0 {
				if x++; o.trades(x) {
					by--
				}
			} else if x--; o.trades(x) {
				by++
			}
		}
		return label(x)
	}
	return float64(k) + part(t, walk(k*o.n-n), walk((k+1)*o.n-n))
}

func (o *openings) period(day int) int64 {
	if o.unit == 'w' {
		return floorDiv(int64(day)+3, 7)
	}
	d := time.Unix(int64(day)*86_400, 0).UTC()
	return int64(d.Year())*12 + int64(d.Month()) - 1
}

func floorDiv(a, b int64) int64 {
	q := a / b
	if a%b < 0 {
		q--
	}
	return q
}
