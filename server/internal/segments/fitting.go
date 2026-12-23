package segments

import (
	"maps"
	"math"
	"slices"
	"strings"
)

// sold is what segments sold to each other, where that is no elimination but
// the sum of it: written once more with the other sign, it adds up too.
func sold(it item) bool {
	return strings.HasPrefix(it.key, "C:Inter") && slices.ContainsFunc(slices.Collect(maps.Values(it.v)), func(v float64) bool { return v > 0 })
}

// borneOut is whether the filing itself has the sum of the segments, all of
// them or in one kind of revenue, where a segment is a sum of ours.
func (s Sheet) borneOut(list []item, measure string, unit float64) bool {
	sum, n := map[Period]float64{}, map[Period]int{}
	for _, it := range list {
		for p, v := range it.v {
			if !it.other {
				sum[p], n[p] = sum[p]+v, n[p]+1
			}
		}
	}
	said := map[string]map[Period]bool{}
	for _, f := range s.Facts {
		if measureOf[f.Tag] != measure || len(f.On) != 1 || !neutral(f.On["C"]) || f.On["C"] == "" && f.On["P"] == "" {
			continue
		}
		p, key := Period{f.Start, f.End}, keyOf(f.On)
		if n[p] < 2 {
			continue
		}
		if said[key] == nil {
			said[key] = map[Period]bool{}
		}
		said[key][p] = math.Abs(sum[p]-f.V) <= slack(unit, n[p], f.V)
	}
	for _, m := range said {
		if len(m) == len(sum) && !slices.Contains(slices.Collect(maps.Values(m)), false) {
			return true
		}
	}
	return false
}

// runs gives every stretch of the list that adds up to the total; where there
// is none, the list without one, two or three of another table.
func (d *division) runs(list []item, total map[Period]float64, unit float64, give func(l []item, matched, compared int) bool) bool {
	periods := newestFirst(total, list)
	all := sumsOf(list, periods)
	found := false
	for n := len(list); n >= 2; n-- {
		for a := 0; a+n <= len(list); a++ {
			if d.over(len(periods)) {
				return found
			}
			m, c, ok := fits(func(k int) (float64, int) { return all.v[k][a+n] - all.v[k][a], all.n[k][a+n] - all.n[k][a] }, periods, total, unit, n)
			// All there is, right in the newest period: the others lack something
			// that the filing itself has in no part, as Boeing's concessions.
			if ok || m > 0 && n == len(list) {
				found = give(list[a:a+n], m, c) || found
			}
		}
	}
	if found || len(list) < 4 || len(periods) < 2 {
		return found
	}
	n := len(list)
	try := func(out ...int) bool {
		if d.over(len(out) * len(periods)) {
			return true
		}
		m, c, ok := fits(func(k int) (float64, int) {
			v, count := all.v[k][n], all.n[k][n]
			for _, i := range out {
				if x, has := list[i].v[periods[k]]; has {
					v, count = v-x, count-1
				}
			}
			return v, count
		}, periods, total, unit, n-len(out))
		if !ok || m < 2 {
			return false
		}
		var left []item
		for i, it := range list {
			if !slices.Contains(out, i) {
				left = append(left, it)
			}
		}
		return give(left, m, c)
	}
	for i := range n {
		if try(i) {
			return true
		}
	}
	for i := range n {
		for j := range i {
			if try(i, j) {
				return true
			}
		}
	}
	for i := range n {
		for j := range i {
			for k := range j {
				if try(i, j, k) {
					return true
				}
			}
		}
	}
	return false
}

// filled puts beside products that divide some segments the other segments as
// they are: "Search, YouTube, … and Cloud". The products have to be the sum of
// those segments.
func (d *division) filled(list []item, measure string, total map[Period]float64, unit float64, give func(l []item, matched, compared int) bool) {
	by := d.splits[way{"segment", measure}]
	if len(by) == 0 || len(by[0].Keys) > 10 || len(list) < 2 {
		return
	}
	var parts []item
	for _, k := range by[0].Keys {
		parts = append(parts, item{key: k, v: by[0].V[k]})
	}
	periods := newestFirst(total, list)
	all := sumsOf(list, periods)
	for n := len(list); n >= 2; n-- {
		for a := 0; a+n <= len(list); a++ {
			for set := 1; set < 1<<len(parts)-1; set++ {
				if d.over(2 * len(parts) * len(periods)) {
					return
				}
				var rest []item
				inside := map[Period]float64{}
				for i, it := range parts {
					if set&(1<<i) == 0 {
						rest = append(rest, it)
						continue
					}
					for p, v := range it.v {
						inside[p] += v
					}
				}
				m, c, ok := fits(func(k int) (float64, int) { return all.v[k][a+n] - all.v[k][a], all.n[k][a+n] - all.n[k][a] }, periods, inside, unit, n+1)
				if !ok || m < c {
					continue
				}
				out := slices.Concat(list[a:a+n], rest)
				sum := sumsOf(out, periods)
				if m, c, ok := fits(func(k int) (float64, int) { return sum.v[k][len(out)], sum.n[k][len(out)] }, periods, total, unit, len(out)); ok {
					give(out, m, c)
				} else {
					give(out, 0, 0)
				}
				return
			}
		}
	}
}

// nearly is how far parts may be from the whole and still be all there are.
const nearly = 0.03

// loosely are parts that do not add up to the total but are no nonsense
// either; the difference is shown beside them.
func loosely(axis, measure string, list []item, total map[Period]float64, unit float64) []item {
	list = slices.DeleteFunc(slices.Clone(list), func(it item) bool { return it.other })
	periods := newestFirst(total, list)
	if len(periods) == 0 {
		return nil
	}
	all := sumsOf(list, periods)
	if axis == "segment" {
		v, t := all.v[0][len(list)], total[periods[0]]
		if len(list) < 2 || measure == "revenue" && (v < 0.5*t || v > 1.7*t) {
			return nil
		}
		return list
	}
	if measure != "revenue" {
		return nil
	}
	if v, n := all.v[0][len(list)], all.n[0][len(list)]; n > 1 && math.Abs(v/total[periods[0]]-1) < nearly {
		return list // what a loss on hedging or a concession to a customer takes off is in no part
	}
	var best []item
	most := 0.4 * total[periods[0]]
	for a := range list {
		for b := a + 1; b <= len(list); b++ {
			over := false
			for k, p := range periods {
				over = over || all.v[k][b]-all.v[k][a] > total[p]+slack(unit, b-a, total[p])
			}
			if axis == "product" && all.n[0][b]-all.n[0][a] < 2 {
				continue
			}
			if v := all.v[0][b] - all.v[0][a]; !over && v > most {
				best, most = list[a:b], v
			}
		}
	}
	return best
}

// complete is whether all together are about the company in every period: then
// none of them is a subtotal, whatever sums there are among them.
func complete(list []item, total map[Period]float64) bool {
	periods := newestFirst(total, list)
	all := sumsOf(list, periods)
	n := 0
	for k, p := range periods {
		if all.n[k][len(list)] < 2 {
			continue
		}
		if n++; math.Abs(all.v[k][len(list)]/total[p]-1) > nearly {
			return false
		}
	}
	return n > 0
}
