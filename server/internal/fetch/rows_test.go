package fetch

import (
	"bytes"
	"errors"
	"io"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func all(t *Rows) ([][]string, error) {
	var out [][]string
	for {
		row, err := t.Next()
		if err == io.EOF {
			return out, nil
		}
		if err != nil {
			return nil, err
		}
		out = append(out, slices.Clone(row))
	}
}

func TestRows(t *testing.T) {
	got, err := all(RowsOf([]byte("\ufeff\"a, b\",\"say \"\"x\"\"\",\r\n\r\n\n1,,3\n\"\",x y\nlast")))
	want := [][]string{{"a, b", `say "x"`, ""}, {"1", "", "3"}, {"", "x y"}, {"last"}}
	if err != nil || !slices.EqualFunc(got, want, slices.Equal[[]string]) {
		t.Errorf("%v %q", err, got)
	}
	for name, text := range map[string]string{
		"a quote without an end": "\"a,b\nc,d\n", "text after a quote": "\"a\"b,c\n", "a long line": strings.Repeat("x", mostLine+1), "many cells": strings.Repeat(",", mostCells),
	} {
		if got, err := all(RowsOf([]byte(text))); !errors.Is(err, ErrForm) {
			t.Errorf("%s: %v %.80q", name, err, got)
		}
	}
	if _, err := all(ReadRows(strings.NewReader("a,b\nc,d\n"), 7)); !errors.Is(err, ErrForm) {
		t.Errorf("more than was allowed: %v", err)
	}
	if got, err := all(ReadRows(strings.NewReader("a,b\nc,d\n"), 8)); err != nil || len(got) != 2 {
		t.Errorf("%v %q", err, got)
	}
}

// The largest table that is allowed needs no more than one of its rows.
func TestRowsKeepNothing(t *testing.T) {
	body := bytes.Repeat([]byte(strings.Repeat(",", mostCells-1)+"\n"), 12<<20/mostCells)
	heap := func() uint64 {
		var m runtime.MemStats
		runtime.GC()
		runtime.ReadMemStats(&m)
		return m.HeapAlloc
	}
	before := heap()
	rows := RowsOf(body)
	for i := range 12 << 20 / mostCells {
		if row, err := rows.Next(); err != nil || len(row) != mostCells {
			t.Fatal(len(row), err)
		}
		if i%10_000 == 9_999 {
			if now := heap(); now > before+1<<20 {
				t.Fatalf("%d KB more after %d rows", (now-before)>>10, i+1)
			}
		}
	}
	runtime.KeepAlive(body)
}
