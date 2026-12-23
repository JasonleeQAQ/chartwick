package library

import (
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"candle/pine"
)

func compile(t *testing.T, e Entry) *pine.Script {
	t.Helper()
	s, err := pine.Compile(e.Pine)
	if err != nil {
		at := ""
		if pe, ok := err.(*pine.Error); ok {
			at = e.Pine[pe.Start:min(pe.End, len(e.Pine))]
			at += " (line " + strconv.Itoa(1+strings.Count(e.Pine[:pe.Start], "\n")) + ")"
		}
		t.Fatalf("compile: %v at %q", err, at)
	}
	return s
}

var idRE = regexp.MustCompile(`^[a-z][a-z0-9_]*$`)

func TestHeaders(t *testing.T) {
	names, _ := filepath.Glob("pine/*.pine")
	seen, titles := map[string]bool{}, map[string]string{}
	for _, name := range names {
		src, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		e, err := Parse(string(src))
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if !idRE.MatchString(e.ID) || e.ID+".pine" != filepath.Base(name) {
			t.Errorf("%s: id %q is not the file's name", name, e.ID)
		}
		if seen[e.ID] {
			t.Errorf("id %s is used twice", e.ID)
		}
		seen[e.ID] = true
		if other := titles[e.NameEN]; other != "" {
			t.Errorf("%s and %s have the same name %q", e.ID, other, e.NameEN)
		}
		titles[e.NameEN] = e.ID
		if !hasHan(e.NameZH) || !hasHan(e.DescZH) || !hasHan(e.Aliases) {
			t.Errorf("%s: name.zh, desc.zh and aliases need Chinese", e.ID)
		}
		if hasHan(e.NameEN) || hasHan(e.DescEN) || strings.Contains(strings.ToLower(e.Pine), "tradingview") {
			t.Errorf("%s: header text in the wrong language or with a product name", e.ID)
		}
	}
	if len(All()) != len(names) {
		t.Fatalf("All gives %d of %d scripts", len(All()), len(names))
	}
	for _, e := range All() {
		if got, ok := Get(e.ID); !ok || got.ID != e.ID {
			t.Errorf("Get(%q) fails", e.ID)
		}
	}
}

func hasHan(s string) bool {
	return strings.ContainsFunc(s, func(r rune) bool { return r >= 0x4e00 && r <= 0x9fff })
}

func TestScriptsRun(t *testing.T) {
	fx := loadFixtures(t)
	for _, e := range All() {
		t.Run(e.ID, func(t *testing.T) {
			s := compile(t, e)
			if s.Title != e.NameEN || s.Short != e.Short {
				t.Errorf("indicator(%q, %q) is not the header's %q, %q", s.Title, s.Short, e.NameEN, e.Short)
			}
			if s.IsStrategy != e.Strategy() {
				t.Errorf("category %q, strategy %v", e.Category, s.IsStrategy)
			}
			for _, w := range s.Warnings {
				t.Errorf("warning: %v", w)
			}
			checkInputs(t, s)
			plots := map[string]bool{}
			for _, p := range s.Plots {
				if plots[p.Title] || p.Title == "" || p.Title == "Plot" {
					t.Errorf("plot title %q is missing or used twice", p.Title)
				}
				plots[p.Title] = true
			}
			for _, name := range []string{"synth_1h", "stock_1d"} {
				f := fx[name]
				m := run(s, f, defaults(s))
				if m.Err != nil {
					t.Fatalf("%s: %v", name, m.Err)
				}
				// The first bars alone must not break it either.
				for _, n := range []int{1, 2, 40} {
					short := f
					short.bars = f.bars[:n]
					if m := run(s, short, defaults(s)); m.Err != nil {
						t.Fatalf("%s, first %d bars: %v", name, n, m.Err)
					}
				}
				for i, p := range s.Plots {
					for j, v := range m.Plots[i] {
						if math.IsInf(v, 0) {
							t.Fatalf("%s: plot %s is infinite on bar %d", name, p.Title, j)
						}
					}
				}
			}
		})
	}
}

func defaults(s *pine.Script) []float64 {
	vals := make([]float64, len(s.Inputs))
	for i, in := range s.Inputs {
		vals[i] = in.Def
	}
	return vals
}

func checkInputs(t *testing.T, s *pine.Script) {
	seen := map[string]bool{}
	hasSource := false
	for _, in := range s.Inputs {
		if seen[in.Title] {
			t.Errorf("two inputs called %q", in.Title)
		}
		seen[in.Title] = true
		hasSource = hasSource || in.Kind == "source"
		if in.Kind != "int" && in.Kind != "float" || len(in.NumOptions) > 0 {
			continue
		}
		if math.IsNaN(in.Min) || math.IsNaN(in.Max) || math.IsNaN(in.Step) || in.Min >= in.Max || in.Def < in.Min || in.Def > in.Max {
			t.Errorf("input %q: default %v, min %v, max %v, step %v", in.Title, in.Def, in.Min, in.Max, in.Step)
		}
	}
	if !hasSource && slices.Contains(sourceExpected, strings.ToLower(s.Short)) {
		t.Errorf("no source input")
	}
}

// Short titles whose usual version lets the source be chosen.
var sourceExpected = []string{
	"sma", "ema", "wma", "hma", "vwma", "smma", "dema", "tema", "alma", "kama", "lsma", "median", "bb", "%b", "bbw", "kc", "env",
	"vwap", "macd", "rsi", "tsi", "cci", "%r", "roc", "mom", "cmo", "ppo", "trix", "crsi", "mfi", "eom", "rci", "alligator", "bias",
}

// The page offers the figures of "financials" by the names the script has.
func TestFinancialsAreThoseOfThePage(t *testing.T) {
	page, err := os.ReadFile("../../../../web/src/indicators/figures.ts")
	if err != nil {
		t.Fatal(err)
	}
	e, _ := Get("financials")
	list := regexp.MustCompile(`"Item", options = \[(.*?)\]`).FindStringSubmatch(e.Pine)
	if list == nil {
		t.Fatal("no options")
	}
	var want, got []string
	want = strings.Split(strings.Trim(list[1], `"`), `", "`)
	for _, m := range regexp.MustCompile(`(?m)^    \['[A-Z_]+', '([^']+)'`).FindAllStringSubmatch(string(page), -1) {
		got = append(got, m[1])
	}
	if len(want) < 50 || !slices.Equal(want, got) {
		t.Errorf("the script has\n%q\nthe page\n%q", want, got)
	}
}

// The page of the economies opens its figures on the chart by the names the script has.
func TestTheEconomiesAreThoseOfThePage(t *testing.T) {
	page, err := os.ReadFile("../../../../web/src/features/economy/chart.ts")
	if err != nil {
		t.Fatal(err)
	}
	e, _ := Get("world_economy")
	list := regexp.MustCompile(`"Figure", options = \[(.*?)\]`).FindStringSubmatch(e.Pine)
	if list == nil {
		t.Fatal("no options")
	}
	codes := map[string]string{"GDP": "gdp"}
	for _, m := range regexp.MustCompile(`(?m)^    "([^"]+)" => "([^"]+)"$`).FindAllStringSubmatch(e.Pine, -1) {
		codes[m[1]] = m[2]
	}
	want := strings.Split(strings.Trim(list[1], `"`), `", "`)
	found := regexp.MustCompile(`(?m)^  '([a-z0-9-]+)': '([^']+)',$`).FindAllStringSubmatch(string(page), -1)
	if len(found) != len(want) || len(want) < 30 {
		t.Fatalf("the script has %d, the page %d", len(want), len(found))
	}
	for i, m := range found {
		if m[2] != want[i] || codes[m[2]] != m[1] {
			t.Errorf("%s is %q on the page; the script has %q for %q", m[1], m[2], want[i], codes[m[2]])
		}
	}
}

// The page offers the figures of "coin_figures" by the names the script has.
func TestCoinFiguresAreThoseOfThePage(t *testing.T) {
	page, err := os.ReadFile("../../../../web/src/indicators/coin-figures.ts")
	if err != nil {
		t.Fatal(err)
	}
	e, _ := Get("coin_figures")
	list := regexp.MustCompile(`"Figure", options = \[(.*?)\]`).FindStringSubmatch(e.Pine)
	if list == nil {
		t.Fatal("no options")
	}
	want := strings.Split(strings.Trim(list[1], `"`), `", "`)
	var got []string
	for _, m := range regexp.MustCompile(`(?m)^  \['[a-z]+', '([^']+)'`).FindAllStringSubmatch(string(page), -1) {
		got = append(got, m[1])
	}
	if len(want) != 9 || !slices.Equal(want, got) {
		t.Errorf("the script has\n%q\nthe page\n%q", want, got)
	}
}
