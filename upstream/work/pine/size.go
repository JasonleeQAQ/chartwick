package pine

import "math/bits"

// Requests is whether the script asks for data besides the chart's bars, so
// that RunData may take a while where Run does not.
func (s *Script) Requests() bool { return s.nsec > 0 || s.Strategy.BarMagnifier }

// maxColumns bounds the numbers kept by the bar: a script of thousands of
// plots or histories would take gigabytes on a long chart.
const maxColumns = 16 << 20

// columns is about how many numbers s keeps for each bar. What is drawn is
// counted for the copies made of it on the way to the chart, too.
func (s *Script) columns() int {
	n := 8*(len(s.Plots)+len(s.Fills)+len(s.Shapes)) + 4*(len(s.Bgs)+len(s.Barcolors)+len(s.Alerts))
	for _, slot := range s.slots {
		if slot.lookback < 0 {
			n++
		}
	}
	return n
}

// fit gives all that is kept by the bar room for n bars, from being the
// first that is run.
func (m *Machine) fit(n, from int) {
	s := m.s
	m.fitted = n
	grow := func(b []float64) []float64 {
		if cap(b) < n {
			capacity := n
			if len(b) > 0 {
				capacity += n/4 + 64
			}
			g := make([]float64, n, capacity)
			copy(g, b[:min(from, len(b))])
			return g
		}
		return b[:n]
	}
	m.writable = m.writable[:0]
	columns := func(bs [][]float64, k int) [][]float64 {
		if len(bs) != k {
			return make([][]float64, k)
		}
		return bs
	}
	growAll := func(bs [][]float64, k int) [][]float64 {
		bs = columns(bs, k)
		for j := range bs {
			bs[j] = grow(bs[j])
			m.writable = append(m.writable, bs[j])
		}
		return bs
	}
	if len(m.buf) != len(s.slots) {
		m.regs = make([]float64, len(s.slots))
		m.masks = make([]int, len(s.slots))
		m.buf = make([][]float64, len(s.slots))
		for j, slot := range s.slots {
			k := slot.lookback
			if k != 0 && k != seriesBuffer && k != countedBuffer {
				m.histories = append(m.histories, j)
			}
		}
	}
	for j, slot := range s.slots {
		k := slot.lookback
		switch {
		case k < 0:
			m.buf[j] = grow(m.buf[j])
			m.masks[j] = -1
		case k > 0 && n > 0 && len(m.buf[j]) <= min(k, n-1):
			size := 1 << bits.Len(uint(min(k, n-1)))
			m.buf[j] = growRing(m.buf[j], size, from)
			m.masks[j] = size - 1
		}
	}
	m.Plots = growAll(m.Plots, len(s.Plots))
	if len(m.PlotCandles) != len(s.Plots) {
		m.PlotCandles = make([]CandleSeries, len(s.Plots))
	}
	for j, p := range s.Plots {
		if p.OHLC() {
			c := &m.PlotCandles[j]
			for _, row := range []*[]float64{&c.Open, &c.High, &c.Low, &c.Wick, &c.Border} {
				*row = grow(*row)
				m.writable = append(m.writable, *row)
			}
		}
	}
	prepare := func(row *[]float64, constant bool, v float64) {
		if constant {
			*row = m.constantSeries(v, n)
			return
		}
		*row = grow(*row)
		m.writable = append(m.writable, *row)
	}
	m.PlotColors = columns(m.PlotColors, len(s.Plots))
	for j := range s.Plots {
		prepare(&m.PlotColors[j], s.uniformPlots[j], s.plotColors[j])
	}
	m.FillColors = columns(m.FillColors, len(s.Fills))
	m.FillTopVal = columns(m.FillTopVal, len(s.Fills))
	m.FillBotVal = columns(m.FillBotVal, len(s.Fills))
	m.FillTopCol = columns(m.FillTopCol, len(s.Fills))
	m.FillBotCol = columns(m.FillBotCol, len(s.Fills))
	for j, f := range s.Fills {
		prepare(&m.FillColors[j], f.Gradient, nan)
		for _, group := range [][][]float64{m.FillTopVal, m.FillBotVal, m.FillTopCol, m.FillBotCol} {
			prepare(&group[j], !f.Gradient, nan)
		}
	}
	m.BgColors = growAll(m.BgColors, len(s.Bgs))
	m.BarColors = growAll(m.BarColors, len(s.Barcolors))
	m.ShapeVals = growAll(m.ShapeVals, len(s.Shapes))
	m.ShapeCols = growAll(m.ShapeCols, len(s.Shapes))
	m.ShapeTextCols = growAll(m.ShapeTextCols, len(s.Shapes))
	m.AlertVals = growAll(m.AlertVals, len(s.Alerts))
	if len(m.PlotOffset) != len(s.Plots) {
		m.PlotOffset, m.PlotWidth = make([]int, len(s.Plots)), make([]float64, len(s.Plots))
		for j, p := range s.Plots {
			m.PlotWidth[j] = p.Width
		}
	}
	if len(m.HlinePrice) != len(s.Hlines) {
		m.HlinePrice = make([]float64, len(s.Hlines))
		m.HlineColor = make([]float64, len(s.Hlines))
	}
	if len(m.ShapeOff) != len(s.Shapes) {
		m.ShapeOff = make([]int, len(s.Shapes))
	}
	if len(m.BgOff) != len(s.Bgs) {
		m.BgOff = make([]int, len(s.Bgs))
	}
	if len(m.BarColorOff) != len(s.Barcolors) {
		m.BarColorOff = make([]int, len(s.Barcolors))
	}
}
