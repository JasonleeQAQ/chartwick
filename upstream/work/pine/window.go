package pine

import "slices"

// The functions of a source's last values: what they keep of it, and how
// they go through it.
//
// A sum is na as soon as one of its values is, so that where na is to give
// na the values need not be looked through for it first.

// record keeps v's values by bar in a buffer of its own.
func (c *compiler) record(v cx) (func(m *Machine) float64, int) {
	x, b := c.operand(v), c.slot(seriesBuffer, false)
	if reg := x.reg; reg >= 0 {
		return func(m *Machine) float64 {
			v := m.regs[reg]
			m.buf[b][m.i] = v
			return v
		}, b
	}
	f := x.f
	return func(m *Machine) float64 {
		v := f(m)
		m.buf[b][m.i] = v
		return v
	}, b
}

// win is the last n values of buffer b up to the bar, nil while fewer.
func win(m *Machine, b, n int) []float64 {
	if n < 1 || m.i < n-1 {
		return nil
	}
	return m.buf[b][m.i-n+1 : m.i+1]
}

// span is how many bars a window has: n, unless by gives it.
type span struct {
	n  int
	by func(m *Machine) int
}

func (c *compiler) span(v cx) span {
	if v.konst && v.k == kFloat {
		return span{n: length(v.kv)}
	}
	f := v.f
	return span{by: func(m *Machine) int { return length(f(m)) }}
}

func (s span) get(m *Machine) int {
	if s.by == nil {
		return s.n
	}
	return s.by(m)
}

// window is the last ln values of src, nil while there are fewer. It is to
// be worked out on every bar.
func (c *compiler) window(src, ln cx) func(m *Machine) []float64 {
	x, n, b := c.operand(src), c.span(ln), c.slot(seriesBuffer, false)
	return func(m *Machine) []float64 {
		v := x.get(m)
		m.buf[b][m.i] = v
		return win(m, b, n.get(m))
	}
}

// rolling is a function of a source's last length values: f is given
// them, oldest first, and none while there are fewer. One argument is the
// length, the source then def ("high" for ta.highest).
func rolling(def string, f func(w []float64) float64) *bfn {
	return rollingBy(def, f, func(c *compiler, src, ln cx) cx { return c.over(src, ln, f) })
}

// rollingBy is rolling with a way of its own to work f out on every bar.
func rollingBy(def string, f func(w []float64) float64, over func(c *compiler, src, ln cx) cx) *bfn {
	params := []string{"source", "length"}
	return &bfn{params: params, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		src, ln := a[0], a[1]
		if def != "" && !given(ln) {
			src, ln = c.barX(def), a[0]
		}
		if err := complete(x.fn, x.t, params, []cx{src, ln}, params); err != nil {
			return cx{}, err
		}
		if c.local > c.depth && src.hist != nil { // c.depth counts the functions among c.local
			// In an if, a switch or a loop, the call may not run on every bar,
			// and a window it kept would have holes: one of high, of a variable,
			// is read from the source's own past instead.
			if src.histSlot > 0 {
				c.requireHistory(src.histSlot-1, ln)
			}
			fill, bars := pastOf(src), c.span(ln)
			return numX(func(m *Machine) float64 {
				n := bars.get(m)
				if n < 1 || m.i < n-1 {
					return nan
				}
				if cap(m.spare) < n {
					m.spare = make([]float64, n)
				}
				w := m.spare[:n]
				fill(m, w)
				return f(w)
			}), nil
		}
		return over(c, src, ln), nil
	}}
}

// percentRank is how many of the length values before the newest are not
// above it, in percent: with it that is a window of one more.
func percentRank() *bfn {
	b := rolling("", func(w []float64) float64 {
		cur := w[len(w)-1]
		if cur != cur {
			return nan
		}
		k := 0
		for _, v := range w[:len(w)-1] {
			one := 0
			if v <= cur { // no jump: there is no guessing this one
				one = 1
			}
			k += one
		}
		return 100 * float64(k) / float64(len(w)-1)
	})
	compile := b.compile
	b.compile = func(c *compiler, a []cx, x *callX) (cx, error) {
		if n := a[1]; n.k == kFloat {
			a = slices.Clone(a)
			if f := n.f; n.konst {
				a[1] = konstX(n.kv + 1)
			} else {
				a[1] = numX(func(m *Machine) float64 { return f(m) + 1 })
			}
		}
		return compile(c, a, x)
	}
	return b
}

// pastOf fills w with the last values of src, which has a history of its
// own; there are as many bars.
func pastOf(src cx) func(m *Machine, w []float64) {
	if slot := src.histSlot - 1; slot >= 0 {
		return func(m *Machine, w []float64) {
			n := len(w) - 1
			w[n] = m.regs[slot]
			b, at := m.buf[slot], m.i-n
			if mask := m.masks[slot]; mask >= 0 {
				at &= mask
			}
			if k := copy(w[:n], b[at:]); k < n { // the buffer is a ring
				copy(w[k:n], b)
			}
		}
	}
	if of := barValues[src.source]; of != barIndex {
		return func(m *Machine, w []float64) {
			for k := range w {
				w[k] = of.at(m, m.i-len(w)+1+k)
			}
		}
	}
	hist := src.hist
	return func(m *Machine, w []float64) {
		for k := range w {
			w[len(w)-1-k] = hist(m, k)
		}
	}
}

// over is f of the last ln values of src, na while there are fewer.
func (c *compiler) over(src, ln cx, f func(w []float64) float64) cx {
	last := c.window(src, ln)
	return numX(func(m *Machine) float64 {
		if w := last(m); w != nil {
			return f(w)
		}
		return nan
	})
}

func (c *compiler) sma(src, ln cx) cx { return c.over(src, ln, mean) }
func (c *compiler) wma(src, ln cx) cx { return c.over(src, ln, wmaOf) }

// smooth is src smoothed, see smoothing.
func (c *compiler) smooth(src, ln cx, alpha func(n int) float64) cx {
	x, bars := c.operand(src), c.span(ln)
	b, o := c.slot(seriesBuffer, false), c.previousSlot()
	fixed := 0.0
	if bars.by == nil {
		fixed = alpha(bars.n)
	}
	return numX(func(m *Machine) float64 {
		v := x.get(m)
		m.buf[b][m.i] = v
		n, r := bars.get(m), nan
		if m.i > 0 {
			r = m.history(o, 1)
		}
		if r == r && n >= 1 {
			al := fixed
			if bars.by != nil {
				al = alpha(n)
			}
			r = al*v + (1-al)*r
		} else if w := win(m, b, n); w != nil {
			r = mean(w)
		} else {
			r = nan
		}
		m.regs[o] = r
		return r
	})
}

func anyNaN(w []float64) bool {
	for _, v := range w {
		if v != v {
			return true
		}
	}
	return false
}

// sum, mean and wmaOf are na when one of w is.
func sum(w []float64) float64 {
	s := 0.0
	for _, v := range w {
		s += v
	}
	return s
}

func mean(w []float64) float64 { return sum(w) / float64(len(w)) }

func wmaOf(w []float64) float64 {
	s, norm := 0.0, 0.0
	for j, v := range w {
		wt := float64(j + 1)
		s += v * wt
		norm += wt
	}
	return s / norm
}

// highest and lowest are the first of the greatest and of the least of w,
// na left out; na when there is nothing else.
func highest(w []float64) float64 {
	r, w := firstNumber(w)
	for _, v := range w {
		if v > r {
			r = v
		}
	}
	return r
}

func lowest(w []float64) float64 {
	r, w := firstNumber(w)
	for _, v := range w {
		if v < r {
			r = v
		}
	}
	return r
}

// extreme is highest or lowest of a window that moves by a bar at a time:
// that of the bar before still holds, but where it was the value that leaves
// or the new one goes beyond it.
type extreme struct {
	up           bool
	value, count int // registers: what it was, and of how many values
}

func (c *compiler) extreme(up bool) extreme {
	return extreme{up, c.previousSlot(), c.previousSlot()}
}

// of is it of the last n values in the buffer b, na while there are fewer.
func (e extreme) of(m *Machine, b, n int) float64 {
	w := win(m, b, n)
	if w == nil {
		return nan
	}
	r, v := nan, w[n-1]
	if m.i >= n && m.history(e.count, 1) == float64(n) {
		r = m.history(e.value, 1)
	}
	switch {
	case r != r || m.buf[b][m.i-n] == r:
		if e.up {
			r = highest(w)
		} else {
			r = lowest(w)
		}
	case e.up && v > r || !e.up && v < r:
		r = v
	}
	m.regs[e.value], m.regs[e.count] = r, float64(n)
	return r
}

// extremeOver is the extreme of the last ln values of src.
func extremeOver(up bool) func(c *compiler, src, ln cx) cx {
	return func(c *compiler, src, ln cx) cx {
		x, n, b, e := c.operand(src), c.span(ln), c.slot(seriesBuffer, false), c.extreme(up)
		return numX(func(m *Machine) float64 {
			v := x.get(m)
			m.buf[b][m.i] = v
			return e.of(m, b, n.get(m))
		})
	}
}

// firstNumber is the first of w that is not na, and those after it.
func firstNumber(w []float64) (float64, []float64) {
	for i, v := range w {
		if v == v {
			return v, w[i+1:]
		}
	}
	return nan, nil
}
