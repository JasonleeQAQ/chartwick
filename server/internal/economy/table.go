package economy

import (
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Values are those of one country, a period after the other; NaN, which is
// null in JSON, where nothing was published.
type Values []float64

func (v Values) MarshalJSON() ([]byte, error) {
	out := make([]byte, 0, 8*len(v)+2)
	out = append(out, '[')
	for i, x := range v {
		if i > 0 {
			out = append(out, ',')
		}
		if math.IsNaN(x) || math.IsInf(x, 0) {
			out = append(out, "null"...)
		} else if a := math.Abs(x); a >= 1e-4 && a < 1e18 {
			out = strconv.AppendFloat(out, x, 'f', -1, 64)
		} else {
			out = strconv.AppendFloat(out, x, 'g', -1, 64)
		}
	}
	return append(out, ']'), nil
}

func (v *Values) UnmarshalJSON(b []byte) error {
	var raw []*float64
	if err := json.Unmarshal(b, &raw); err != nil {
		return err
	}
	*v = make(Values, len(raw))
	for i, x := range raw {
		(*v)[i] = math.NaN()
		if x != nil {
			(*v)[i] = *x
		}
	}
	return nil
}

// Series is a country in a table.
type Series struct {
	At int    `json:"at"` // the period of the first value, counted from that of the table
	V  Values `json:"v"`
	// From is the office, where it is not the one of the indicator.
	From string `json:"from,omitempty"`
}

// Table is an indicator for all countries.
type Table struct {
	First int               `json:"first"` // the number of the first period
	Areas map[string]Series `json:"areas"`
	// Updated is the day the office last changed something, "" when it does
	// not say so.
	Updated string `json:"updated,omitempty"`
	// Missing are the areas whose own office did not answer: what is there of
	// them is from an earlier reading.
	Missing []string `json:"missing,omitempty"`
}

const (
	firstYear = 1960
	mostAreas = 320
)

// periodOf is the number of "2025", "2026-Q3" or "2026-11".
func periodOf(step Step, text string) (int, bool) {
	year, rest, _ := strings.Cut(text, "-")
	y, err := strconv.Atoi(year)
	if err != nil || y < firstYear || y > 2200 {
		return 0, false
	}
	switch step {
	case Year:
		return y, rest == ""
	case Quarter:
		q, err := strconv.Atoi(strings.TrimPrefix(rest, "Q"))
		return y*4 + q - 1, err == nil && strings.HasPrefix(rest, "Q") && q >= 1 && q <= 4
	default:
		m, err := strconv.Atoi(rest)
		return y*12 + m - 1, err == nil && len(rest) == 2 && m >= 1 && m <= 12
	}
}

// nameOf is the text of a period.
func nameOf(step Step, n int) string {
	switch step {
	case Year:
		return strconv.Itoa(n)
	case Quarter:
		return fmt.Sprintf("%d-Q%d", n/4, n%4+1)
	default:
		return fmt.Sprintf("%d-%02d", n/12, n%12+1)
	}
}

// periodAt is the period a moment is in.
func periodAt(step Step, t time.Time) int {
	n := step.perYear()
	return t.Year()*n + (int(t.Month())-1)*n/12
}

// builder collects values in any order.
type builder struct {
	step   Step
	last   int // no period after this one
	values map[string]map[int]float64
	from   map[string]string
}

func build(step Step, now time.Time) *builder {
	return &builder{step: step, last: periodAt(step, now), values: map[string]map[int]float64{}, from: map[string]string{}}
}

// add takes a value; what is no number, of no country or not of a period that
// can have been, is left out.
func (b *builder) add(area, period string, v float64) {
	code := codeOf(area)
	n, ok := periodOf(b.step, period)
	if code == "" || !ok || n > b.last || math.IsNaN(v) || math.IsInf(v, 0) || math.Abs(v) > 1e18 {
		return
	}
	if b.values[code] == nil {
		if len(b.values) >= mostAreas {
			return
		}
		b.values[code] = map[int]float64{}
	}
	b.values[code][n] = short(v)
}

// short leaves seven digits, which is more than anybody has measured.
func short(v float64) float64 {
	out, err := strconv.ParseFloat(strconv.FormatFloat(v, 'g', 7, 64), 64)
	if err != nil {
		return v
	}
	return out
}

func (b *builder) table() Table {
	first := math.MaxInt
	for _, m := range b.values {
		for n := range m {
			first = min(first, n)
		}
	}
	out := Table{First: first, Areas: map[string]Series{}}
	for code, m := range b.values {
		lo, hi := math.MaxInt, 0
		for n := range m {
			lo, hi = min(lo, n), max(hi, n)
		}
		s := Series{At: lo - first, V: make(Values, hi-lo+1), From: b.from[code]}
		for i := range s.V {
			v, ok := m[lo+i]
			if !ok {
				v = math.NaN()
			}
			s.V[i] = v
		}
		out.Areas[code] = s
	}
	return out
}

// keep puts in what an earlier reading had of the areas that are missing.
func (t *Table) keep(old Table) {
	first, gone := t.First, slices.Clone(t.Missing)
	if slices.Contains(gone, "EA") { // the rate of its members too
		for code := range euro {
			gone = append(gone, code)
		}
	}
	for _, code := range gone {
		if a, ok := old.Areas[code]; ok {
			first = min(first, old.First+a.At)
		}
	}
	for code, a := range t.Areas {
		a.At += t.First - first
		t.Areas[code] = a
	}
	t.First = first
	for _, code := range gone {
		if a, ok := old.Areas[code]; ok {
			a.At += old.First - first
			t.Areas[code] = a
		}
	}
}

// sound is whether a table from the disk can be used as it is.
func (t Table) sound(step Step) bool {
	low, high := firstYear*step.perYear(), 2200*step.perYear()
	if len(t.Areas) == 0 || len(t.Areas) > mostAreas || t.First < low || t.First > high {
		return false
	}
	for code, s := range t.Areas {
		if !IsArea(code) || s.At < 0 || len(s.V) == 0 || t.First+s.At+len(s.V) > high {
			return false
		}
	}
	return true
}
