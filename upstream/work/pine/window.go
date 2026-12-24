package pine

import "slices"

// The functions of a source's last values: what they keep of it, and how
// they go through it.
//
// Most of them are of the last values there are: an na one is left out, and so
// is a bar on which the call does not run. Those that go by bars instead
// (ta.linreg, ta.alma, ta.dev and a few more) are na while an na is among theirs.

// lastOnes are the values a call was given, na left out, one after the other.
type lastOnes struct{ b, count int } // their buffer, and a register: how many there are

func (c *compiler) keep() lastOnes { return lastOnes{c.slot(seriesBuffer, false), c.slot(1, true)} }

// add takes in v and gives how many there are then. Of several on a bar, in a
// loop, the last one stays.
func (k lastOnes) add(m *Machine, v float64) int {
	if v != v {
		return m.times(k.count)
	}
	n := m.came(k.count)
	m.buf[k.b][n] = v
	return n + 1
}

// last are the newest n of the count values there are, nil where they are fewer.
func (k lastOnes) last(m *Machine, count, n int) []float64 {
	if n < 1 || count < n {
		return nil
	}
	return m.buf[k.b][count-n : count]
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

// window is the last ln values of src that are not na, nil while there are
// fewer and where the newest is na.
func (c *compiler) window(src, ln cx) func(m *Machine) []float64 {
	x, n, k := c.operand(src), c.span(ln), c.keep()
	return func(m *Machine) []float64 {
		v := x.get(m)
		count, bars := k.add(m, v), n.get(m)
		if v != v {
			return nil
		}
		return k.last(m, count, bars)
	}
}

// lastBars is what src was on the last ln bars, na among it, nil while there
// are fewer.
func (c *compiler) lastBars(src, ln cx) func(m *Machine) []float64 {
	x, n, t := c.operand(src), c.span(ln), c.track()
	return func(m *Machine) []float64 {
		t.put(m, x.get(m))
		return t.win(m, n.get(m))
	}
}

// rolling is a function of a source's last length values: f is given
// them, oldest first, and none while there are fewer.
func rolling(f func(w []float64) float64) *bfn {
	return rollingBy("", func(c *compiler, src, ln cx) cx { return c.over(src, ln, f) })
}

// standing is rolling for a function that on a bar without a value is still
// what it was.
func standing(f func(w []float64) float64) *bfn {
	return rollingBy("", func(c *compiler, src, ln cx) cx {
		x, n, k := c.operand(src), c.span(ln), c.keep()
		return numX(func(m *Machine) float64 {
			if w := k.last(m, k.add(m, x.get(m)), n.get(m)); w != nil {
				return f(w)
			}
			return nan
		})
	})
}

// rollingBy is a function of a source and a length that over compiles. One
// argument is the length, the source then def ("high" for ta.highest).
func rollingBy(def string, over func(c *compiler, src, ln cx) cx) *bfn {
	params := []string{"source", "length"}
	return &bfn{params: params, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		src, ln := a[0], a[1]
		if def != "" && !given(ln) {
			src, ln = c.barX(def), a[0]
		}
		if err := complete(x.fn, x.t, params, []cx{src, ln}, params); err != nil {
			return cx{}, err
		}
		return over(c, src, ln), nil
	}}
}

// byBars is a function of what a source was on the last length bars.
func byBars(f func(w []float64) float64) *bfn {
	params := []string{"source", "length"}
	return &bfn{params: params, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		src, ln := a[0], a[1]
		if err := complete(x.fn, x.t, params, a, params); err != nil {
			return cx{}, err
		}
		last := c.lastBars(src, ln)
		return numX(func(m *Machine) float64 {
			if w := last(m); w != nil {
				return f(w)
			}
			return nan
		}), nil
	}}
}

// percentRank is how many of the length values before the newest are not
// above it, in percent: with it that is a window of one more.
func percentRank() *bfn {
	b := byBars(func(w []float64) float64 {
		cur := w[len(w)-1]
		if cur != cur {
			return nan
		}
		k := 0
		for _, v := range w[:len(w)-1] {
			one := 0
			if v-cur <= apart { // no jump: there is no guessing this one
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

// over is f of the last ln values of src, na while there are fewer and where
// src is.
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

// wma goes by bars: one without a value counts with the value before.
func (c *compiler) wma(src, ln cx) cx {
	x, n, k, real := c.operand(src), c.span(ln), c.keep(), c.slot(1, true)
	return numX(func(m *Machine) float64 {
		v, has := x.get(m), 0.0
		if m.i > 0 {
			has = nzOr(m.history(real, 1), 0)
		}
		bars := n.get(m)
		if v != v {
			if has > 0 {
				k.add(m, m.buf[k.b][int(m.history(k.count, 1))-1])
			}
			return nan
		}
		count := k.add(m, v)
		m.regs[real] = has + 1
		if w := k.last(m, count, bars); w != nil && has+1 >= float64(bars) {
			return wmaOf(w)
		}
		return nan
	})
}

// smooth is src smoothed, see smoothing.
func (c *compiler) smooth(src, ln cx, alpha func(n int) float64) cx {
	x, bars := c.operand(src), c.span(ln)
	k, o := c.keep(), c.slot(1, true)
	fixed := 0.0
	if bars.by == nil {
		fixed = alpha(bars.n)
	}
	return numX(func(m *Machine) float64 {
		v := x.get(m)
		n, r := bars.get(m), nan
		if v != v {
			return nan // and goes on from where it was
		}
		count := k.add(m, v)
		if m.i > 0 {
			r = m.history(o, 1)
		}
		if r == r && n >= 1 {
			al := fixed
			if bars.by != nil {
				al = alpha(n)
			}
			r = al*v + (1-al)*r
		} else if w := k.last(m, count, n); w != nil {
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

// extreme is highest or lowest of the last values: that of the bar before
// still holds, but where it was the value that leaves or the new one goes
// beyond it. While there are fewer values than asked for it is of those there
// are, from the bar on by which there could be as many.
type extreme struct {
	lastOnes
	up        bool
	value, of int // registers: what it was, and of the last how many
}

func (c *compiler) extreme(up bool) extreme {
	return extreme{c.keep(), up, c.slot(1, true), c.slot(1, true)}
}

// with takes in v and gives it of the last n values.
func (e extreme) with(m *Machine, v float64, n int) float64 {
	count := e.add(m, v)
	if n < 1 || count == 0 {
		return nan
	}
	r := nan
	if v != v {
		if m.regs[e.of] == float64(n) {
			r = m.regs[e.value]
		}
	} else if m.i > 0 && m.history(e.of, 1) == float64(n) {
		r = m.history(e.value, 1)
	}
	switch w := m.buf[e.b][max(0, count-n):count]; {
	case r != r || v == v && count > n && m.buf[e.b][count-n-1] == r:
		if e.up {
			r = highest(w)
		} else {
			r = lowest(w)
		}
	case e.up && v > r || !e.up && v < r:
		r = v
	}
	m.regs[e.value], m.regs[e.of] = r, float64(n)
	if m.i < n-1 {
		return nan
	}
	return r
}

// extremeOver is the extreme of the last ln values of src.
func extremeOver(up bool) func(c *compiler, src, ln cx) cx {
	return func(c *compiler, src, ln cx) cx {
		x, n, e := c.operand(src), c.span(ln), c.extreme(up)
		return numX(func(m *Machine) float64 {
			v := x.get(m)
			return e.with(m, v, n.get(m))
		})
	}
}

// placed are kept values and the bars they are of.
type placed struct {
	lastOnes
	bars int // a buffer
}

func (c *compiler) place() placed { return placed{c.keep(), c.slot(seriesBuffer, false)} }

func (p placed) add(m *Machine, v float64) int {
	n := p.lastOnes.add(m, v)
	if v == v {
		m.buf[p.bars][n-1] = float64(m.i)
	}
	return n
}

// extremeBars is how many bars back the highest (sign 1) or the lowest of the
// last ln values is, negative: the newest of those alike.
func extremeBars(sign float64) func(c *compiler, src, ln cx) cx {
	return func(c *compiler, src, ln cx) cx {
		x, bars, p := c.operand(src), c.span(ln), c.place()
		return numX(func(m *Machine) float64 {
			count, n := p.add(m, x.get(m)), bars.get(m)
			if n < 1 || count == 0 || m.i < n-1 {
				return nan
			}
			from := max(0, count-n)
			return m.buf[p.bars][from+newestExtreme(m.buf[p.b][from:count], sign)] - float64(m.i)
		})
	}
}

// newestExtreme is where in w the highest (sign 1) or the lowest value is, the
// newest of those alike.
func newestExtreme(w []float64, sign float64) int {
	at := len(w) - 1
	for j := at - 1; j >= 0; j-- {
		if (w[j]-w[at])*sign > 0 {
			at = j
		}
	}
	return at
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
