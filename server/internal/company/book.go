package company

import (
	"cmp"
	"maps"
	"math"
	"slices"
)

// AsFiled are the figure id of each period, "FQ", "FY" or "TTM", as they were
// first filed and in the order of their filings: from its day on each was
// known. ok is false for an id or a period there is no figure of. Those a
// share are in the shares of today.
func (s Statements) AsFiled(id, period string) (out []Dated, ok bool) {
	out, ok = s.book(false).values(id, period)
	slices.SortStableFunc(out, func(a, b Dated) int { return cmp.Or(cmp.Compare(a.Filed, b.Filed), cmp.Compare(b.End, a.End)) })
	last := ""
	return slices.DeleteFunc(out, func(d Dated) bool { // an older period that was filed later says nothing new
		if d.End <= last {
			return true
		}
		last = d.End
		return false
	}), ok
}

// Newest are the same after all corrections, by the end of the period.
func (s Statements) Newest(id, period string) ([]Dated, bool) { return s.book(true).values(id, period) }

// A book has the figures by the end of their period, one for each.
type book struct {
	years, quarters      []string
	year, quarter, soFar map[string]map[string]Dated
}

func (s Statements) book(newest bool) book {
	enter := func(from map[string][]Dated) (to map[string]map[string]Dated, periods []string) {
		to = map[string]map[string]Dated{}
		ends := map[string]bool{}
		for name, list := range from {
			to[name] = make(map[string]Dated, len(list))
			for _, d := range list {
				if newest && d.Last != nil {
					d.V, d.Filed = *d.Last, d.LastFiled
				}
				d.Last, d.LastFiled = nil, ""
				switch {
				case aShare[name]:
					d.V = s.splits.perShare(d.V, d.Filed)
				case inShares[name]:
					d.V *= s.splits.factor(d.Filed)
				}
				to[name][d.End] = d
				if name == "revenue" || name == "income" {
					ends[d.End] = true
				}
			}
		}
		periods = slices.Sorted(maps.Keys(ends))
		return to, periods[max(0, len(periods)-mostEnds):]
	}
	var b book
	b.year, b.years = enter(s.Years)
	b.quarter, b.quarters = enter(s.Quarters)
	b.soFar, _ = enter(s.SoFar)
	if len(b.quarters) > 0 { // else it reports once a year
		b.quarters = slices.Compact(slices.Sorted(slices.Values(slices.Concat(b.quarters, b.years))))
	}
	// A year's last quarter is not reported. Earnings a share are what the
	// year's leave after the three before it, as data vendors have them.
	for name := range aShare {
		for end, y := range b.year[name] {
			i, ok := slices.BinarySearch(b.quarters, end)
			if _, have := b.quarter[name][end]; !ok || have || !b.inARow(i) {
				continue
			}
			left, all := y.V, true
			for _, q := range b.quarters[i-3 : i] {
				d, have := b.quarter[name][q]
				left, all = left-d.V, all && have
			}
			if all && b.quarter[name] != nil {
				b.quarter[name][end] = Dated{End: end, Filed: y.Filed, V: cents(left)}
			}
		}
	}
	return b
}

func cents(v float64) float64 { return math.Round(v*1e4) / 1e4 }

func (b book) values(id, period string) (out []Dated, ok bool) {
	return b.last(id, period, math.MaxInt)
}

// last are the values of the last n periods, some of which may have none; a
// growth needs those of a year before among them.
func (b book) last(id, period string, n int) (out []Dated, ok bool) {
	if of, ok := growths[id]; ok {
		list, ok := b.last(of, period, n)
		return grown(list), ok
	}
	f := formulas[id]
	if f == nil || period != "FQ" && period != "FY" && period != "TTM" {
		return nil, false
	}
	ends := b.quarters
	if period == "FY" || period == "TTM" && len(ends) == 0 {
		ends, period = b.years, "FY"
	}
	for i, end := range ends {
		if i < len(ends)-n {
			continue
		}
		sh := &sheet{year: func(name string) (Dated, bool) { return b.twelveMonths(name, i) }}
		switch period {
		case "FY":
			sh.of = func(name string) (Dated, bool) { d, ok := b.year[name][end]; return d, ok }
			sh.year = sh.of
		case "FQ":
			sh.of = func(name string) (Dated, bool) { d, ok := b.quarter[name][end]; return d, ok }
		case "TTM":
			sh.of = sh.year
		}
		sh.ago = func(name string) (Dated, bool) {
			from := b.quarter
			if period == "FY" {
				from = b.year
			}
			d, ok := from[name][yearBefore(ends, i)]
			return d, ok
		}
		if v, ok := f(sh); ok && !math.IsNaN(v) && !math.IsInf(v, 0) {
			out = append(out, Dated{End: end, Filed: sh.filed, V: v})
		}
	}
	return out, true
}

// yearBefore is the end of the period a year before the one at i, "" for none.
func yearBefore(ends []string, i int) string {
	for _, end := range slices.Backward(ends[:i]) {
		if days := daysBetween(end, ends[i]); isYear(days) {
			return end
		} else if days > 380 {
			break
		}
	}
	return ""
}

// grown are the changes of list in percent against a year before, where that
// was more than nothing.
func grown(list []Dated) (out []Dated) {
	for i, d := range list {
		for _, old := range slices.Backward(list[:i]) {
			days := daysBetween(old.End, d.End)
			if v := (d.V/old.V - 1) * 100; isYear(days) && old.V > 0 && !math.IsInf(v, 0) {
				out = append(out, Dated{End: d.End, Filed: max(old.Filed, d.Filed), V: v})
			}
			if days > 380 || isYear(days) {
				break
			}
		}
	}
	return out
}

// inARow says whether the quarter i and the three before it are one year.
func (b book) inARow(i int) bool {
	return i >= 3 && isYear(daysBetween(b.quarters[i-3], b.quarters[i])+91)
}

// twelveMonths are the four quarters until i, or what there was on its last day.
func (b book) twelveMonths(name string, i int) (Dated, bool) {
	end := b.quarters[i]
	if atDay[name] || inShares[name] {
		d, ok := b.quarter[name][end]
		return d, ok
	}
	if d, ok := b.year[name][end]; ok {
		return d, true
	}
	if !b.inARow(i) {
		return Dated{}, false
	}
	if d, ok := b.withLastYear(name, i); aShare[name] && ok {
		return d, true
	}
	out := Dated{End: end}
	for _, q := range b.quarters[i-3 : i+1] {
		d, ok := b.quarter[name][q]
		if !ok {
			return Dated{}, false
		}
		out.V, out.Filed = out.V+d.V, max(out.Filed, d.Filed)
	}
	if aShare[name] {
		out.V = cents(out.V)
	}
	return out, true
}

// withLastYear is the last year's figure with what there is of this one in
// place of the same part of it, as the panel of the stock has the earnings a
// share: four rounded quarters are some cents off.
func (b book) withLastYear(name string, i int) (Dated, bool) {
	if i < 4 || !isYear(daysBetween(b.quarters[i-4], b.quarters[i])) {
		return Dated{}, false
	}
	for k := 1; k <= 3; k++ {
		y, ok := b.year[name][b.quarters[i-k]]
		if !ok {
			continue
		}
		part := b.soFar[name]
		if k == 1 {
			part = b.quarter[name]
		}
		now, ok1 := part[b.quarters[i]]
		old, ok2 := part[b.quarters[i-4]]
		return Dated{b.quarters[i], max(y.Filed, now.Filed, old.Filed), cents(y.V + now.V - old.V), nil, ""}, ok1 && ok2
	}
	return Dated{}, false
}
