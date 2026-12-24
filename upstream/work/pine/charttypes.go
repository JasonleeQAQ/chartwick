package pine

import (
	"math"

	"candle/market"
)

// The bars of the charts ticker.* names, made of plain ones: Heikin Ashi,
// renko, line break, kagi, and point and figure. Of those a bar comes when
// the price has gone far enough, not with time: it opens at the time of the
// plain bar it came on, and ends when that does. Several of one bar all
// open then.

// build makes the bars the ticker t is of; ends is when each ends, nil when
// they are as the plain ones.
func (t tickerSpec) build(bars []market.Bar, env Env) (out []market.Bar, ends []int64) {
	switch t.chart {
	case "ha":
		return heikinAshi(bars), nil
	case "renko", "linebreak", "kagi", "pf":
	default:
		return bars, nil
	}
	var at []int // the plain bar each came on
	price := func(b market.Bar) float64 { return b.C }
	box := func(style, param int, def string) float64 {
		size := t.num(param, 14)
		switch t.arg(style, def) {
		case "ATR":
			return lastATR(bars, max(int(size), 1))
		case "PercentageLTP": // of the last price there is
			if len(bars) == 0 {
				return nan
			}
			return bars[len(bars)-1].C * size / 100
		}
		return size
	}
	switch t.chart {
	case "renko":
		out, at = renko(bars, box(0, 1, "ATR"))
	case "linebreak":
		out, at = lineBreak(bars, max(int(t.num(0, 3)), 1))
	case "kagi":
		size := t.num(2, 0)
		if t.arg(0, "ATR") != "Traditional" || size <= 0 {
			size = box(0, 1, "ATR")
		}
		out, at = kagi(bars, size, price)
	case "pf":
		out, at = pointFigure(bars, box(1, 2, "ATR"), max(t.num(3, 3), 1), t.arg(0, "hl") == "hl")
	}
	ends = make([]int64, len(out))
	for i, k := range at {
		out[i].T = bars[k].T
		if ends[i] = bars[k].T + env.IntervalMs; k+1 < len(bars) {
			ends[i] = min(ends[i], bars[k+1].T)
		}
	}
	return out, ends
}

func heikinAshi(bars []market.Bar) []market.Bar {
	out := make([]market.Bar, len(bars))
	for i, b := range bars {
		c := (b.O + b.H + b.L + b.C) / 4
		o := (b.O + b.C) / 2
		if i > 0 {
			o = (out[i-1].O + out[i-1].C) / 2
		}
		out[i] = b
		out[i].O, out[i].C = o, c
		out[i].H, out[i].L = max(b.H, o, c), min(b.L, o, c)
	}
	return out
}

// lastATR is the average true range of n bars, as of the newest bar.
func lastATR(bars []market.Bar, n int) float64 {
	sum, atr := 0.0, nan
	for i, b := range bars {
		tr := b.H - b.L
		if i > 0 {
			p := bars[i-1].C
			tr = max(tr, math.Abs(b.H-p), math.Abs(b.L-p))
		}
		switch {
		case i < n:
			if sum += tr; i == n-1 {
				atr = sum / float64(n)
			}
		default:
			atr += (tr - atr) / float64(n)
		}
	}
	if math.IsNaN(atr) {
		return sum / float64(max(len(bars), 1))
	}
	return atr
}

// maxBricks bounds the bars a box too small would make.
const maxBricks = 100_000

// renko makes a brick each time the close goes a box past the last one's
// end, and against its direction when it goes a box past its start.
func renko(bars []market.Bar, box float64) (out []market.Bar, at []int) {
	if !(box > 0) || len(bars) == 0 {
		return nil, nil
	}
	base := math.Round(bars[0].C/box) * box
	top, bottom, v := base, base, 0.0
	add := func(i int, o, c float64) {
		out = append(out, market.Bar{O: o, C: c, H: max(o, c), L: min(o, c), V: v})
		at, v = append(at, i), 0
	}
	for i, b := range bars {
		v += b.V
		for b.C >= top+box && len(out) < maxBricks {
			add(i, top, top+box)
			bottom, top = top, top+box
		}
		for b.C <= bottom-box && len(out) < maxBricks {
			add(i, bottom, bottom-box)
			top, bottom = bottom, bottom-box
		}
	}
	return out, at
}

// lineBreak makes a line each time the close goes past the last one's end,
// or past the far end of the last n, turning.
func lineBreak(bars []market.Bar, n int) (out []market.Bar, at []int) {
	if len(bars) == 0 {
		return nil, nil
	}
	v := 0.0
	add := func(i int, o, c float64) {
		out = append(out, market.Bar{O: o, C: c, H: max(o, c), L: min(o, c), V: v})
		at, v = append(at, i), 0
	}
	for i, b := range bars {
		v += b.V
		if len(out) == 0 {
			if b.C != b.O {
				add(i, b.O, b.C)
			}
			continue
		}
		last := out[len(out)-1]
		hi, lo := last.H, last.L
		for _, l := range out[max(0, len(out)-n):] {
			hi, lo = max(hi, l.H), min(lo, l.L)
		}
		up := last.C > last.O
		switch {
		case up && b.C > last.H, !up && b.C < last.L:
			add(i, last.C, b.C)
		case up && b.C < lo, !up && b.C > hi:
			add(i, last.O, b.C)
		}
	}
	return out, at
}

// kagi makes a line each time the price turns back by at least size from
// the furthest it went; the last goes on.
func kagi(bars []market.Bar, size float64, price func(market.Bar) float64) (out []market.Bar, at []int) {
	if !(size > 0) || len(bars) == 0 {
		return nil, nil
	}
	start := price(bars[0])
	end, dir, v := start, 0.0, 0.0
	add := func(i int) {
		out = append(out, market.Bar{O: start, C: end, H: max(start, end), L: min(start, end), V: v})
		at, v = append(at, i), 0
	}
	for i, b := range bars {
		p := price(b)
		v += b.V
		switch {
		case dir == 0 && math.Abs(p-start) >= size:
			dir, end = math.Copysign(1, p-start), p
		case dir != 0 && (p-end)*dir > 0:
			end = p
		case dir != 0 && (end-p)*dir >= size:
			add(i)
			start, end, dir = end, p, -dir
		}
	}
	if dir != 0 {
		add(len(bars) - 1)
	}
	return out, at
}

// pointFigure makes a column of boxes each time the price turns back by
// reversal boxes; the last goes on. By highs and lows, or by closes.
func pointFigure(bars []market.Bar, box, reversal float64, hl bool) (out []market.Bar, at []int) {
	if !(box > 0) || len(bars) == 0 {
		return nil, nil
	}
	down := func(p float64) float64 { return math.Floor(p/box+1e-9) * box }
	up := func(p float64) float64 { return math.Ceil(p/box-1e-9) * box }
	start := down(bars[0].C)
	end, dir, v := start, 0.0, 0.0
	add := func(i int) {
		out = append(out, market.Bar{O: start, C: end, H: max(start, end), L: min(start, end), V: v})
		at, v = append(at, i), 0
	}
	for i, b := range bars {
		h, l := b.C, b.C
		if hl {
			h, l = b.H, b.L
		}
		h, l = down(h), up(l)
		v += b.V
		switch {
		case dir == 0 && h >= start+box:
			dir, end = 1, h
		case dir == 0 && l <= start-box:
			dir, end = -1, l
		case dir > 0 && h > end:
			end = h
		case dir < 0 && l < end:
			end = l
		case dir > 0 && l <= end-reversal*box:
			add(i)
			start, end, dir = end-box, l, -1
		case dir < 0 && h >= end+reversal*box:
			add(i)
			start, end, dir = end+box, h, 1
		}
	}
	if dir != 0 {
		add(len(bars) - 1)
	}
	return out, at
}
