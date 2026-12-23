package segments

import (
	"cmp"
	"maps"
	"math"
	"slices"
	"strings"
)

// Period is a quarter, a year or what is between.
type Period struct{ Start, End string }

func (p Period) isQuarter() bool { n := Days(p.Start, p.End); return n >= 75 && n <= 125 }
func (p Period) within(q Period) bool {
	return p.Start >= q.Start && p.End <= q.End || q.Start >= p.Start && q.End <= p.End
}
func (p Period) isYear() bool { return Days(p.Start, p.End) >= 340 }

// Split is one way a filing divides a figure: parts that do not overlap.
type Split struct {
	Axis, Measure string
	Keys          []string // in the order of the filing
	V             map[string]map[Period]float64
	Total         map[Period]float64
	// Exact is set where the parts add up to the figure of the whole company in
	// most periods, the newest among them. What is left is not all of it, or
	// not without what the segments sold to each other.
	Exact   bool
	gross   bool // the segments with what they sold to each other, and that taken off
	matched int
	cost    int // the less had to be done to the figures, the better
}

type item struct {
	key   string
	other bool // eliminations and the like: of no segment
	v     map[Period]float64
}

// totals are the figures of the whole company, with their precision.
func (s Sheet) totals(measure string) (map[Period]float64, map[Period]int) {
	v, dec, rank := map[Period]float64{}, map[Period]int{}, map[Period]int{}
	for _, f := range s.Facts {
		if len(f.On) > 0 || measureOf[f.Tag] != measure {
			continue
		}
		p, r := Period{f.Start, f.End}, slices.Index(measures[measure], f.Tag)
		if old, ok := rank[p]; !ok || r < old {
			v[p], dec[p], rank[p] = f.V, f.Dec, r
		}
	}
	return v, dec
}

// The segments' own figures are often marked as such; that says nothing more.
func neutral(c string) bool { return c == "" || strings.HasPrefix(c, "OperatingSegments") }

// look is how the parts are picked out of the facts.
type look struct {
	tag     string // "" for all of the measure
	variant string // which figure of a segment, where it has several: with or without what it sold to others
	cross   bool   // with the eliminations of each segment
	summed  bool   // with members that are given only divided once more
}

// place is the part a fact is of on an axis. more are the other axes it is
// divided by, nil when it is of the part as a whole.
func place(axis string, on map[string]string) (key, consolidation string, other bool, more []string, ok bool) {
	c := on["C"]
	if c == "" && on["S"] == "" && on["B"] == "" {
		c = on["D"]
	}
	letter := map[string]string{"segment": "S", "product": "P", "region": "G"}[axis]
	for a := range on {
		if a != "C" && a != "D" && a != letter && !(axis == "segment" && a == "B") {
			more = append(more, a)
		}
	}
	slices.Sort(more)
	if axis != "segment" {
		return letter + ":" + on[letter], c, false, more, on[letter] != "" && neutral(c)
	}
	switch s, b := on["S"], on["B"]; {
	case b != "":
		key = "B:" + b
		if s != "" {
			key = "S:" + s + "|" + key
		}
	case s != "":
		key = "S:" + s
	default:
		return "C:" + c, c, true, more, c != ""
	}
	if !neutral(c) {
		return key + "|C:" + c, c, true, more, true
	}
	return key, c, false, more, true
}

// items are the parts on an axis in the order of the filing.
func (s Sheet) items(axis, measure string, l look, dec map[Period]int) (out []item, summed bool) {
	type entry struct {
		by   string // which axes the figure is divided by once more
		at   string // the members on them
		rank int
	}
	at := map[string]int{}
	best := map[string]map[Period]entry{}
	parts := map[string]map[Period]map[string]float64{} // the pieces of a member given only divided
	for _, f := range s.Facts {
		if measureOf[f.Tag] != measure || l.tag != "" && f.Tag != l.tag || len(f.On) == 0 {
			continue
		}
		p := Period{f.Start, f.End}
		if d, ok := dec[p]; ok && f.Dec < d && f.Dec <= -7 { // "over 40% of $24 billion", in the text
			continue
		}
		key, c, other, more, ok := place(axis, f.On)
		if !ok || len(more) > 0 && !l.summed || strings.Contains(key, "|C:") && !l.cross {
			continue
		}
		i, ok := at[key]
		if !ok {
			i = len(out)
			at[key] = i
			out = append(out, item{key: key, other: other, v: map[Period]float64{}})
			best[key], parts[key] = map[Period]entry{}, map[Period]map[string]float64{}
		}
		rank := 10 * len(more)
		switch {
		case other || c == l.variant:
		case c == "":
			rank++
		default:
			rank += 2
		}
		pieces := make([]string, len(more))
		for n, a := range more {
			pieces[n] = a + ":" + f.On[a]
		}
		e := entry{strings.Join(more, ""), strings.Join(pieces, "|"), rank}
		old, had := best[key][p]
		switch {
		case !had || e.rank < old.rank:
			best[key][p], parts[key][p] = e, map[string]float64{e.at: f.V}
		case e.rank == old.rank && e.by == old.by:
			if _, twice := parts[key][p][e.at]; !twice {
				parts[key][p][e.at] = f.V
			}
		}
	}
	for i := range out {
		for p, m := range parts[out[i].key] {
			for _, k := range slices.Sorted(maps.Keys(m)) {
				out[i].v[p] += m[k]
			}
			summed = summed || len(m) > 1
		}
	}
	return out, summed
}

// sums has the running totals of a list, to add up any stretch of it at once.
type sums struct {
	periods []Period
	v       [][]float64 // by period
	n       [][]int
}

func sumsOf(list []item, periods []Period) sums {
	s := sums{periods: periods, v: make([][]float64, len(periods)), n: make([][]int, len(periods))}
	for k, p := range periods {
		s.v[k], s.n[k] = make([]float64, len(list)+1), make([]int, len(list)+1)
		for i, it := range list {
			v, ok := it.v[p]
			s.v[k][i+1], s.n[k][i+1] = s.v[k][i]+v, s.n[k][i]
			if ok {
				s.n[k][i+1]++
			}
		}
	}
	return s
}

// unit is how much a figure may be off by rounding: a half of its last digit.
func (s Sheet) unit(measure string) float64 {
	worst := 0
	_, dec := s.totals(measure)
	for _, d := range dec {
		worst = min(worst, d)
	}
	return math.Pow10(-worst)
}

func slack(unit float64, parts int, total float64) float64 {
	return max(min(unit*(0.5*float64(parts)+0.6), 0.002*math.Abs(total)+unit*1.1), 0.5)
}

// leaves leaves out what is the sum of a stretch of the others, again and
// again: subtotals, and subtotals of those. In one period alone two sums can
// be the same by chance, so there the stretch has to be next to it.
func (d *division) leaves(list []item, unit float64) []item {
	for {
		gone := -1
	search:
		for i, it := range list {
			var periods []Period
			for p, v := range it.v {
				if v != 0 {
					periods = append(periods, p)
				}
			}
			if len(periods) == 0 {
				continue
			}
			rest := slices.Concat(list[:i], list[i+1:])
			s := sumsOf(rest, periods)
			for a := range rest {
				for b := a + 2; b <= len(rest); b++ {
					if len(periods) == 1 && a != i && b != i {
						continue
					}
					some, last := true, 0
					for k, p := range periods {
						last = k
						if s.n[k][b]-s.n[k][a] < 2 || math.Abs(s.v[k][b]-s.v[k][a]-it.v[p]) > slack(unit, b-a, it.v[p]) {
							some = false
							break
						}
					}
					if d.over(1 + last) {
						return list
					}
					if some && d.over((b-a)*len(periods)) {
						return list
					}
					if some && !hollow(rest[a:b], periods) {
						gone = i
						break search
					}
				}
			}
		}
		if gone < 0 {
			return list
		}
		list = slices.Concat(list[:gone], list[gone+1:])
	}
}

// hollow is a stretch of which only one says anything: it is the same figure
// under two names, and no sum.
func hollow(list []item, periods []Period) bool {
	n := 0
	for _, it := range list {
		if slices.ContainsFunc(periods, func(p Period) bool { return it.v[p] != 0 }) {
			n++
		}
	}
	return n < 2
}

// whole is one that is the company by itself.
func whole(it item, total map[Period]float64, unit float64) bool {
	n := 0
	for p, v := range it.v {
		t, ok := total[p]
		if !ok {
			continue
		}
		if math.Abs(v-t) > slack(unit, 1, t) {
			return false
		}
		n++
	}
	return n > 0
}

// fits says in how many periods a sum is the total, and in how many it is
// compared; ok is false when it is not in the newest one.
func fits(sum func(k int) (float64, int), periods []Period, total map[Period]float64, unit float64, parts int) (matched, compared int, ok bool) {
	for k, p := range periods { // the newest first
		v, n := sum(k)
		if n < 2 {
			continue
		}
		if compared++; compared == 1 && p.End != periods[0].End {
			return 0, 0, false
		}
		if t := total[p]; math.Abs(v-t) <= slack(unit, parts, t) {
			matched++
		} else if compared == 1 {
			return 0, 0, false
		}
	}
	return matched, compared, matched > 0 && 2*matched > compared
}

// newestFirst are the periods that have a total and a part, the longest of a
// day first.
func newestFirst(total map[Period]float64, list []item) []Period {
	var out []Period
	for p := range total {
		if slices.ContainsFunc(list, func(it item) bool { _, ok := it.v[p]; return ok }) {
			out = append(out, p)
		}
	}
	slices.SortFunc(out, func(a, b Period) int { return cmp.Or(cmp.Compare(b.End, a.End), cmp.Compare(a.Start, b.Start)) })
	return out
}
