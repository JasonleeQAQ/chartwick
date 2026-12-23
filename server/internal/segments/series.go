package segments

import (
	"cmp"
	"context"
	"maps"
	"math"
	"slices"
	"strings"
)

// Report is one filing with its figures.
type Report struct {
	Form  string `json:"form"`
	Of    string `json:"of"`
	Filed string `json:"filed"`
	URL   string `json:"url"`
	Sheet Sheet  `json:"-"`
	// Parts are those of the sheet, for one that is looked at again and again.
	Parts *Parts `json:"-"`
}

func (r Report) yearly() bool { return strings.HasPrefix(r.Form, "10-K") }

// Row is a part over the periods, nil where it was not told.
type Row struct {
	// ID is the axis and the company's own name of the part; a part that was
	// regrouped is another one before that, with "#2" behind.
	ID   string `json:"id"`
	Name string `json:"name"`
	// Kind is "other" for eliminations and what is of no segment.
	Kind   string     `json:"kind,omitempty"`
	Values []*float64 `json:"values"`
	key    string
	gross  bool
	filed  string // of the report its oldest figure is from
}

// Break is between the period At and the one before it: the parts there are
// not the same ones.
type Break struct {
	At   int      `json:"at"`
	Gone []string `json:"gone"` // ids of rows that end there
	New  []string `json:"new"`  // and of those that begin
}

// View is one figure along one axis, the oldest period first.
type View struct {
	Axis    string     `json:"axis"`    // segment, product, region
	Measure string     `json:"measure"` // revenue, operating, pretax
	Period  string     `json:"period"`  // FY, FQ
	Ends    []string   `json:"ends"`
	Total   []*float64 `json:"total"`
	Rows    []Row      `json:"rows"`
	// Rest is the total less the parts, where that is more than rounding.
	Rest   []*float64 `json:"rest,omitempty"`
	Breaks []Break    `json:"breaks,omitempty"`
	// From is the report each period is from, by its place in the list; -1 for a
	// period that no report divides, or not as the ones around it.
	From []int `json:"from"`
	// Derived are last quarters: the year less its first nine months.
	Derived []bool `json:"derived,omitempty"`
}

const (
	keepYears    = 10
	keepQuarters = 16
	// A part whose figure for one and the same period changed by less is the
	// same part; to take one report from another it has to be closer.
	samePart   = 0.02
	sameProfit = 0.1 // costs are shared out anew all the time
	sameFigure = 0.002
)

// Known are the figures of the whole company in the statements of the program,
// by measure, kind of period (FY, FQ) and end.
type Known map[string]map[string]map[string]float64

type chosen struct {
	at int // in the list of reports
	r  Report
	s  Split
}

// Views are all that the reports tell, the newest report first.
func Views(reports []Report, known Known) (out []View, single bool) {
	parts := make([]*Parts, len(reports))
	for i, r := range reports {
		if parts[i] = r.Parts; parts[i] == nil {
			parts[i], _ = r.Sheet.Divide(context.Background())
		}
	}
	for _, axis := range []string{"segment", "product", "region"} {
		list := []string{"revenue"}
		if axis == "segment" {
			list = append(list, "operating", "pretax")
		}
		for _, measure := range list {
			if n := len(out); measure == "pretax" && n > 0 && out[n-1].Measure == "operating" {
				continue // one kind of profit is enough
			}
			splits := make([][]Split, len(reports))
			for i := range reports {
				one := false
				splits[i], one = parts[i].Splits(axis, measure)
				single = single || i == 0 && one
			}
			for _, period := range []string{"FY", "FQ"} {
				if v, ok := view(reports, splits, axis, measure, period, known); ok {
					out = append(out, v)
				}
			}
		}
	}
	return out, single
}

// choose takes from each report the split that is most like those of the
// reports taken before it: the same parts, with the same figures for the
// periods both have.
func choose(reports []Report, splits [][]Split, first func(Report) bool) (out []chosen, names map[string]string) {
	for _, pass := range []bool{true, false} {
		for i, r := range reports {
			if first(r) != pass || len(splits[i]) == 0 {
				continue
			}
			best, most := 0, 0.0
			for n, s := range splits[i] {
				score := 0.0
				for _, c := range out {
					if c.s.gross != s.gross {
						score -= 2
						continue
					}
					for _, k := range s.Keys {
						if c.s.V[k] == nil {
							continue
						}
						score++
						if a, d := compare(c.s.V[k], s.V[k], s.Total, samePart); len(a) > 0 && len(d) == 0 {
							score += 3
						}
					}
				}
				if n == 0 || score > most {
					best, most = n, score
				}
			}
			out = append(out, chosen{i, r, splits[i][best]})
		}
	}
	names = renamed(out)
	for i := range out {
		out[i].s = out[i].s.under(names)
	}
	return out, names
}

// column is a period with where its figures are from.
type column struct {
	end     string
	from    chosen
	v       map[string]float64
	total   float64
	derived bool
}

func view(reports []Report, splits [][]Split, axis, measure, period string, known Known) (View, bool) {
	yearly := period == "FY"
	list, names := choose(reports, splits, func(r Report) bool { return r.yearly() == yearly })
	h := &history{map[bool]float64{true: samePart, false: sameProfit}[measure == "revenue"], list, map[string][][2]string{}}
	offers := map[string][]column{}
	for _, c := range list {
		if c.r.yearly() != yearly {
			continue
		}
		for p, total := range c.s.Total {
			if yearly && !p.isYear() || !yearly && !p.isQuarter() {
				continue
			}
			if col := columnOf(c, p, total); len(col.v) > 1 || len(col.v) == 1 && axis == "region" {
				offers[p.End] = append(offers[p.End], col)
			}
		}
	}
	if !yearly {
		if len(offers) == 0 {
			return View{}, false
		}
		(&history{sameFigure, list, map[string][][2]string{}}).lastQuarters(splits, names, axis, offers)
		for end, list := range offers { // a year that was restated since is no measure of its last quarter
			offers[end] = slices.DeleteFunc(list, func(c column) bool {
				total, ok := known[measure][period][end]
				return ok && c.derived && math.Abs(c.total-total) > samePart*math.Abs(total)
			})
			if len(offers[end]) == 0 {
				delete(offers, end)
			}
		}
	}
	ends := slices.Sorted(maps.Keys(offers))
	for end, total := range known[measure][period] { // one between of which nothing can be said
		if len(ends) > 0 && end > ends[0] && end < ends[len(ends)-1] && offers[end] == nil {
			offers[end] = []column{{end: end, total: total, from: chosen{at: -1}}}
		}
	}
	ends = slices.Sorted(maps.Keys(offers))
	ends = ends[max(0, len(ends)-map[bool]int{true: keepYears, false: keepQuarters}[yearly]):]
	if len(ends) == 0 {
		return View{}, false
	}
	columns := make([]column, len(ends))
	for i := len(ends) - 1; i >= 0; i-- {
		all := offers[ends[i]]
		slices.SortStableFunc(all, func(a, b column) int { return cmp.Compare(b.from.r.Filed, a.from.r.Filed) })
		columns[i] = all[0]
		after := i + 1
		for after < len(ends) && columns[after].v == nil {
			after++
		}
		if after == len(ends) {
			continue
		}
		// The newest filing that divides the company as the period after this.
		most := math.Inf(-1)
		for _, c := range all {
			like := 0.0
			for k := range c.v {
				if _, ok := columns[after].v[k]; ok && c.from.s.gross == columns[after].from.s.gross && !h.regrouped(k, c.from.r.Filed, columns[after].from.r.Filed) {
					like++
				} else {
					like--
				}
			}
			if like > most {
				columns[i], most = c, like
			}
		}
	}
	return h.table(reports, columns, axis, measure, period, known), true
}

func columnOf(c chosen, p Period, total float64) column {
	col := column{end: p.End, from: c, total: total, v: map[string]float64{}}
	for _, k := range c.s.Keys {
		if v, ok := c.s.V[k][p]; ok {
			col.v[k] = v
		}
	}
	return col
}

// lastQuarters adds the quarters that no report tells of by itself: a year of
// a yearly report less the nine months of the quarterly one just before it.
// The two have to divide the company the same way, by all that is known.
func (h *history) lastQuarters(splits [][]Split, names map[string]string, axis string, offers map[string][]column) {
	for _, q := range h.list {
		if q.r.yearly() {
			continue
		}
		for nine := range q.s.Total {
			if n := Days(nine.Start, nine.End); n < 230 || n > 300 {
				continue
			}
			for _, k := range h.list {
				if late := Days(q.r.Filed, k.r.Filed); !k.r.yearly() || late < 2 || late > 230 {
					continue
				}
				if col, ok := h.lastQuarter(k, q, splits[k.at], names, nine, axis); ok {
					offers[col.end] = append(offers[col.end], col)
				}
			}
		}
	}
}

func (h *history) lastQuarter(k, q chosen, all []Split, names map[string]string, nine Period, axis string) (column, bool) {
	told := columnOf(q, nine, 0).v
	for _, s := range all {
		s = s.under(names)
		for year, total := range s.Total {
			if n := Days(nine.End, year.End); year.Start != nine.Start || !year.isYear() || n < 75 || n > 125 {
				continue
			}
			c := chosen{k.at, k.r, s}
			whole := columnOf(c, year, total)
			if s.gross != q.s.gross || !sameParts(whole.v, told) {
				continue
			}
			if s.Measure == "revenue" && !likeBefore(h.list, q, whole.v, told, nine, total) {
				return column{}, false
			}
			v := map[string]float64{}
			for key, x := range whole.v {
				d := x - told[key]
				if h.doubtful(key, q.r.Filed, k.r.Filed) || s.Measure == "revenue" && x > 0 && told[key] > 0 && d < 0 {
					return column{}, false
				}
				v[key] = d
			}
			return column{end: year.End, from: c, v: v, total: total - q.s.Total[nine], derived: true}, len(v) > 1 || axis == "region"
		}
	}
	return column{}, false
}

// sameParts is whether both have the same ones that are anything.
func sameParts(a, b map[string]float64) bool {
	for _, m := range [][2]map[string]float64{{a, b}, {b, a}} {
		for k, v := range m[0] {
			if _, ok := m[1][k]; !ok && v != 0 {
				return false
			}
		}
	}
	return len(a) > 0
}

// table puts the columns beside each other, a row for each part.
func (h *history) table(reports []Report, columns []column, axis, measure, period string, known Known) View {
	n := len(columns)
	out := View{Axis: axis, Measure: measure, Period: period, Rows: []Row{}, Total: make([]*float64, n), From: make([]int, n), Ends: make([]string, n)}
	var rows []*Row
	count := map[string]int{}
	rest, some := make([]*float64, n), false
	in := make([]map[*Row]bool, n)
	for i := n - 1; i >= 0; i-- {
		c := columns[i]
		in[i] = map[*Row]bool{}
		out.Ends[i], out.From[i] = c.end, c.from.at
		if c.v == nil {
			out.Total[i] = &c.total
			continue
		}
		sum := 0.0
		for _, key := range c.from.s.Keys {
			v, ok := c.v[key]
			if !ok {
				continue
			}
			sum += v
			at := len(rows) - 1 // the last of the name: one that ended does not come back
			for at >= 0 && rows[at].key != key {
				at--
			}
			if at < 0 || rows[at].gross != c.from.s.gross || h.regrouped(key, rows[at].filed, c.from.r.Filed) {
				count[key]++
				at = len(rows)
				rows = append(rows, &Row{ID: key, key: key, gross: c.from.s.gross, Values: make([]*float64, n)})
				if count[key] > 1 {
					rows[at].ID += "#" + string(rune('0'+min(count[key], 9)))
				}
			}
			r := rows[at]
			r.Values[i] = &v
			r.filed = c.from.r.Filed
			in[i][r] = v != 0
		}
		total := c.total
		if v, ok := known[measure][period][c.end]; ok {
			total = v
		}
		out.Total[i] = &total
		d := total - sum
		rest[i] = &d
		some = some || math.Abs(d) > slack(c.from.r.Sheet.unit(measure), len(c.v), total)
		if c.derived {
			if out.Derived == nil {
				out.Derived = make([]bool, n)
			}
			out.Derived[i] = true
		}
	}
	if some {
		out.Rest = rest
	}
	rows = slices.DeleteFunc(rows, func(r *Row) bool {
		return !slices.ContainsFunc(r.Values, func(v *float64) bool { return v != nil && *v != 0 })
	})
	for was, i := 0, 1; i < n; i++ {
		if columns[i].v == nil {
			continue
		}
		before := was
		was = i
		b := Break{At: i, Gone: []string{}, New: []string{}}
		for _, r := range rows {
			if isOther(r.key) {
				continue
			}
			switch old, is := in[before][r], in[i][r]; {
			case old && !is && r.Values[i] == nil:
				b.Gone = append(b.Gone, r.ID)
			case is && !old && r.Values[before] == nil:
				b.New = append(b.New, r.ID)
			}
		}
		if len(b.Gone)+len(b.New) > 0 {
			out.Breaks = append(out.Breaks, b)
		}
	}
	for _, r := range rows {
		r.Name = nameOf(reports, r.key)
		if isOther(r.key) {
			r.Kind = "other"
		}
		out.Rows = append(out.Rows, *r)
	}
	slices.SortStableFunc(out.Rows, func(a, b Row) int { return cmp.Compare(a.Kind, b.Kind) })
	return out
}

func isOther(key string) bool {
	return strings.Contains(key, "C:") || strings.Contains(key, "Eliminat")
}

// Unnamed are the members in the rows that no report has a word for.
func Unnamed(reports []Report, views []View) map[string]bool {
	out := map[string]bool{}
	for _, v := range views {
		for _, r := range v.Rows {
			for _, piece := range strings.Split(r.key, "|") {
				m := piece[2:]
				if len(m) > 2 && !slices.ContainsFunc(reports, func(r Report) bool { return r.Sheet.Names[m] != "" }) {
					out[m] = true
				}
			}
		}
	}
	return out
}

// nameOf is what the newest report that has a word for it calls a part.
func nameOf(reports []Report, key string) string {
	word := func(member string) string {
		for _, r := range reports {
			if s := r.Sheet.Names[member]; s != "" {
				return s
			}
		}
		return spelled(member)
	}
	pieces := strings.Split(key, "|")
	last := pieces[len(pieces)-1]
	name := word(last[2:])
	if strings.HasPrefix(last, "C:") && len(pieces) > 1 {
		name = word(pieces[len(pieces)-2][2:]) + " · " + name
	}
	return name
}
