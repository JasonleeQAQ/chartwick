package markets

import (
	"context"
	"math"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"chartwick/internal/provider"
	"chartwick/internal/stats"
)

func compare(t *testing.T, text string) Compare {
	t.Helper()
	c, err := ParseCompare(strings.Split(text, ":"))
	if err != nil {
		t.Fatalf("%s: %v", text, err)
	}
	return c
}

func TestConditionsThatAreRefused(t *testing.T) {
	for _, text := range []string{
		"price:gt", "price:gt:", "price:above:3", "price:gt:3:2", "price:gt:NaN", "price:gt:Inf", "nothing:gt:3", "candles:gt:3",
		"price:gt:rsi", "price:gt:pct", "cap:gt:price", "rsi:out:30", "rsi:out:70,30", "rsi:out:30,", "price:out:ema.50,ema.20",
		"cap:up:3", "price:up:open", "price:up:ema.50:0", "price:up:ema.50:11", "price:up:ema.50:x", "price:gt:ema.1", "price:gt:ema.201",
		"price:gt:ema.050", "price:gt:ema.+50", "rsi.101:gt:50", "macd.5:gt:0", "price.5:gt:0", "price:gt:ema.50:1:1",
		"price:gt:ema.50:0", "price:gt:ema.50:-5", "price:gt:ema.50:1001", "price:gt:ema.50:x", "price:gt:ema.50:NaN", "price:lt:ema.50:100", "price:ge:ema.50:5", "pct:gt:gap:5", "macd:gt:macdSignal:5",
	} {
		if c, err := ParseCompare(strings.Split(text, ":")); err == nil {
			t.Errorf("%s: %+v", text, c)
		}
	}
}

func TestCompare(t *testing.T) {
	v := func(x float64) *float64 { return &x }
	r := &Row{Price: v(101.5), Open: v(101.499), High: v(104), PE: v(20.04), lines: map[string][]float64{"ema.50": {99, 101.5}, "sma.200": {math.NaN(), math.NaN()}}}
	for text, want := range map[string]string{
		"price:gt:101.5": "no", "price:ge:101.5": "yes", "price:lt:101.5": "no", "price:le:101.5": "yes", "price:gt:-3": "yes",
		"pe:eq:20": "yes", "pe:eq:20.0": "yes", "pe:eq:20.04": "yes", "pe:eq:20.1": "no", "pe:eq:21": "no",
		"pe:out:10,20": "yes", "pe:out:20,30": "no", "pe:out:21,30": "yes",
		"price:gt:ema.50": "no", "price:ge:ema.50": "yes", "price:eq:open": "yes", "price:eq:high": "no", "high:gt:ema.50": "yes",
		"price:gt:sma.200": "unknown", "price:gt:sma.100": "unknown", "price:gt:low": "unknown", "low:lt:3": "unknown", "ema.50:gt:100": "yes",
		"high:gt:ema.50:2": "yes", "high:gt:ema.50:3": "no", "price:lt:high:2": "yes", "price:lt:high:2.5": "no", "price:gt:low:2": "unknown",
	} {
		in, known := compare(t, text).meets(r)
		if got := map[[2]bool]string{{true, true}: "yes", {false, true}: "no", {false, false}: "unknown"}[[2]bool{in, known}]; got != want {
			t.Errorf("%s: %s, not %s", text, got, want)
		}
	}
}

func TestCrosses(t *testing.T) {
	nan := math.NaN()
	line := func(last ...float64) []float64 { // eleven, the older ones as the first
		out := slices.Repeat([]float64{last[0]}, crossBars+1-len(last))
		return append(out, last...)
	}
	for _, c := range []struct {
		text  string
		x, y  []float64
		in, k bool
	}{
		{"price:up:ema.50", line(9, 11), line(10, 10), true, true},
		{"price:up:ema.50", line(10, 11), line(10, 10), true, true}, // from the line itself
		{"price:up:ema.50", line(9, 10), line(10, 10), false, true}, // onto it only
		{"price:up:ema.50", line(11, 12), line(10, 10), false, true},
		{"price:down:ema.50", line(11, 9), line(10, 10), true, true},
		{"price:down:ema.50", line(9, 11), line(10, 10), false, true},
		{"price:up:ema.50", line(9, 11, 12), line(10, 10, 10), false, true}, // the day before
		{"price:up:ema.50:2", line(9, 11, 12), line(10, 10, 10), true, true},
		{"price:up:ema.50:10", line(9, 11, 9, 9, 9), line(10), true, true},
		{"price:up:10", line(9, 11), nil, true, true},
		{"price:up:ema.50", line(9, 11), line(nan, nan), false, false},
		{"price:up:ema.50:3", line(9, 9, 11), line(nan, 10, 10), true, true}, // known where it matters
		{"price:up:ema.50:3", line(9, 9, 9), line(nan, 10, 10), false, false},
		{"price:up:ema.50", line(9, 11), nil, false, false},
	} {
		r := &Row{lines: map[string][]float64{"price": c.x, "ema.50": c.y}}
		if len(c.y) == 1 || c.y == nil {
			delete(r.lines, "ema.50")
		}
		if in, known := compare(t, c.text).meets(r); in != c.in || known != c.k {
			t.Errorf("%s of %v and %v: %v, known %v", c.text, c.x[7:], c.y, in, known)
		}
	}
}

// The lines are those of the columns that are there already.
func TestLinesAreTheColumns(t *testing.T) {
	s, f := tableOfDays(t, 6)
	ask := func(q Query) Reply { q.Limit = 9; return s.Stocks(context.Background(), q) }
	out := ask(Query{Cols: []string{"rsi", "rsi.14", "rsi.21", "sma50", "sma.50", "ema200", "ema.200"}})
	for _, r := range out.Rows {
		v := r.Tech
		if len(v) != 7 || v["rsi"] != v["rsi.14"] || v["rsi.21"] == v["rsi"] {
			t.Errorf("%s: %v", r.Symbol, v)
		}
		for _, x := range [][2]string{{"sma50", "sma.50"}, {"ema200", "ema.200"}} {
			if far := 100 * (*r.Price/v[x[1]] - 1); math.Abs(far-v[x[0]]) > 1e-3 {
				t.Errorf("%s: %v of %v is %v percent, not %v", r.Symbol, *r.Price, v[x[1]], far, v[x[0]])
			}
		}
	}

	// Conditions and the sort, against what the bars say.
	from := func(c Compare) (want []string) {
		for _, r := range out.Rows {
			bars := s.DayBars(r.Symbol)
			x, y := stats.Line(bars, "price", 0, 4), stats.Line(bars, "ema", 5, 4)
			for i := 1; i < 4; i++ {
				up, down := x[i] > y[i] && x[i-1] <= y[i-1], x[i] < y[i] && x[i-1] >= y[i-1]
				if c.Op == "up" && up || c.Op == "down" && down {
					want = append(want, r.Symbol)
					break
				}
			}
		}
		return want
	}
	found := 0
	for i := range 12 { // days
		c := compare(t, map[bool]string{true: "price:up:ema.5:3", false: "price:down:ema.5:3"}[i%2 == 0])
		out = ask(Query{})
		want, got := from(c), ask(Query{Compare: []Compare{c}})
		var symbols []string
		for _, r := range got.Rows {
			symbols = append(symbols, r.Symbol)
		}
		if !slices.Equal(want, symbols) || got.Unknown != 0 {
			t.Errorf("%v crossed, not %v; %d unknown", symbols, want, got.Unknown)
		}
		found += len(want)
		f.c.add(24 * time.Hour)
		s.lookAndWait()
		over := lastOver(f.c.now())
		for i := range 6 {
			kept := &stockDays{read: over.day}
			kept.keep(f.days(code(i)), over)
			if err := s.days.write(code(i), kept); err != nil {
				t.Fatal(err)
			}
		}
	}
	if found == 0 || found == 12*6 {
		t.Errorf("%d crosses, no test", found)
	}
	up := ask(Query{Sort: "sma.10", Up: true, Cols: []string{"sma.10"}})
	if !slices.IsSortedFunc(up.Rows, func(a, b Row) int { return int(math.Copysign(1, a.Tech["sma.10"]-b.Tech["sma.10"])) }) {
		t.Error("not in the order of the average")
	}
}

func TestLineOfTooFewBars(t *testing.T) {
	bars := []provider.Bar{{C: 1}, {C: 2}, {C: 3}}
	if got := stats.Line(bars, "sma", 3, 3); !math.IsNaN(got[1]) || got[2] != 2 {
		t.Errorf("%v", got)
	}
	if got := stats.Line(bars, "price", 0, 5); !math.IsNaN(got[0]) || got[4] != 3 {
		t.Errorf("%v", got)
	}
}

// BenchmarkAsk is what a question with conditions between columns and three
// orders costs over the whole table.
func BenchmarkAsk(b *testing.B) {
	v := func(x float64) *float64 { return &x }
	rows := make([]Row, 1500)
	for i := range rows {
		p := float64(i%97) + 1
		rows[i] = Row{Symbol: "US:S" + strconv.Itoa(i), Name: "Stock", Sector: []string{"tech", "health", "energy"}[i%3], Price: v(p), Open: v(p * 0.99), High: v(p * 1.02), YearHigh: v(p * 1.3), Cap: v(float64(1500 - i)), Pct: v(float64(i%11) - 5)}
	}
	q := Query{Sort: "sector", Then: []Order{{Column: "pct"}, {Column: "cap"}}, Limit: 200}
	for _, text := range []string{"price:gt:open:0.5", "price:lt:yearHigh:10"} {
		c, err := ParseCompare(strings.Split(text, ":"))
		if err != nil {
			b.Fatal(err)
		}
		q.Compare = append(q.Compare, c)
	}
	for b.Loop() {
		if got, _, _ := q.choose(slices.Clone(rows)); len(got) != len(rows) {
			b.Fatal(len(got))
		}
	}
}
