package indicators

import (
	"math"
	"reflect"
	"slices"
	"sort"
)

// BuildLiveUpdate is the body of an indicator_update message, which the hub
// addresses. It compares prev and next RunResults and returns a compact tail
// delta when only the newest bar(s) changed, or a full update otherwise.
func BuildLiveUpdate(key string, prev, next *RunResult) *LiveUpdate {
	if next == nil {
		return nil
	}
	lu := &LiveUpdate{
		Key:     key,
		Symbol:  next.Symbol,
		TF:      next.TF,
		Session: next.Session,
		Lower:   next.Lower,
		Banks:   next.Banks,
		Rev:     next.Rev,
		Extras:  next.Extras,
		Hlines:  next.Hlines,
		Shapes:  next.Shapes,
		Lines:   next.Lines,
		Labels:  next.Labels,
		Boxes:   next.Boxes,
	}

	tailStart, canDelta := computeTailDeltaStart(prev, next)
	if canDelta {
		lu.Delta = true
		lu.T = next.T[tailStart:]
		lu.Plots = make([]PlotResult, len(next.Plots))
		for i, p := range next.Plots {
			sub := p
			sub.Values = p.Values[tailStart:]
			if len(p.Colors) == len(next.T) {
				sub.Colors = p.Colors[tailStart:]
			}
			lu.Plots[i] = sub
		}
		lu.Fills = make([]FillResult, len(next.Fills))
		for i, f := range next.Fills {
			sub := f
			if len(f.Colors) == len(next.T) {
				sub.Colors = f.Colors[tailStart:]
			}
			if len(f.TopValues) == len(next.T) {
				sub.TopValues = f.TopValues[tailStart:]
			}
			if len(f.BottomValues) == len(next.T) {
				sub.BottomValues = f.BottomValues[tailStart:]
			}
			if len(f.TopColors) == len(next.T) {
				sub.TopColors = f.TopColors[tailStart:]
			}
			if len(f.BottomColors) == len(next.T) {
				sub.BottomColors = f.BottomColors[tailStart:]
			}
			lu.Fills[i] = sub
		}
		lu.Extras = next.Extras.since(tailStart, next.T)
		lu.Logs = logsSince(next.Logs, lu.T[0])
		lu.AlertEvents = eventsSince(next.AlertEvents, lu.T[0])
		lu.leaveOutSame(prev, next)
		return lu
	}

	lu.Delta = false
	lu.T = next.T
	lu.Plots = next.Plots
	lu.Fills = next.Fills
	lu.Logs, lu.AlertEvents = next.Logs, next.AlertEvents
	return lu
}

// leaveOutSame takes the drawings out of lu that prev had alike, naming them.
func (lu *LiveUpdate) leaveOutSame(prev, next *RunResult) {
	lu.Hlines = unlessSame(lu, "hlines", prev.Hlines, next.Hlines)
	lu.Shapes = unlessSame(lu, "shapes", prev.Shapes, next.Shapes)
	lu.Lines = unlessSame(lu, "lines", prev.Lines, next.Lines)
	lu.Labels = unlessSame(lu, "labels", prev.Labels, next.Labels)
	lu.Boxes = unlessSame(lu, "boxes", prev.Boxes, next.Boxes)
	lu.Tables = unlessSame(lu, "tables", prev.Tables, next.Tables)
	lu.LineFills = unlessSame(lu, "linefills", prev.LineFills, next.LineFills)
	lu.Polylines = unlessSame(lu, "polylines", prev.Polylines, next.Polylines)
	if len(next.Tiles) > 0 && slices.EqualFunc(prev.Tiles, next.Tiles, sameTiles) {
		lu.Same, lu.Tiles = append(lu.Same, "tiles"), nil
	}
}

func unlessSame[T any](lu *LiveUpdate, name string, prev, next []T) []T {
	if len(next) == 0 || len(prev) != len(next) || !reflect.DeepEqual(prev, next) {
		return next
	}
	lu.Same = append(lu.Same, name)
	return nil
}

func logsSince(logs []LogLine, t int64) []LogLine {
	return logs[sort.Search(len(logs), func(i int) bool { return logs[i].T >= t }):]
}

func eventsSince(events []AlertEvent, t int64) []AlertEvent {
	return events[sort.Search(len(events), func(i int) bool { return events[i].T >= t }):]
}

func computeTailDeltaStart(prev, next *RunResult) (int, bool) {
	if prev == nil || len(prev.T) < 2 || len(next.T) < len(prev.T) {
		return 0, false
	}
	if len(prev.Plots) != len(next.Plots) || len(prev.Fills) != len(next.Fills) {
		return 0, false
	}
	// Only send delta if at most 5 new bars arrived and the prefix times match.
	if len(next.T)-len(prev.T) > 5 {
		return 0, false
	}
	prefixEnd := len(prev.T) - 1
	for i := range prefixEnd {
		if prev.T[i] != next.T[i] {
			return 0, false
		}
	}
	if prev.T[prefixEnd] != next.T[prefixEnd] {
		return 0, false
	}
	for pIdx := range prev.Plots {
		pp, np := prev.Plots[pIdx], next.Plots[pIdx]
		if len(pp.Values) < prefixEnd || len(np.Values) < len(next.T) {
			return 0, false
		}
		if (len(pp.Colors) > 0) != (len(np.Colors) > 0) {
			return 0, false
		}
		for i := range prefixEnd {
			if !sameFloat(pp.Values[i], np.Values[i]) {
				return 0, false
			}
			if len(pp.Colors) > 0 && pp.Colors[i] != np.Colors[i] {
				return 0, false
			}
		}
	}
	for fIdx := range prev.Fills {
		pf, nf := prev.Fills[fIdx], next.Fills[fIdx]
		if pf.Color != nf.Color || pf.TopColor != nf.TopColor || pf.BottomColor != nf.BottomColor {
			return 0, false
		}
		if (len(pf.Colors) > 0) != (len(nf.Colors) > 0) {
			return 0, false
		}
		for i := range prefixEnd {
			if len(pf.Colors) > 0 && pf.Colors[i] != nf.Colors[i] {
				return 0, false
			}
		}
	}
	if !prev.Extras.samePrefix(next.Extras, prefixEnd, next.T) {
		return 0, false
	}
	return prefixEnd, true
}

// since is x with what goes by bars cut to those from bar i on. Tables, tiles
// and drawings are always whole.
func (x Extras) since(i int, times []int64) Extras {
	t := times[i]
	x.BgColors, x.BarColors = runsSince(x.BgColors, t), runsSince(x.BarColors, t)
	if len(x.Candles) > 0 {
		x.Candles = slices.Clone(x.Candles)
		for j := range x.Candles {
			c := &x.Candles[j]
			c.O, c.H, c.L, c.C = c.O[i:], c.H[i:], c.L[i:], c.C[i:]
			for _, cols := range []*ColorSeries{&c.Colors, &c.WickColors, &c.BorderColors} {
				if len(*cols) == len(times) {
					*cols = (*cols)[i:]
				}
			}
		}
	}
	x.Strategy = x.Strategy.since(t)
	return x
}

func runsSince(set []ColorRuns, t int64) []ColorRuns {
	var out []ColorRuns
	for _, c := range set {
		var runs []ColorRun
		for i := len(c.Runs) - 1; i >= 0 && c.Runs[i].T2 >= t; i-- {
			r := c.Runs[i]
			r.T1 = max(r.T1, t)
			runs = append(runs, r)
		}
		slices.Reverse(runs)
		if runs == nil {
			runs = []ColorRun{}
		}
		c.Runs = runs
		out = append(out, c)
	}
	return out
}

// samePrefix is whether x and next, whose bars open at times, agree on the
// first n bars in what since cuts away.
func (x Extras) samePrefix(next Extras, n int, times []int64) bool {
	t := times[n]
	if !sameRunsBefore(x.BgColors, next.BgColors, t) || !sameRunsBefore(x.BarColors, next.BarColors, t) ||
		len(x.Candles) != len(next.Candles) || (x.Strategy == nil) != (next.Strategy == nil) {
		return false
	}
	floats := func(a, b FloatSeries) bool {
		return len(a) >= n && len(b) >= n && slices.EqualFunc(a[:n], b[:n], sameFloat)
	}
	colors := func(a, b string, as, bs ColorSeries) bool {
		if a != b || (len(as) > 0) != (len(bs) > 0) {
			return false
		}
		return len(as) == 0 || slices.Equal(as[:n], bs[:n])
	}
	for i, a := range x.Candles {
		b := next.Candles[i]
		if !floats(a.O, b.O) || !floats(a.H, b.H) || !floats(a.L, b.L) || !floats(a.C, b.C) ||
			!colors(a.Color, b.Color, a.Colors, b.Colors) ||
			!colors(a.WickColor, b.WickColor, a.WickColors, b.WickColors) ||
			!colors(a.BorderColor, b.BorderColor, a.BorderColors, b.BorderColors) {
			return false
		}
	}
	return x.Strategy == nil || sameOrders(x.Strategy.Orders, next.Strategy.Orders, t)
}

func sameRunsBefore(a, b []ColorRuns, t int64) bool {
	if len(a) != len(b) {
		return false
	}
	before := func(runs []ColorRun) []ColorRun {
		n := len(runs)
		for n > 0 && runs[n-1].T1 >= t {
			n--
		}
		return runs[:n]
	}
	for i := range a {
		x, y := before(a[i].Runs), before(b[i].Runs)
		if len(x) != len(y) {
			return false
		}
		for j := range x {
			// A run may reach into the part that is sent.
			if x[j].T1 != y[j].T1 || x[j].Color != y[j].Color || x[j].T2 != y[j].T2 && (x[j].T2 < t && y[j].T2 < t) {
				return false
			}
		}
	}
	return true
}

func sameFloat(a, b float64) bool {
	if math.IsNaN(a) && math.IsNaN(b) {
		return true
	}
	return a == b
}
