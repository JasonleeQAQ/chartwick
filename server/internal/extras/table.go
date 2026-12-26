package extras

import (
	"bytes"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	maxHead   = 200 // letters of a value in a head
	maxField  = 200 // letters of a field; who reads the table may allow fewer
	maxFaults = 5   // lines that are named; of the others it is said how many there are
)

// Table is a text of the folder with one thing a line, its fields apart by tabs.
// Before the first of these lines stands the head: "# source: …" and "# date:
// 2026-01-31" must be in it, whoever reads the table may know more keys. Every
// other line that begins with # is a remark.
type Table struct {
	Source string
	Date   string // 2006-01-02
	Head   map[string][]string
	Rows   []TableRow
	Faults Faults
}

// TableRow is a line, its fields without the blanks around them.
type TableRow struct {
	Line   int
	fields []string
}

// Field is the i-th field, "" for one that the line ends before.
func (r TableRow) Field(i int) string {
	if i < len(r.fields) {
		return r.fields[i]
	}
	return ""
}

// Faults are lines that are left out, or something else that is.
type Faults struct {
	lines int
	named []string
}

// Add leaves the line out, and says why.
func (f *Faults) Add(line int, why string) {
	if f.lines++; len(f.named) < maxFaults {
		f.named = append(f.named, fmt.Sprintf("line %d: %s", line, why))
	}
}

// Err is what to tell of them in one line, nil for none.
func (f *Faults) Err() error {
	if f.lines == 0 {
		return nil
	}
	what := "1 line is left out"
	if f.lines > 1 {
		what = fmt.Sprintf("%d lines are left out", f.lines)
	}
	text := what + ": " + strings.Join(f.named, "; ")
	if more := f.lines - len(f.named); more > 0 {
		text += fmt.Sprintf("; and %d more", more)
	}
	return errors.New(text)
}

// ReadTable reads a table with up to rows lines of up to fields fields, and the
// keys of the head besides source and date. A line that is no good is among the
// faults; with an error the head is broken, and nothing of the file is to be used.
func ReadTable(data []byte, rows, fields int, keys ...string) (*Table, error) {
	t := &Table{Head: map[string][]string{}}
	data = bytes.TrimPrefix(data, []byte("\ufeff")) // some editors put it there
	n, over := 0, 0
	for text := range strings.Lines(string(data)) {
		n++
		text = strings.TrimRight(text, "\r\n")
		if note, ok := strings.CutPrefix(text, "#"); ok {
			if len(t.Rows) > 0 || t.Faults.lines > 0 {
				continue
			}
			key, value, _ := strings.Cut(note, ":")
			key, value = strings.ToLower(strings.TrimSpace(key)), strings.TrimSpace(value)
			if key != "source" && key != "date" && !slices.Contains(keys, key) {
				continue
			}
			if value == "" || !Plain(value, maxHead) {
				return nil, fmt.Errorf("line %d: %s is empty, too long or has signs that cannot be shown", n, key)
			}
			t.Head[key] = append(t.Head[key], value)
			continue
		}
		if strings.TrimSpace(text) == "" {
			continue
		}
		if len(t.Rows) == 0 && t.Faults.lines == 0 {
			if err := t.head(); err != nil {
				return nil, err
			}
		}
		if len(t.Rows) == rows {
			if over++; over == 1 {
				t.Faults.Add(n, fmt.Sprintf("there are more than %d, the rest is left out", rows))
			} else {
				t.Faults.lines++
			}
			continue
		}
		row := TableRow{Line: n, fields: strings.Split(text, "\t")}
		if len(row.fields) > fields {
			t.Faults.Add(n, fmt.Sprintf("more than %d fields", fields))
			continue
		}
		good := true
		for i, f := range row.fields {
			row.fields[i] = strings.Trim(f, " ")
			good = good && Plain(row.fields[i], maxField)
		}
		if !good {
			t.Faults.Add(n, "a field is too long or has signs that cannot be shown")
			continue
		}
		t.Rows = append(t.Rows, row)
	}
	if len(t.Rows) == 0 && t.Faults.lines == 0 {
		if err := t.head(); err != nil {
			return nil, err
		}
	}
	return t, nil
}

func (t *Table) head() error {
	for _, key := range []string{"source", "date"} {
		if n := len(t.Head[key]); n != 1 {
			return fmt.Errorf("its head has to have one line \"# %s: …\", and has %d", key, n)
		}
	}
	t.Source, t.Date = t.Head["source"][0], t.Head["date"][0]
	if _, err := time.Parse(time.DateOnly, t.Date); err != nil {
		return errors.New("the date in its head is not written as 2026-01-31")
	}
	return nil
}

// Plain is whether text is of at most so many letters, all of which can be seen:
// no control characters, and none that turn the direction of what follows.
func Plain(text string, most int) bool {
	return utf8.ValidString(text) && utf8.RuneCountInString(text) <= most &&
		!strings.ContainsFunc(text, func(r rune) bool { return unicode.IsControl(r) || unicode.In(r, unicode.Cf, unicode.Zl, unicode.Zp) })
}
