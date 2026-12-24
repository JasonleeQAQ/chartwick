package alerts

import (
	"math"
	"testing"

	"chartwick/internal/provider"
)

func TestOperators(t *testing.T) {
	nan := math.NaN()
	for _, c := range []struct {
		op    string
		r, r2 float64
		seq   []float64
		want  string // x where it holds
	}{
		{OpCrossing, 100, 0, []float64{95, 105, 106, 95, 100, 101}, ".x.xx."},
		{OpCrossingUp, 100, 0, []float64{95, 105, 95, 100, 99, 120}, ".x.x.x"},
		{OpCrossingDown, 100, 0, []float64{105, 95, 105, 100, 80}, ".x.x."},
		{OpGreater, 100, 0, []float64{100, 101, 102, 99}, ".xx."},
		{OpLess, 100, 0, []float64{100, 99, 98, 101}, ".xx."},
		{OpInside, 90, 100, []float64{89, 90, 95, 100, 101}, ".xxx."},
		{OpOutside, 90, 100, []float64{89, 90, 95, 100, 101}, "x...x"},
		{OpEntering, 90, 100, []float64{80, 95, 96, 110, 99}, ".x..x"},
		{OpEntering, 90, 100, []float64{80, 110}, ".x"}, // through it in one jump
		{OpExiting, 90, 100, []float64{95, 96, 101, 102, 95, 80}, "..x..x"},
		{OpExiting, 90, 100, []float64{80, 110}, ".x"},
		{OpCrossing, 100, 0, []float64{nan, 95, nan, 105}, "...x"}, // compared with the last value there was
	} {
		var st condState
		got := ""
		for _, v := range c.seq {
			mark := "."
			if st.holds(c.op, sample{c: v, lo: v, hi: v, r: c.r, r2: c.r2}) {
				mark = "x"
			}
			got += mark
		}
		if got != c.want {
			t.Errorf("%s %v of %v: %s, want %s", c.op, c.r, c.seq, got, c.want)
		}
	}
	for _, c := range []struct {
		op              string
		value, base, by float64
		want            bool
	}{
		{OpMovingUp, 105, 100, 5, true}, {OpMovingUp, 104, 100, 5, false},
		{OpMovingDown, 95, 100, 5, true}, {OpMovingDown, 96, 100, 5, false},
		{OpMovingUpPct, 210, 200, 5, true}, {OpMovingUpPct, 209, 200, 5, false},
		{OpMovingDownPct, 190, 200, 5, true}, {OpMovingDownPct, 191, 200, 5, false},
		{OpMovingUp, 105, nan, 5, false},
	} {
		var st condState
		if got := st.holds(c.op, sample{c: c.value, lo: c.value, hi: c.value, r: c.by, base: c.base}); got != c.want {
			t.Errorf("%s %+v = %v", c.op, c, got)
		}
	}
}

// A line that moves can be crossed by a price that stands still.
func TestCrossingAMovingLine(t *testing.T) {
	var st condState
	st.holds(OpCrossingUp, sample{c: 100, lo: 100, hi: 100, r: 101})
	if !st.holds(OpCrossingUp, sample{c: 100, lo: 100, hi: 100, r: 99}) {
		t.Fatal("no crossing")
	}
}

func TestDrawingBounds(t *testing.T) {
	// A night lies between the second and the third bar.
	bars := []provider.Bar{{T: 0}, {T: 60_000}, {T: 6_000_000}, {T: 6_060_000}}
	x := newAxis(bars, 60_000)
	line := Drawing{Shape: ShapeLine, Points: []Anchor{{0, 10}, {60, 11}}, ExtendRight: true}
	channel := Drawing{Shape: ShapeChannel, Points: []Anchor{{0, 10}, {60, 11}, {60, 6}}, ExtendRight: true}
	half, tenth := 0.5, 0.1
	for _, c := range []struct {
		name   string
		d      Drawing
		t      int64
		lo, hi float64
	}{
		{"by bars, not time", line, 6_000_000, 12, 12},
		{"beyond the last bar", line, 6_120_000, 14, 14},
		{"before its begin", line, -60_000, math.NaN(), math.NaN()},
		{"its end", Drawing{Shape: ShapeLine, Points: line.Points}, 6_000_000, math.NaN(), math.NaN()},
		{"channel", channel, 6_000_000, 7, 12},
		// Twice as much with each bar; the other side is half of it.
		{"on a logarithmic scale", Drawing{Shape: ShapeLine, Points: []Anchor{{0, 100}, {6000, 400}}, LogScale: true}, 60_000, 200, 200},
		{"the same, beyond its end", Drawing{Shape: ShapeLine, Points: []Anchor{{0, 100}, {60, 200}}, ExtendRight: true, LogScale: true}, 6_060_000, 800, 800},
		{"level on it", Drawing{Shape: ShapeLine, Points: []Anchor{{0, 105.1}, {60, 105.1}}, ExtendRight: true, LogScale: true}, 6_060_000, 105.1, 105.1},
		{"channel on it", Drawing{Shape: ShapeChannel, Points: []Anchor{{0, 100}, {60, 200}, {60, 100}}, ExtendRight: true, LogScale: true}, 6_000_000, 200, 400},
		{"its middle", Drawing{Shape: ShapeChannel, Points: []Anchor{{0, 100}, {60, 200}, {60, 50}}, ExtendRight: true, LogScale: true, Edge: "middle"}, 6_000_000, 200, 200},
		{"no logarithm below zero", Drawing{Shape: ShapeLine, Points: []Anchor{{0, -10}, {60, 10}}, ExtendRight: true, LogScale: true}, 6_000_000, 30, 30},
		{"channel's middle", Drawing{Shape: ShapeChannel, Points: channel.Points, ExtendRight: true, Edge: "middle"}, 6_000_000, 9.5, 9.5},
		{"box", Drawing{Shape: ShapeBox, Points: []Anchor{{0, 5}, {6000, 3}}}, 60_000, 3, 5},
		{"horizontal", Drawing{Shape: ShapeLevel, Points: []Anchor{{0, 5}}}, 1 << 50, 5, 5},
		{"retracement", Drawing{Shape: ShapeLevels, Points: []Anchor{{0, 100}, {60, 200}}, Level: &half}, 0, 150, 150},
		{"extension", Drawing{Shape: ShapeLevels, Points: []Anchor{{0, 100}, {60, 200}, {120, 150}}, Level: &tenth}, 0, 160, 160},
		{"extension, reversed", Drawing{Shape: ShapeLevels, Points: []Anchor{{0, 100}, {60, 200}, {120, 150}}, Level: &tenth, Reverse: true}, 0, 240, 240},
		{"line drawn to the left, extended beyond its first point", Drawing{Shape: ShapeLine, Tool: "trendline", Points: []Anchor{{60, 11}, {0, 10}}, ExtendLeft: true}, 6_000_000, 12, 12},
		{"ray to the left", Drawing{Shape: ShapeLine, Tool: "ray", Points: []Anchor{{60, 11}, {0, 10}}, ExtendRight: true}, -60_000, 9, 9},
	} {
		lo, hi := c.d.bounds(x, c.t)
		if same := func(a, b float64) bool { return a == b || math.Abs(a-b) < 1e-9 || math.IsNaN(a) && math.IsNaN(b) }; !same(lo, c.lo) || !same(hi, c.hi) {
			t.Errorf("%s: %v, %v; want %v, %v", c.name, lo, hi, c.lo, c.hi)
		}
	}
}
