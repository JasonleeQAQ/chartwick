package segments

import (
	"cmp"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"
)

// renamed gives a part one name in all reports, that of the newest, where two
// reports have the same figure to the last digit for each period both have,
// under two names: then only its name is another. No report may have both.
func renamed(list []chosen) map[string]string {
	byDate := slices.Clone(list)
	slices.SortStableFunc(byDate, func(a, b chosen) int { return cmp.Compare(b.r.Filed, a.r.Filed) })
	to := map[string]string{}
	for i, a := range byDate { // a is the newer one
		for _, b := range byDate[i+1:] {
			for _, old := range b.s.Keys {
				if a.s.V[old] != nil || to[old] != "" {
					continue
				}
				var like []string
				for _, k := range a.s.Keys {
					if identical(b.s.V[old], a.s.V[k]) && !slices.ContainsFunc(byDate, func(c chosen) bool { return c.s.V[old] != nil && c.s.V[k] != nil }) {
						like = append(like, k)
					}
				}
				if len(like) == 1 && !slices.Contains(slices.Collect(maps.Values(to)), like[0]) {
					to[old] = like[0]
				}
			}
		}
	}
	for old := range to {
		for n := 0; to[to[old]] != "" && n < len(to); n++ {
			to[old] = to[to[old]]
		}
	}
	return to
}

// under is the split with those names.
func (s Split) under(names map[string]string) Split {
	s.Keys, s.V = slices.Clone(s.Keys), maps.Clone(s.V)
	for i, k := range s.Keys {
		if name := names[k]; name != "" && s.V[name] == nil {
			s.Keys[i], s.V[name] = name, s.V[k]
			delete(s.V, k)
		}
	}
	return s
}

// identical is whether two reports have the same figures, of at least four
// digits, for every period both have.
func identical(a, b map[Period]float64) bool {
	n := 0
	for p, x := range a {
		y, ok := b[p]
		switch {
		case !ok:
		case x != y:
			return false
		case digits(x) >= 4:
			n++
		}
	}
	return n > 0
}

func digits(v float64) int {
	s := strings.Trim(strconv.FormatFloat(math.Abs(v), 'f', -1, 64), "0.")
	return len(strings.ReplaceAll(s, ".", ""))
}

// compare gives the periods two reports have the same and another figure for.
// What is another by next to nothing of the company is the same.
func compare(a, b, total map[Period]float64, same float64) (agree, differ []Period) {
	for p, x := range a {
		if y, ok := b[p]; ok {
			if math.Abs(x-y) <= max(same*max(math.Abs(x), math.Abs(y)), same*math.Abs(total[p])/10, 1) {
				agree = append(agree, p)
			} else {
				differ = append(differ, p)
			}
		}
	}
	return agree, differ
}

// history knows when a part was regrouped: between the filing of a report and
// that of a later one which has another figure for the same period.
type history struct {
	same  float64
	list  []chosen
	spans map[string][][2]string // by part, from (without) and until (with)
}

func (h *history) of(key string) [][2]string {
	if s, ok := h.spans[key]; ok {
		return s
	}
	type finding struct {
		span [2]string
		of   []Period
	}
	var changed, stayed []finding
	for i, a := range h.list {
		for _, b := range h.list[:i] {
			if a.r.Filed == b.r.Filed || a.s.gross != b.s.gross || a.s.V[key] == nil || b.s.V[key] == nil {
				continue
			}
			span := [2]string{min(a.r.Filed, b.r.Filed), max(a.r.Filed, b.r.Filed)}
			switch same, other := compare(a.s.V[key], b.s.V[key], a.s.Total, h.same); {
			case len(other) > 0:
				changed = append(changed, finding{span, other})
			case len(same) > 0:
				stayed = append(stayed, finding{span, same})
			}
		}
	}
	spans := make([][2]string, len(changed))
	for i, x := range changed {
		// Narrower by what is known to have stayed, of the same time: a year can
		// be as it was where its quarters are not.
		c := &spans[i]
		*c = x.span
		for again := true; again; {
			again = false
			for _, y := range stayed {
				s := y.span
				if !slices.ContainsFunc(y.of, func(p Period) bool { return slices.ContainsFunc(x.of, p.within) }) {
					continue
				}
				if s[0] <= c[0] && s[1] > c[0] && s[1] < c[1] {
					c[0], again = s[1], true
				}
				if s[1] >= c[1] && s[0] < c[1] && s[0] > c[0] {
					c[1], again = s[0], true
				}
			}
		}
	}
	h.spans[key] = fewest(spans)
	return h.spans[key]
}

// fewest are the times that explain all changes with as few of them as can be:
// each quarter's report shows by itself that a part became another one within
// a year, and they all show the same change.
func fewest(spans [][2]string) (out [][2]string) {
	slices.SortFunc(spans, func(a, b [2]string) int { return cmp.Or(cmp.Compare(a[1], b[1]), cmp.Compare(a[0], b[0])) })
	for _, s := range spans {
		if n := len(out); n > 0 && s[0] < out[n-1][1] {
			out[n-1][0] = max(out[n-1][0], s[0])
			continue
		}
		out = append(out, s)
	}
	return out
}

// regrouped is whether the part was made anew between two filings: by the first
// one that is known to have it otherwise.
func (h *history) regrouped(key, a, b string) bool {
	return h.between(key, a, b, func(s [2]string, a, b string) bool { at := h.first(s); return a < at && at <= b })
}

// first is the filing that has it anew, of those that may be: the one of the
// first quarter of a year, when companies do such things, or else the last.
func (h *history) first(change [2]string) string {
	at := change[1]
	for _, c := range h.list {
		if f := c.r.Filed; !c.r.yearly() && f > change[0] && f < at && !slices.ContainsFunc(slices.Collect(maps.Keys(c.s.Total)), func(p Period) bool { return !p.isQuarter() }) {
			at = f
		}
	}
	return at
}

// doubtful is whether it may have been.
func (h *history) doubtful(key, a, b string) bool {
	return h.between(key, a, b, func(s [2]string, a, b string) bool { return s[0] < b && s[1] > a })
}

func (h *history) between(key, a, b string, is func(change [2]string, a, b string) bool) bool {
	if a == b || isOther(key) { // those are what is left, every time anew
		return false
	}
	a, b = min(a, b), max(a, b)
	for _, x := range h.list {
		for _, y := range h.list {
			if x.r.Filed == a && y.r.Filed == b && x.s.gross == y.s.gross {
				if same, other := compare(x.s.V[key], y.s.V[key], x.s.Total, h.same); len(same) > 0 && len(other) == 0 {
					return false
				}
			}
		}
	}
	return slices.ContainsFunc(h.of(key), func(s [2]string) bool { return is(s, a, b) })
}

// likeBefore is false where a part would have another share of the last quarter
// than of any before it in the year, by much: then the yearly report divides
// the company in another way under the same names, as Coca-Cola's of 2025.
func likeBefore(list []chosen, nine chosen, whole, told map[string]float64, so Period, year float64) bool {
	const most = 0.1
	rest := year - nine.s.Total[so]
	for key, x := range whole {
		low, high := told[key]/nine.s.Total[so], told[key]/nine.s.Total[so]
		for _, c := range list {
			for p, v := range c.s.V[key] {
				if t := c.s.Total[p]; p.isQuarter() && p.Start >= so.Start && p.End <= so.End && t > 0 {
					low, high = min(low, v/t), max(high, v/t)
				}
			}
		}
		if share := (x - told[key]) / rest; rest <= 0 || share < low-most || share > high+most {
			return false
		}
	}
	return true
}
