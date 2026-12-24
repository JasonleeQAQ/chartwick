package pine

import (
	"fmt"
	"math"
)

// ohlcArgs are where plotcandle's and plotbar's arguments sit; -1 for one
// the call does not have.
type ohlcArgs struct {
	style                                                   int
	title                                                   string
	color, wick, border, showLast, display, format, overlay int // the precision comes after the format
}

var (
	candleArgs = ohlcArgs{style: StyleCandles, title: "PlotCandle", color: 5, wick: 6, showLast: 8, border: 9, display: 10, format: 11, overlay: 13}
	barArgs    = ohlcArgs{style: StyleBars, title: "PlotBar", color: 5, wick: -1, showLast: 7, border: -1, display: 8, format: 9, overlay: 11}
)

func compileCandle(c *compiler, a []cx, x *callX) (cx, error) {
	return compileOHLC(c, a, x, candleArgs)
}
func compileBar(c *compiler, a []cx, x *callX) (cx, error) { return compileOHLC(c, a, x, barArgs) }

// compileOHLC is a plot of a bar's open, high, low and close: the close as
// its value, the rest in m.PlotCandles.
func compileOHLC(c *compiler, a []cx, x *callX, at ohlcArgs) (cx, error) {
	if err := need(x, a, []string{"open", "high", "low", "close"}, "open", "high", "low", "close"); err != nil {
		return cx{}, err
	}
	f := &fixedArgs{x: x}
	title, over := f.text("title", a[4], at.title), c.forced(a[at.overlay], f)
	format, precision := f.lookOf(a[at.format], a[at.format+1], "")
	if f.err != nil {
		return cx{}, f.err
	}
	col, first, dynamic := colorArg(a[at.color], defaultPlotColor)
	wick, border := naX, naX
	if at.wick >= 0 {
		wick, _, _ = colorArg(a[at.wick], defaultPlotColor)
		border, _, _ = colorArg(a[at.border], defaultPlotColor)
	}
	j := len(c.s.Plots)
	hidden, shown := drawArgs(fmt.Sprintf("plot:%d", j), a[at.display], a[at.showLast])
	c.s.Plots = append(c.s.Plots, Plot{Title: title, Color: first, Dynamic: dynamic, Style: at.style, Width: 1, Hidden: hidden, ForceOverlay: over, Format: format, Precision: precision, Order: c.s.placed()})
	c.s.uniformPlots = append(c.s.uniformPlots, false)
	c.s.plotColors = append(c.s.plotColors, col.kv)
	open, high, low, last := c.operand(a[0]), c.operand(a[1]), c.operand(a[2]), c.operand(a[3])
	body, wicks, borders := c.operand(col), c.operand(wick), c.operand(border)
	return cx{k: kVoid, f: func(m *Machine) float64 {
		o, h, l, cl := open.get(m), high.get(m), low.get(m), last.get(m)
		cs := &m.PlotCandles[j]
		if math.IsNaN(o) || math.IsNaN(h) || math.IsNaN(l) || math.IsNaN(cl) {
			o, h, l, cl = nan, nan, nan, nan
		} else {
			h, l = math.Max(math.Max(o, cl), math.Max(h, l)), math.Min(math.Min(o, cl), math.Min(h, l))
		}
		m.Plots[j][m.i] = cl
		m.PlotColors[j][m.i] = body.get(m)
		cs.Open[m.i], cs.High[m.i], cs.Low[m.i] = o, h, l
		cs.Wick[m.i], cs.Border[m.i] = wicks.get(m), borders.get(m)
		if m.i == 0 {
			shown(m)
		}
		return nan
	}}, nil
}
