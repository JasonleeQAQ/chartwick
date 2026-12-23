package segments

import (
	"cmp"
	"context"
	"errors"
	"maps"
	"slices"
	"strconv"
	"strings"
)

const (
	mostItems    = 90 // on an axis; Pfizer names some 45 products
	mostSplits   = 6
	mostFound    = 2_000      // that add up; more is chance
	mostVariants = 8          // of the figures of a segment; Caterpillar has 3
	mostPeriods  = 40         // of a filing, the newest; Oracle has 6
	mostSteps    = 50_000_000 // Caterpillar takes 2.5 million, 0.06 s
)

// ErrWork is of a sheet that takes more work than any filing should.
var ErrWork = errors.New("segments: too much work")

// way is a figure along an axis.
type way struct{ axis, measure string }

// Parts are all the ways a filing divides the figures of the company.
type Parts struct {
	splits map[way][]Split
	single map[way]bool
}

// Splits are the ways it divides a measure along an axis, the best first.
// single is set where all is one segment.
func (p *Parts) Splits(axis, measure string) (out []Split, single bool) {
	if p == nil {
		return nil, false
	}
	return p.splits[way{axis, measure}], p.single[way{axis, measure}]
}

// division is the work on one sheet.
type division struct {
	Sheet
	Parts
	ctx  context.Context
	left int // steps, below 0 when there were too many or nobody waits any more
}

// over counts steps and says whether to stop. What a function gives then is of
// no use; Divide throws it all away.
func (d *division) over(steps int) bool {
	const look = 1 << 20
	was := d.left
	if d.left -= steps; d.left >= 0 && was/look != d.left/look && d.ctx.Err() != nil {
		d.left = -1
	}
	return d.left < 0
}

// Divide tries the sums of a sheet. The figures are anybody's who files: the
// work has an end, whatever they are.
func (s Sheet) Divide(ctx context.Context) (*Parts, error) {
	s.Facts = recent(s.Facts)
	d := &division{Sheet: s, Parts: Parts{splits: map[way][]Split{}, single: map[way]bool{}}, ctx: ctx, left: mostSteps}
	// Products are put beside segments: those first.
	for _, w := range []way{{"segment", "revenue"}, {"segment", "operating"}, {"segment", "pretax"}, {"product", "revenue"}, {"region", "revenue"}} {
		d.splits[w], d.single[w] = d.divide(w.axis, w.measure)
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if d.left < 0 {
			return nil, ErrWork
		}
	}
	return &d.Parts, nil
}

// recent leaves out what is of older periods than the newest ones.
func recent(facts []Fact) []Fact {
	all := map[Period]bool{}
	for _, f := range facts {
		all[Period{f.Start, f.End}] = true
	}
	if len(all) <= mostPeriods {
		return facts
	}
	list := slices.SortedFunc(maps.Keys(all), func(a, b Period) int { return cmp.Or(cmp.Compare(b.End, a.End), cmp.Compare(b.Start, a.Start)) })
	for _, p := range list[mostPeriods:] {
		delete(all, p)
	}
	return slices.DeleteFunc(slices.Clone(facts), func(f Fact) bool { return !all[Period{f.Start, f.End}] })
}

// variants are the kinds of figures that segments have, those with the most
// figures where there are too many.
func (s Sheet) variants(axis string) []string {
	count := map[string]int{}
	for _, f := range s.Facts {
		if c := f.On["C"]; axis == "segment" && f.On["S"] != "" && c != "" && neutral(c) {
			count[c]++
		}
	}
	list := slices.SortedFunc(maps.Keys(count), func(a, b string) int { return cmp.Or(cmp.Compare(count[b], count[a]), cmp.Compare(a, b)) })
	list = append([]string{""}, list[:min(len(list), mostVariants-1)]...)
	slices.Sort(list)
	return list
}

// found gathers the splits of one way.
type found struct {
	*division
	way
	total       map[Period]float64
	seen        map[string]bool
	exact, rest []Split
}

func (f *found) add(list []item, matched, compared, cost int) bool {
	if f.axis == "segment" && !slices.ContainsFunc(list, func(it item) bool { return !it.other }) || slices.ContainsFunc(list, func(it item) bool { return it.other && neutral(strings.TrimPrefix(it.key, "C:")) }) {
		return false // the segments together are no part
	}
	if f.over(50*len(list)) || len(f.seen) >= mostFound {
		f.left = -1
		return true
	}
	x := Split{Axis: f.axis, Measure: f.measure, V: map[string]map[Period]float64{}, Total: f.total, Exact: matched > 0, matched: 1000 * matched / max(compared, 1), cost: cost}
	for _, it := range list {
		if !slices.ContainsFunc(slices.Collect(maps.Values(it.v)), func(v float64) bool { return v != 0 }) {
			continue // nothing in any period
		}
		x.gross = x.gross || f.measure == "revenue" && it.other && (strings.Contains(it.key, "Inter") || strings.Contains(it.key, "Eliminat"))
		x.Keys = append(x.Keys, it.key)
		x.V[it.key] = it.v
	}
	if x.gross { // what others paid is what the company earned
		x.cost++
	}
	name := strings.Join(slices.Sorted(slices.Values(x.Keys)), " ") + strconv.FormatBool(x.gross)
	if !x.Exact {
		f.rest = append(f.rest, x)
	} else if !f.seen[name] {
		f.seen[name] = true
		f.exact = append(f.exact, x)
	}
	return true
}

// divide are the ways the filing divides a measure along an axis, the best
// first.
func (d *division) divide(axis, measure string) (out []Split, single bool) {
	total, dec := d.totals(measure)
	if len(total) == 0 {
		return nil, false
	}
	unit := d.unit(measure)
	f := &found{division: d, way: way{axis, measure}, total: total, seen: map[string]bool{}}
	variants := d.variants(axis)
	for _, summed := range []bool{false, true} {
		for _, cross := range []bool{false, true} {
			if cross && axis != "segment" {
				continue
			}
			for _, tag := range append(slices.Clone(measures[measure]), "") {
				for _, variant := range variants {
					if d.over(50 * len(d.Facts)) {
						return nil, false
					}
					single = f.try(look{tag, variant, cross, summed}, dec, unit) || single
				}
			}
		}
	}
	out = f.exact
	slices.SortStableFunc(out, func(a, b Split) int {
		return cmp.Or(cmp.Compare(b.matched, a.matched), cmp.Compare(a.cost, b.cost), cmp.Compare(len(b.Keys), len(a.Keys)))
	})
	if loose := f.rest; len(out) == 0 && len(loose) > 0 {
		slices.SortStableFunc(loose, func(a, b Split) int {
			return cmp.Or(cmp.Compare(a.cost, b.cost), cmp.Compare(len(b.Keys), len(a.Keys)))
		})
		out = loose[:1]
	}
	return slices.Clone(out[:min(len(out), mostSplits)]), single && len(out) == 0
}

// try adds what one look at the facts gives. single is set where one segment is
// the company.
func (f *found) try(l look, dec map[Period]int, unit float64) (single bool) {
	list, sum := f.items(f.axis, f.measure, l, dec)
	cost := 0
	if n := 0; l.cross {
		for _, it := range list {
			if strings.Contains(it.key, "|C:") {
				n++
			}
		}
		if n > 1 { // one is a row of the table, several are a column
			cost++
		}
	}
	if sum {
		cost += 2
	}
	if l.tag == "" { // figures of one name first
		cost++
	}
	if f.measure == "revenue" {
		list = slices.DeleteFunc(list, sold)
	}
	if len(list) == 0 || len(list) > mostItems {
		return false
	}
	borne := sum && f.borneOut(list, f.measure, unit)
	list = slices.DeleteFunc(list, func(it item) bool {
		if !whole(it, f.total, unit) {
			return false
		}
		single = single || !it.other && f.axis == "segment"
		return true
	})
	if fewer := f.leaves(list, unit); f.axis == "segment" || !complete(list, f.total) {
		list = fewer
	}
	give := func(l []item, m, c int) bool { return f.add(l, m, c, cost) }
	some := f.runs(list, f.total, unit, give)
	if f.axis == "product" && !some {
		f.filled(list, f.measure, f.total, unit, give)
	}
	if !sum || borne {
		if l := loosely(f.axis, f.measure, list, f.total, unit); l != nil {
			f.add(l, 0, 0, cost)
		}
	}
	return single
}
