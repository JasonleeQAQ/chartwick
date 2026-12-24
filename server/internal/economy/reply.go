package economy

import (
	"context"
	"math"
	"slices"
)

// Entry is an indicator as the list has it.
type Entry struct {
	Indicator
	State
	Link string `json:"link"`
	Also string `json:"also,omitempty"` // a second office
}

// ListReply is what there is to look at.
type ListReply struct {
	Indicators []Entry  `json:"indicators"`
	Groups     []string `json:"groups"`
}

// List asks nobody.
func (s *Store) List() ListReply {
	s.load(Indicators)
	s.mu.Lock()
	defer s.mu.Unlock()
	out := ListReply{Indicators: make([]Entry, 0, len(Indicators)), Groups: Groups}
	for _, x := range Indicators {
		out.Indicators = append(out.Indicators, s.entry(x))
	}
	return out
}

func (s *Store) entry(x Indicator) Entry {
	e := Entry{Indicator: x, State: s.state(x), Link: LinkOf(x)}
	if x.also != "" {
		e.Also = Eurostat
	}
	return e
}

// IndicatorReply is one indicator for all countries.
type IndicatorReply struct {
	Entry
	Updated string            `json:"updated,omitempty"` // the day the office last changed something
	First   string            `json:"first,omitempty"`   // the period that `at` counts from: 2025, 2026-Q3 or 2026-11
	Last    string            `json:"last,omitempty"`
	Missing []string          `json:"missing,omitempty"` // areas whose own office did not answer
	Areas   map[string]Series `json:"areas"`
}

// Indicator is false for one that does not exist.
func (s *Store) Indicator(ctx context.Context, id string) (IndicatorReply, bool) {
	x := byID[id]
	if x == nil {
		return IndicatorReply{}, false
	}
	k, state := s.get(ctx, *x)
	s.mu.Lock()
	out := IndicatorReply{Entry: s.entry(*x), Areas: map[string]Series{}}
	s.mu.Unlock()
	out.State = state
	if k != nil { // a table is never changed once it is there
		out.Updated, out.First, out.Areas, out.Missing = k.Updated, nameOf(x.Step, k.First), k.Areas, k.Missing
		last := k.First
		for _, v := range k.Areas {
			last = max(last, k.First+v.At+len(v.V)-1)
		}
		out.Last = nameOf(x.Step, last)
	}
	return out, true
}

// Row is an indicator of one country.
type Row struct {
	ID       string   `json:"id"`
	Date     string   `json:"date,omitempty"` // the newest period with a value
	Value    *float64 `json:"value,omitempty"`
	PrevDate string   `json:"prevDate,omitempty"`
	Prev     *float64 `json:"prev,omitempty"`
	// Rank among the countries that have a value for that period, the highest
	// first; not for groups.
	Rank int `json:"rank,omitempty"`
	Of   int `json:"of,omitempty"`
	// Line is what came before and the value itself, one for each period.
	Line Values `json:"line,omitempty"`
	From string `json:"from"`
	State
}

// CountryReply is all that is known of a country.
type CountryReply struct {
	Code string `json:"code"`
	Rows []Row  `json:"rows"`
	Left int    `json:"left,omitempty"` // how many indicators are still to be read
}

// lineOf is how many periods the small history has.
func lineOf(step Step) int {
	switch step {
	case Month:
		return 37
	case Quarter:
		return 21
	default:
		return 21
	}
}

// Country has a row for each indicator, also for those without a value. What is
// missing is read one after the other: ask again while Left is not 0.
func (s *Store) Country(code string) (CountryReply, bool) {
	if !IsArea(code) {
		return CountryReply{}, false
	}
	s.load(Indicators)
	s.mu.Lock()
	s.want(Indicators, false)
	tables := make([]*kept, len(Indicators))
	out := CountryReply{Code: code, Rows: make([]Row, len(Indicators))}
	for i, x := range Indicators {
		tables[i] = s.have[x.ID]
		out.Rows[i] = Row{ID: x.ID, From: x.Source, State: s.state(x)}
		if tables[i] == nil && out.Rows[i].More {
			out.Left++
		}
	}
	s.mu.Unlock()
	for i, k := range tables {
		if k != nil {
			fill(&out.Rows[i], k.Table, code, Indicators[i].Step)
		}
	}
	return out, true
}

func fill(row *Row, t Table, code string, step Step) {
	a, ok := t.Areas[code]
	if !ok {
		return
	}
	if a.From != "" {
		row.From = a.From
	}
	i := len(a.V) - 1 // a series ends with a value
	for i >= 0 && math.IsNaN(a.V[i]) {
		i--
	}
	if i < 0 {
		return
	}
	n := t.First + a.At + i
	row.Date, row.Value = nameOf(step, n), new(a.V[i])
	for j := i - 1; j >= 0; j-- {
		if !math.IsNaN(a.V[j]) {
			row.PrevDate, row.Prev = nameOf(step, n-i+j), new(a.V[j])
			break
		}
	}
	row.Line = a.V[max(0, i+1-lineOf(step)) : i+1]
	if slices.Contains(Groups, code) {
		return
	}
	row.Rank = 1
	for other, b := range t.Areas {
		j := n - t.First - b.At
		if j < 0 || j >= len(b.V) || math.IsNaN(b.V[j]) || slices.Contains(Groups, other) {
			continue
		}
		row.Of++
		if b.V[j] > a.V[i] {
			row.Rank++
		}
	}
}
