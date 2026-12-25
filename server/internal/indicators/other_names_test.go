package indicators

import (
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
	"testing"
)

const namesScript = "//@version=6\nindicator('Mine', 'M', overlay = true)\nlength = input.int(5, 'Length')\nplot(ta.sma(close, length))"

func TestOtherNames(t *testing.T) {
	for name, c := range map[string]struct {
		file     string
		want     map[string]string
		problems []string // what the lines about the file have in them, in any order
	}{
		"good": {"\ufeff# a remark\r\n\r\nmine:a = extra:trend\r\n  mine:b=lib:intraday_pivots  \nlib:gone = extra:trend",
			map[string]string{"mine:a": "extra:trend", "mine:b": "lib:intraday_pivots", "lib:gone": "extra:trend"}, nil},
		"lines that are none": {"mine:a extra:trend\nmine:b = \n= extra:trend\nmine:../c = extra:trend\nmine:d = extra:trend = x\nMINE:e = extra:trend\nmine:" + strings.Repeat("f", 65) + " = extra:trend\nmine:ok = extra:trend",
			map[string]string{"mine:ok": "extra:trend"}, []string{"line 1:", "line 2:", "line 3:", "line 4:", "line 5:", "line 6:", "line 7:"}},
		"scripts of the user's": {"user:x = extra:trend\nmine:a = user:x\nnative:tpo = extra:trend", map[string]string{}, []string{"line 1:", "line 2:", "line 3:"}},
		"twice":                 {"mine:a = extra:trend\nmine:a = lib:intraday_pivots", map[string]string{"mine:a": "extra:trend"}, []string{"line 2: line 1 has"}},
		"a circle":              {"mine:a = mine:b\nmine:b = mine:a\nmine:c = mine:c", map[string]string{}, []string{"line 1:", "line 2:", "line 3:"}},
		"two steps":             {"mine:a = mine:b\nmine:b = extra:trend", map[string]string{"mine:b": "extra:trend"}, []string{"line 1:"}},
		"of nothing":            {"mine:a = extra:none", map[string]string{}, []string{"mine:a: there is no extra:none"}},
		"of one that exists":    {"lib:intraday_pivots = extra:trend\nextra:trend = lib:intraday_pivots\n", map[string]string{}, []string{"line 1:", "line 2:"}},
		"of a listed one":       {"lib:intraday_pivots = extra:trend", map[string]string{}, []string{"lib:intraday_pivots: there is an indicator"}},
		"no text":               {"mine:a = extra:trend\n\xff\xfe", map[string]string{}, []string{"UTF-8"}},
		"too large":             {"mine:a = extra:trend\n" + strings.Repeat("#", maxNamesSize), map[string]string{}, []string{"larger"}},
		"empty":                 {"", map[string]string{}, nil},
	} {
		t.Run(name, func(t *testing.T) {
			e, f := engineWith(t, map[string]string{"trend.pine": namesScript, "names.txt": c.file})
			e.Prepare()
			if got := e.OtherNames(); !maps.Equal(got, c.want) {
				t.Errorf("got %v, want %v", got, c.want)
			}
			var lines []string
			for _, p := range f.Problems() {
				if strings.HasPrefix(p, namesFile) {
					lines = append(lines, p)
				}
			}
			for _, want := range c.problems {
				if !slices.ContainsFunc(lines, func(l string) bool { return strings.Contains(l, want) }) {
					t.Errorf("no line with %q in %q", want, lines)
				}
			}
			if len(lines) != len(c.problems) {
				t.Errorf("problems: %q", lines)
			}
			// An indicator is always found by its id.
			if _, src, ok := e.GetSource("extra:trend"); !ok || src != namesScript {
				t.Error("extra:trend is another script now")
			}
			if a, _, ok := e.GetSource("lib:intraday_pivots"); !ok || a == "Mine" {
				t.Error("lib:intraday_pivots is another script now")
			}
		})
	}
	var many strings.Builder
	for i := range maxNames + 10 {
		fmt.Fprintf(&many, "mine:a%d = extra:trend\n", i)
	}
	e, _ := engineWith(t, map[string]string{"trend.pine": namesScript, "names.txt": many.String()})
	if n := len(e.OtherNames()); n != maxNames {
		t.Errorf("%d names", n)
	}
}

// An indicator runs the same under each of its names, and is offered once.
func TestOtherNamesRun(t *testing.T) {
	e, _ := engineWith(t, map[string]string{"trend.pine": namesScript, "names.txt": "mine:trend = extra:trend\nmine:levels = lib:intraday_pivots"})
	run := func(id string) (*RunResult, error) {
		res, serr, err := e.Run(t.Context(), RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1D", ID: id})
		if serr != nil {
			t.Fatal(id, serr)
		}
		return res, err
	}
	for other, id := range e.OtherNames() {
		was, err1 := run(other)
		is, err2 := run(id)
		if err1 != nil || err2 != nil {
			t.Fatal(err1, err2)
		}
		if len(is.Plots) == 0 || !reflect.DeepEqual(was.Plots, is.Plots) || !reflect.DeepEqual(was.Inputs, is.Inputs) || was.Title != is.Title {
			t.Errorf("%s does not draw what %s does", other, id)
		}
	}
	for _, info := range e.ListIndicators("") {
		if strings.HasPrefix(info.ID, "mine:") {
			t.Errorf("%s is in the list", info.ID)
		}
	}
	if _, err := run("mine:other"); err == nil || !strings.Contains(err.Error(), "mine:other") {
		t.Errorf("a name of nothing: %v", err)
	}
}
