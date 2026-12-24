package events

import (
	"cmp"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"
)

// A Division is a day from which a company has another number of shares: New
// for Old. The sources put spin-offs among the splits too, as the factor the
// old prices were changed by.
type Division struct {
	Date     string
	New, Old float64
}

// Factor is how many shares one became.
func (d Division) Factor() float64 { return d.New / d.Old }

// Plain is whether the ratio is one a company splits its shares by, 4 for 1
// or 21 for 20. That of a spin-off is of two prices, 1323 to 1000.
func (d Division) Plain() bool {
	r := max(d.New/d.Old, d.Old/d.New)
	for k := 1.0; k <= 20; k++ {
		if n := r * k; n >= k+0.5 && math.Abs(n-math.Round(n)) < 1e-4*k {
			return true
		}
	}
	return false
}

const (
	// mostRatio is more than any split there was; the figures of a company with
	// one of more would be 0 or without end.
	mostRatio = 1e5
	// mostSplits counts the newest. No company has a tenth of it, and the work
	// with them grows by their square.
	mostSplits = 100
	mostEvents = 2000 // of a source: a dividend a week for 38 years
)

func divisionOf(e Event) (Division, bool) {
	a, b, ok := strings.Cut(e.Ratio, ":")
	n, err1 := strconv.ParseFloat(a, 64)
	o, err2 := strconv.ParseFloat(b, 64)
	if e.Kind != Split || !ok || err1 != nil || err2 != nil || !(n > 0) || !(o > 0) || !(max(n/o, o/n) <= mostRatio) || !isDate(e.Date) {
		return Division{}, false
	}
	return Division{Date: e.Date, New: n, Old: o}, true
}

func divisions(list []Event) []Division {
	var out []Division
	for _, e := range list {
		if d, ok := divisionOf(e); ok {
			out = append(out, d)
		}
	}
	return newest(once(out), mostSplits, func(d Division) string { return d.Date })
}

// once leaves out a split that is told a second time for a day close by, as
// when its day was corrected or another source has it a day later. The first
// day stays, so that what was worked out with it is not worked out again.
// list is put into the order of days.
func once(list []Division) []Division {
	slices.SortStableFunc(list, func(a, b Division) int { return cmp.Compare(a.Date, b.Date) })
	var out []Division
	for _, d := range list {
		again := false
		for i := len(out) - 1; i >= 0 && !again && daysBetween(out[i].Date, d.Date) <= sameDay; i-- {
			again = d.again(out[i])
		}
		if !again {
			out = append(out, d)
		}
	}
	return out
}

// again is whether d and o are one split: the same ratio on the same day, or
// where companies split by it, on a day close by.
func (d Division) again(o Division) bool {
	n := daysBetween(o.Date, d.Date)
	return apart(o.Factor(), d.Factor()) < 1e-9 && (n == 0 || d.Plain() && max(n, -n) <= sameDay)
}

// newest are the last of list by their days, in its order when it has no more
// than most.
func newest[T any](list []T, most int, day func(T) string) []T {
	if len(list) <= most {
		return list
	}
	slices.SortStableFunc(list, func(a, b T) int { return cmp.Compare(day(a), day(b)) })
	return list[len(list)-most:]
}

// Divisions are the splits, oldest first; false when no source told of any.
func (r Reply) Divisions() ([]Division, bool) {
	if r.Status != "ok" || slices.Contains(r.Lacks, "splits") {
		return nil, false
	}
	return divisions(r.Events), true
}

// Counted is how many shares one became on the days of divisions, where the
// company's own filings tell.
type Counted map[string]float64

// shares is how many shares one became with d, and whether that is known. A
// ratio of prices alone is of a spin-off, which leaves the shares as they are,
// unless it is one that no spin-off has: then shares were put together or
// split on the same day.
func (c Counted) shares(d Division) (float64, bool) {
	if f, ok := c[d.Date]; ok {
		return f, true
	}
	if d.Plain() {
		return d.Factor(), true
	}
	return 1, !d.mixed()
}

func (d Division) mixed() bool { return !d.Plain() && (d.Factor() < 1 || d.Factor() > 1.5) }

// since is how many of today's shares one of a day was, and prices by how
// much Yahoo has divided what was paid then.
func (c Counted) since(list []Division, day string) (shares, prices float64, known bool) {
	shares, prices, known = 1, 1, true
	for _, d := range list {
		if d.Date > day {
			f, ok := c.shares(d)
			shares, prices, known = shares*f, prices*d.Factor(), known && ok
		}
	}
	return shares, prices, known
}

// perShare brings the figures of list to today's shares. Earnings of a filing
// are of the shares of its day. Nasdaq has some old dividends as they were
// paid and others restated: Yahoo's tell which, and without them the next
// dividend does. Where nobody knows the number of shares there is no amount.
func perShare(list []Event, yahoo []Event, counted Counted) {
	splits := divisions(list)
	if len(splits) == 0 {
		return
	}
	back := make([]*Event, len(list))
	for i := range list {
		back[i] = &list[i]
	}
	slices.SortStableFunc(back, func(a, b *Event) int { return cmp.Compare(b.Date, a.Date) })
	next := 0.0
	for _, e := range back {
		switch {
		case e.Kind == Earnings && e.filed != "":
			if f, _, ok := counted.since(splits, e.filed); !ok {
				e.EPS, e.YearEPS = nil, nil
			} else if f != 1 {
				e.EPS, e.YearEPS = over(e.EPS, f), over(e.YearEPS, f)
			}
		case e.Kind == Dividend && e.Amount > 0:
			f, prices, ok := counted.since(splits, e.Date)
			if !ok {
				e.Amount = 0
				continue
			}
			like, exact, raw := next, false, e.Amount
			for _, o := range yahoo {
				if o.Kind == Dividend && o.Amount > 0 && max(daysBetween(o.Date, e.Date), daysBetween(e.Date, o.Date)) <= 4 {
					like, exact = o.Amount*prices/f, true
				}
			}
			if like > 0 {
				if f != 1 && apart(e.Amount/f, like) < apart(e.Amount, like) {
					e.Amount = tidy(e.Amount / f)
				}
				if exact && apart(e.Amount, like) > 0.002 && apart(raw, like*f/prices) < 0.001 { // it is Yahoo's own
					e.Amount = tidy(like)
				}
			}
			next = e.Amount
		}
	}
}

// divided are the events of r in the shares after the splits that list has
// and that came since r was asked for: the sources no longer tell of most. One
// that r has already, perhaps for a day close by, is not counted again.
func (r Reply) divided(list []Event, counted Counted) []Event {
	asked := time.Unix(r.AsOf, 0).UTC()
	if _, told := r.Divisions(); told {
		asked = asked.AddDate(0, 0, -1) // one of that very day was not told yet, or r has it
	}
	had := divisions(r.Events)
	fresh := slices.DeleteFunc(divisions(list), func(d Division) bool { return slices.ContainsFunc(had, d.again) })
	f, _, ok := counted.since(fresh, asked.Format(time.DateOnly))
	if f == 1 || !ok {
		return r.Events
	}
	out := slices.Clone(r.Events)
	for i := range out {
		out[i].EPS, out[i].YearEPS, out[i].Forecast = over(out[i].EPS, f), over(out[i].YearEPS, f), over(out[i].Forecast, f)
		out[i].Amount = tidy(out[i].Amount / f)
	}
	return out
}

// withoutSpinOffs drops the dividends that are the worth of a company handed
// out in shares: 110.505 for a share of Honeywell. The day has a split by a
// ratio of prices too.
func withoutSpinOffs(list []Event) []Event {
	spun := map[string]bool{}
	for _, d := range divisions(list) {
		spun[d.Date] = spun[d.Date] || !d.Plain()
	}
	return slices.DeleteFunc(list, func(e Event) bool { return e.Kind == Dividend && spun[e.Date] })
}

func apart(a, b float64) float64 { return math.Abs(math.Log(a / b)) }

func over(v *float64, f float64) *float64 {
	if v == nil {
		return nil
	}
	x := tidy(*v / f)
	return &x
}

// tidy is v without the digits a division makes; 0 when it has no end, which
// could not be kept.
func tidy(v float64) float64 {
	if v = math.Round(v*1e6) / 1e6; math.IsInf(v, 0) || math.IsNaN(v) {
		return 0
	}
	return v
}

// LastYear is the sum of the earnings a share of the last four quarters and
// how many of them are known: only with four it is one of a year. It is false
// when no source of earnings answered.
func (r Reply) LastYear(now time.Time) (sum float64, quarters int, ok bool) {
	if r.Status != "ok" || slices.Contains(r.Lacks, "earnings") {
		return 0, 0, false
	}
	var end time.Time
	for i := len(r.Events) - 1; i >= 0 && quarters < 4; i-- {
		e := r.Events[i]
		if e.Kind != Earnings || e.Expected || e.EPS == nil {
			continue
		}
		at, err := time.Parse("Jan 2006", e.Period)
		if err != nil {
			continue
		}
		if quarters == 0 && now.Sub(at) > 220*24*time.Hour {
			return 0, 0, true
		}
		// The quarters follow each other; a fiscal one may end in the next month.
		if months := (end.Year()-at.Year())*12 + int(end.Month()-at.Month()); quarters > 0 && (months < 2 || months > 4) {
			break
		}
		end, sum, quarters = at, sum+*e.EPS, quarters+1
	}
	if quarters < 4 {
		sum = 0
	}
	return sum, quarters, true
}
