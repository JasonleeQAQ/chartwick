package pine

import "slices"

// What the host draws and runs a script with, beside its values.

// placed is how many things s plots so far: the Order of the next.
func (s *Script) placed() int {
	return len(s.Plots) + len(s.Hlines) + len(s.Fills) + len(s.Bgs) + len(s.Shapes)
}

// lookOf reads the format and precision arguments of a plot.
func (f *fixedArgs) lookOf(format, precision cx, def string) (string, int) {
	word := f.word("format", format, def, "inherit", "price", "volume", "percent", "mintick")
	if word == "mintick" {
		word = "price"
	}
	return word, min(int(f.atLeast(0, "precision", precision, -1)), 16)
}

// inputSource is the source input j at bar i: the price the input names, or
// what Env.InputSeries has in its place. Those values are of the chart's own
// bars, so a request.* on others has none.
func (m *Machine) inputSource(j, i int) float64 {
	root := m.root()
	if v, ok := root.env.InputSeries[j]; ok {
		if m != root && (m.env.IntervalMs != root.env.IntervalMs || m.env.Ticker != root.env.Ticker || len(m.bars) != len(root.bars)) || i >= len(v) {
			return nan
		}
		return v[i]
	}
	return sourceOf(m.bars[i], Sources[sourceIdx(root.inputs[j])])
}

// sameOutside is whether what comes from outside the bars is as in the last
// run, but for the newest bar.
func (e *Env) sameOutside(to *Env, s *Script) bool {
	if s.VisibleRange && (e.VisibleFrom != to.VisibleFrom || e.VisibleTo != to.VisibleTo) {
		return false
	}
	if len(e.InputSeries) != len(to.InputSeries) {
		return false
	}
	for j, was := range e.InputSeries {
		now, ok := to.InputSeries[j]
		n := min(len(was), len(now)) - 1
		if !ok || len(now) < len(was) || n > 0 && !slices.EqualFunc(was[:n], now[:n], func(a, b float64) bool { return a == b || a != a && b != b }) {
			return false
		}
	}
	return true
}
