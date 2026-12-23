package library

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"candle/pine"
)

var writeReport = flag.Bool("report", false, "write check/report.tsv (id, plots, cases, values, worst error), which check/make_docs.py turns into docs/INDICATORS.md")

var everyBar = flag.Bool("full", false, "compare every bar, with check/full.txt from check/reference.py --full")

const tolerance = 1e-9

// looser lists the plots that cannot meet the tolerance, with the reason.
var looser = map[string]struct {
	tol float64
	why string
}{}

type refCase struct {
	id, label, fixture string
	inputs             map[string]any
	series             map[string][]float64 // the last bars
	events             map[string]map[int]float64
	objects            map[string][][]float64
}

// readExpected reads what check/reference.py wrote. A case starts with
// "@ id label fixture inputs"; then come its rows: "p" the last values of a
// plot, "e" every bar on which a plot is not zero, "o" drawings or trades.
func readExpected(t *testing.T) []*refCase {
	name := "expected.txt"
	if *everyBar {
		name = "full.txt"
	}
	file, err := os.Open(filepath.Join("check", name))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	var out []*refCase
	sc := bufio.NewScanner(file)
	sc.Buffer(nil, 1<<22)
	for sc.Scan() {
		line := sc.Text()
		if rest, ok := strings.CutPrefix(line, "@ "); ok {
			p := strings.SplitN(rest, " ", 4)
			c := &refCase{id: p[0], label: p[1], fixture: p[2], series: map[string][]float64{}, events: map[string]map[int]float64{}, objects: map[string][][]float64{}}
			if err := json.Unmarshal([]byte(p[3]), &c.inputs); err != nil {
				t.Fatal(err)
			}
			out = append(out, c)
			continue
		}
		c := out[len(out)-1]
		name, body, _ := strings.Cut(line[2:], "\t")
		switch line[0] {
		case 'p':
			for _, v := range fields(body, " ") {
				c.series[name] = append(c.series[name], parseNum(v))
			}
		case 'e':
			c.events[name] = map[int]float64{}
			for _, v := range fields(body, " ") {
				var at int
				k, x, _ := strings.Cut(v, ":")
				fmt.Sscan(k, &at)
				c.events[name][at] = parseNum(x)
			}
		case 'o':
			c.objects[name] = [][]float64{}
			for _, row := range fields(body, ";") {
				var r []float64
				for _, v := range fields(row, ",") {
					r = append(r, parseNum(v))
				}
				c.objects[name] = append(c.objects[name], r)
			}
		}
	}
	return out
}

// relErr is how far got is from want, against the size of want. A value that is
// tiny next to the series it is from (a difference about to cross zero) is held
// against a millionth of the series' size instead.
// Over a whole series (-full) values come closer to zero than any rounding error
// can follow, so a thousandth is taken there.
func relErr(got, want, scale float64) float64 {
	if *everyBar {
		scale *= 1000
	}
	if math.IsNaN(got) && math.IsNaN(want) || got == want {
		return 0
	}
	if math.IsNaN(got) || math.IsNaN(want) {
		return math.Inf(1)
	}
	return math.Abs(got-want) / math.Max(math.Abs(want), scale*1e-6)
}

func maxAbs(v []float64) float64 {
	m := 0.0
	for _, x := range v {
		if a := math.Abs(x); a > m && !math.IsInf(a, 0) {
			m = a
		}
	}
	return m
}

func TestAgainstReference(t *testing.T) {
	fx := loadFixtures(t)
	type result struct {
		plots         map[string]bool
		cases, values int
		worst         float64
	}
	results := map[string]*result{}
	for _, c := range readExpected(t) {
		e, ok := Get(c.id)
		if !ok {
			t.Errorf("reference.py has %s, the library has not", c.id)
			continue
		}
		t.Run(c.id+"/"+c.label+"/"+c.fixture, func(t *testing.T) {
			s := compile(t, e)
			vals, err := inputValues(s, c.inputs)
			if err != nil {
				t.Fatal(err)
			}
			f := fx[c.fixture]
			m := run(s, f, vals)
			if m.Err != nil {
				t.Fatal(m.Err)
			}
			r := results[c.id]
			if r == nil {
				r = &result{plots: map[string]bool{}}
				results[c.id] = r
			}
			r.cases++
			note := func(name string, at int, got, want, scale float64) bool {
				d := relErr(got, want, scale)
				if !math.IsNaN(want) {
					r.values++
				}
				r.worst = math.Max(r.worst, d)
				tol := tolerance
				if l, ok := looser[c.id+"/"+name]; ok {
					tol = l.tol
				}
				if d > tol {
					t.Errorf("%s at %d: %.15g, the reference has %.15g (error %.2g)", name, at, got, want, d)
					return false
				}
				return true
			}
			got, n := series(s, m), len(f.bars)
			for name, want := range c.series {
				g, ok := got[name]
				if !ok {
					t.Errorf("no plot %q", name)
					continue
				}
				r.plots[name] = true
				scale := maxAbs(want)
				warm := !*everyBar
				for k, w := range want {
					if warm = warm || !math.IsNaN(w); !warm {
						continue // the engine may start a little earlier
					}
					at := n - len(want) + k
					if !note(name, at, g[at], w, scale) {
						break
					}
				}
			}
			for name, want := range c.events {
				g, ok := got[name]
				if !ok {
					t.Errorf("no plot %q", name)
					continue
				}
				r.plots[name] = true
				for at := range n {
					v := g[at]
					if math.IsNaN(v) {
						v = 0
					}
					if !note(name, at, v, want[at], 1) {
						break
					}
				}
			}
			objs := objects(m)
			for name, want := range c.objects {
				g := objs[name]
				r.plots[name] = true
				if len(g) != len(want) {
					t.Errorf("%d %s, the reference has %d: %v, %v", len(g), name, len(want), head(g), head(want))
					continue
				}
				// The order of drawing is not part of the check.
				sortRows(g)
				sortRows(want)
			rows:
				for i := range want {
					for k := range want[i] {
						if !note(name, i, g[i][k], want[i][k], 1) {
							break rows
						}
					}
				}
			}
			for _, name := range uncovered(s, c) {
				if c.label == "default" {
					t.Errorf("the reference says nothing of plot %q", name)
				}
			}
		})
	}
	for _, e := range All() {
		if results[e.ID] == nil {
			t.Errorf("%s has no reference", e.ID)
		}
	}
	if *writeReport {
		ids := make([]string, 0, len(results))
		for id := range results {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		var b strings.Builder
		for _, id := range ids {
			r := results[id]
			fmt.Fprintf(&b, "%s\t%d\t%d\t%d\t%.2g\n", id, len(r.plots), r.cases, r.values, r.worst)
		}
		if err := os.WriteFile(filepath.Join("check", "report.tsv"), []byte(b.String()), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func head(rows [][]float64) [][]float64 { return rows[:min(len(rows), 4)] }

func sortRows(rows [][]float64) {
	sort.SliceStable(rows, func(i, j int) bool {
		for k := range min(len(rows[i]), len(rows[j])) {
			a, b := rows[i][k], rows[j][k]
			if math.Abs(a-b) > 1e-7 {
				return a < b
			}
		}
		return false
	})
}

// uncovered are the plots of a script the case does not check.
func uncovered(s *pine.Script, c *refCase) []string {
	var out []string
	for _, p := range s.Plots {
		_, a := c.series[p.Title]
		_, b := c.events[p.Title]
		if !a && !b {
			out = append(out, p.Title)
		}
	}
	return out
}
