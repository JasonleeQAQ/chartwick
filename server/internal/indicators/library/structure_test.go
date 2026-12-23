package library

import (
	"cmp"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"candle/market"
	"candle/pine"
)

// The two indicators of price structure that come with the engine, on the
// same bars as the library's, against their rules worked out here another way.

func shipped(t *testing.T, name string) *pine.Script {
	t.Helper()
	src, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "upstream", "work", "indicators", name+".pine"))
	if err != nil {
		t.Fatal(err)
	}
	s, err := pine.Compile(string(src))
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// newest compares the last of what was drawn with the last of what should be:
// a chart keeps only so many.
func newest(t *testing.T, what string, got, want []string) {
	t.Helper()
	n := len(got)
	if n > len(want) || n < len(want) && n < 200 {
		t.Errorf("%s: %d drawn, want %d", what, n, len(want))
		n = min(n, len(want))
	}
	got, want = got[len(got)-n:], want[len(want)-n:]
	for i := range got {
		if got[i] != want[i] {
			t.Errorf("%s, number %d of %d: %s, want %s", what, i, n, got[i], want[i])
			return
		}
	}
	t.Logf("%s: %d the same", what, n)
}

// The swings, the first close beyond each, the last candle against it before
// that, and gaps of three candles.
func TestSmartMoney(t *testing.T) {
	const wing, reach = 5, 25
	for name, f := range loadFixtures(t) {
		b := f.bars
		n := len(b)
		// swing is whether bar k stands out among the wing bars on both sides.
		swing := func(k int, v func(market.Bar) float64) bool {
			for i := k - wing; i <= k+wing; i++ {
				if i < k && v(b[i]) > v(b[k]) || i > k && v(b[i]) >= v(b[k]) {
					return false
				}
			}
			return true
		}
		type crossing struct {
			at, from int
			level    float64
			up       bool
		}
		var broken []crossing
		for _, up := range []bool{true, false} {
			v, sign := func(x market.Bar) float64 { return x.H }, 1.0
			if !up {
				v, sign = func(x market.Bar) float64 { return -x.L }, -1
			}
			var swings []int
			for k := wing; k+wing < n; k++ {
				if swing(k, v) {
					swings = append(swings, k)
				}
			}
			for i, k := range swings { // each counts until the next one is known
				until := n
				if i+1 < len(swings) {
					until = swings[i+1] + wing
				}
				for j := k + wing; j < until; j++ {
					if sign*b[j].C > v(b[k]) {
						broken = append(broken, crossing{j, k, sign * v(b[k]), up})
						break
					}
				}
			}
		}
		slices.SortStableFunc(broken, func(x, y crossing) int { return cmp.Compare(x.at, y.at) })
		var lines, labels []string
		boxes := make([][]string, n)
		for i, x := range broken {
			text := "BOS"
			if i > 0 && broken[i-1].up != x.up {
				text = "CHoCH"
			}
			lines = append(lines, fmt.Sprintf("%d-%d at %.4f", x.from, x.at, x.level))
			labels = append(labels, fmt.Sprintf("%s %d at %.4f", text, (x.from+x.at)/2, x.level))
			for k := x.at - 1; k >= max(x.from, x.at-reach); k-- {
				if x.up && b[k].C < b[k].O || !x.up && b[k].C > b[k].O {
					boxes[x.at] = append(boxes[x.at], fmt.Sprintf("OB %d-%d %.4f-%.4f", k, x.at+10, b[k].L, b[k].H))
					break
				}
			}
		}
		atr := 0.0
		for i := range b {
			tr := b[i].H - b[i].L
			if i > 0 {
				tr = max(b[i].H, b[i-1].C) - min(b[i].L, b[i-1].C)
			}
			if i < 14 {
				atr += tr / 14
			} else {
				atr += (tr - atr) / 14
			}
			if i < 13 {
				continue
			}
			for _, gap := range [][2]float64{{b[i-2].H, b[i].L}, {b[i].H, b[i-2].L}} {
				if gap[1]-gap[0] > atr/4 {
					boxes[i] = append(boxes[i], fmt.Sprintf("FVG %d-%d %.4f-%.4f", i-2, i+8, gap[0], gap[1]))
				}
			}
		}

		s := shipped(t, "smc")
		m := s.Run(nil, b, nil, 0, f.env)
		var gotLines, gotLabels, gotBoxes []string
		for _, l := range m.Lines() {
			gotLines = append(gotLines, fmt.Sprintf("%d-%d at %.4f", l.X1, l.X2, l.Y1))
		}
		for _, l := range m.Labels() {
			gotLabels = append(gotLabels, fmt.Sprintf("%s %d at %.4f", l.Text, l.X, l.Y))
		}
		for _, x := range m.Boxes() {
			gotBoxes = append(gotBoxes, fmt.Sprintf("%s %d-%d %.4f-%.4f", x.Text, x.Left, x.Right, x.Bottom, x.Top))
		}
		newest(t, name+": breaks", gotLines, lines)
		newest(t, name+": names", gotLabels, labels)
		newest(t, name+": boxes", gotBoxes, slices.Concat(boxes...))
	}
}

// A merged candle: neighbours that contain one another are one.
type merged struct {
	high, low float64
	top, foot int // the bars of the high and the low
}

func mergeBars(b []market.Bar) (out []merged) {
	up := true
	for i, x := range b {
		if len(out) == 0 {
			out = append(out, merged{x.H, x.L, i, i})
			continue
		}
		last := &out[len(out)-1]
		inside := x.H <= last.high && x.L >= last.low || x.H >= last.high && x.L <= last.low
		if !inside {
			up = x.H > last.high
			out = append(out, merged{x.H, x.L, i, i})
			continue
		}
		if x.H == last.high || (x.H > last.high) == up {
			last.high, last.top = x.H, i
		}
		if x.L == last.low && !up || x.L != last.low && (x.L > last.low) == up {
			last.low, last.foot = x.L, i
		}
	}
	return out
}

// broken is whether a stroke back that ended with the first candle was undone:
// the price passed its beginning, from, before it was far enough for the next.
func broken(rest []merged, from float64, up bool, least int) bool {
	low := 0
	for k, x := range rest {
		if up && x.high > from || !up && x.low < from {
			return k-low < least
		}
		if up && x.low < rest[low].low || !up && x.high > rest[low].high {
			low = k
		}
	}
	return false
}

// The strokes are held against what a stroke is; the segments, zones and
// points of the third kind are worked out anew from the strokes.
func TestChan(t *testing.T) {
	const least = 4
	type end struct {
		at  int // merged candle
		bar int
		p   float64
		top bool
	}
	for name, f := range loadFixtures(t) {
		list := mergeBars(f.bars)
		turns := map[string]end{} // the fractals by bar and kind
		for i := 1; i+1 < len(list); i++ {
			a, x, z := list[i-1], list[i], list[i+1]
			if x.high > a.high && x.high > z.high {
				turns[fmt.Sprint(x.top, true)] = end{i, x.top, x.high, true}
			} else if x.low < a.low && x.low < z.low {
				turns[fmt.Sprint(x.foot, false)] = end{i, x.foot, x.low, false}
			}
		}
		s := shipped(t, "chan")
		m := s.Run(nil, f.bars, nil, 0, f.env)
		var ends []end
		var gotSegs []string
		for _, l := range m.Lines() {
			if l.Width == 2 {
				gotSegs = append(gotSegs, fmt.Sprintf("%d-%d %.4f-%.4f", l.X1, l.X2, l.Y1, l.Y2))
				continue
			}
			up := l.Y2 > l.Y1
			from, ok1 := turns[fmt.Sprint(l.X1, !up)]
			to, ok2 := turns[fmt.Sprint(l.X2, up)]
			if !ok1 || !ok2 || from.p != l.Y1 || to.p != l.Y2 {
				t.Fatalf("%s: a stroke from bar %d at %v to %d at %v does not go from turn to turn", name, l.X1, l.Y1, l.X2, l.Y2)
			}
			if len(ends) == 0 {
				ends = append(ends, from)
			} else if ends[len(ends)-1] != from {
				t.Fatalf("%s: a stroke begins at bar %d, the one before ends at %d", name, l.X1, ends[len(ends)-1].bar)
			}
			ends = append(ends, to)
		}
		if len(m.Lines()) >= 500 {
			t.Fatalf("%s: some strokes are gone", name)
		}
		for i := 1; i < len(ends); i++ {
			a, z := ends[i-1], ends[i]
			if z.at-a.at < least {
				t.Errorf("%s: the stroke from bar %d to %d has %d merged candles", name, a.bar, z.bar, z.at-a.at)
			}
			hi, lo := max(a.p, z.p), min(a.p, z.p)
			for k, x := range list[a.at : z.at+1] {
				// A stroke that is broken takes only one with it. Where the one before it had been passed as well, its end stays.
				both := i > 1 && slices.ContainsFunc(list[a.at:a.at+k], func(y merged) bool {
					return a.top && y.low < ends[i-2].p || !a.top && y.high > ends[i-2].p
				})
				if (x.high > hi || x.low < lo) && !both {
					t.Errorf("%s: the stroke from bar %d to %d is not from end to end the farthest: %v to %v at bar %d", name, a.bar, z.bar, x.low, x.high, x.top)
					break
				}
			}
			// Nothing inside it is a stroke back: far enough from its beginning, from one another and the farthest between them.
			far, at := a.p, a.at
			for k := a.at + 1; k < z.at; k++ {
				x := list[k]
				v, w := x.high, x.low
				if !z.top {
					v, w = -x.low, -x.high
				}
				sign := 1.0
				if !z.top {
					sign = -1
				}
				_, turn := turns[fmt.Sprint(x.foot, false)]
				if !z.top {
					_, turn = turns[fmt.Sprint(x.top, true)]
				}
				if at > a.at && at-a.at >= least && k-at >= least && turn && sign*far > v {
					deepest := true
					for _, y := range list[at+1 : k] {
						deepest = deepest && (z.top && y.low >= x.low || !z.top && y.high <= x.high)
					}
					if deepest && !broken(list[k:z.at+1], far, z.top, least) {
						t.Errorf("%s: the stroke from bar %d to %d has one back in it, from merged candle %d to %d (%v)", name, a.bar, z.bar, at, k, w)
						break
					}
				}
				if v > sign*far {
					if _, ok := turns[fmt.Sprint(map[bool]int{true: x.top, false: x.foot}[z.top], z.top)]; ok {
						far, at = sign*v, k
					}
				}
			}
		}

		// Strokes that can still change are not looked at: the last two.
		known := ends[:max(0, len(ends)-2)]
		var turnsOf []int // the ends that are higher or lower than those of their kind beside them
		for i := 2; i+2 < len(ends); i++ {
			if i+2 > len(ends)-3 {
				break
			}
			sign := 1.0
			if !ends[i].top {
				sign = -1
			}
			if sign*ends[i].p <= sign*ends[i-2].p || sign*ends[i].p <= sign*ends[i+2].p {
				continue
			}
			if len(turnsOf) == 0 {
				turnsOf = append(turnsOf, i)
				continue
			}
			last := turnsOf[len(turnsOf)-1]
			switch beyond := sign*ends[i].p > sign*ends[last].p; {
			case ends[last].top == ends[i].top && beyond:
				turnsOf[len(turnsOf)-1] = i
			case ends[last].top != ends[i].top && beyond && i-last >= 3:
				turnsOf = append(turnsOf, i)
			}
		}
		var segs []string
		for i := 1; i < len(turnsOf); i++ {
			a, z := ends[turnsOf[i-1]], ends[turnsOf[i]]
			segs = append(segs, fmt.Sprintf("%d-%d %.4f-%.4f", a.bar, z.bar, a.p, z.p))
		}
		newest(t, name+": segments", gotSegs, segs)

		var zones, points, gotZones, gotPoints []string
		span := func(i int) (lo, hi float64) { return min(known[i].p, known[i+1].p), max(known[i].p, known[i+1].p) }
		for i := 0; i+3 < len(known); {
			l1, h1 := span(i)
			l2, h2 := span(i + 1)
			l3, h3 := span(i + 2)
			lo, hi := max(l1, l2, l3), min(h1, h2, h3)
			if lo >= hi {
				i++
				continue
			}
			k := i + 3
			for ; k+1 < len(known); k++ {
				if l, h := span(k); l > hi || h < lo {
					if l > hi && !known[k+1].top {
						points = append(points, fmt.Sprintf("3B %d %.4f", known[k+1].bar, l))
					} else if h < lo && known[k+1].top {
						points = append(points, fmt.Sprintf("3S %d %.4f", known[k+1].bar, h))
					}
					break
				}
			}
			zones = append(zones, fmt.Sprintf("%d-%d %.4f-%.4f", known[i].bar, known[k].bar, lo, hi))
			i = k
		}
		for _, x := range m.Boxes() {
			gotZones = append(gotZones, fmt.Sprintf("%d-%d %.4f-%.4f", x.Left, x.Right, x.Bottom, x.Top))
		}
		for _, l := range m.Labels() {
			gotPoints = append(gotPoints, fmt.Sprintf("%s %d %.4f", l.Text, l.X, l.Y))
		}
		newest(t, name+": zones", gotZones, zones)
		newest(t, name+": points", gotPoints, points)
		if len(ends) < 10 {
			t.Errorf("%s: only %d ends of strokes", name, len(ends))
		}
	}
}
