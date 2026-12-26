package pine

import (
	"math"
	"slices"
	"sort"
	"time"
)

// bfn is a built-in function: its parameters by name, in order, and how a
// call of it compiles.
type bfn struct {
	params  []string
	pure    bool // the same arguments give the same value: constant for constants
	global  bool // only at the top level of the script
	compile func(c *compiler, a []cx, x *callX) (cx, error)
}

var nan = math.NaN()

func given(a cx) bool { return a.k != kMissing }

// need checks that the arguments named are given, and are numbers.
func need(x *callX, a []cx, params []string, names ...string) error {
	for _, n := range names {
		i := slices.Index(params, n)
		if i < 0 || i >= len(a) || !given(a[i]) {
			return errAt(x.t, "%s 少了参数 %s", x.fn, n)
		}
		if a[i].k != kFloat {
			return errAt(a[i].tok, "%s 的参数 %s 要是数值", x.fn, n)
		}
	}
	return nil
}

// or is a, or def when not given.
func or(a cx, def float64) cx {
	if !given(a) {
		return konstX(def)
	}
	return a
}

// length is a number of bars: v rounded, 0 for na.
func length(v float64) int {
	if n := int(v); float64(n) == v {
		return n
	}
	return rounded(v)
}

func rounded(v float64) int {
	if v != v {
		return 0
	}
	return int(math.Round(v))
}

// smoothing is ta.ema (alpha 2/(n+1)) or ta.rma (1/n): seeded with the SMA
// of the first n values, then each value weighed in by alpha.
func smoothing(alpha func(n int) float64) *bfn {
	return &bfn{params: []string{"source", "length"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		if err := need(x, a, []string{"source", "length"}, "source", "length"); err != nil {
			return cx{}, err
		}
		return c.smooth(a[0], a[1], alpha), nil
	}}
}

func emaAlpha(n int) float64 { return 2 / float64(n+1) }
func rmaAlpha(n int) float64 { return 1 / float64(n) }

func (c *compiler) barX(key string) cx {
	if ofRange[key] {
		c.readsRange()
	}
	of := barValues[key]
	v := inReg(c.barReg(key))
	v.hist = func(m *Machine, k int) float64 {
		if k > m.i {
			return nan
		}
		return of.at(m, m.i-k)
	}
	v.source = key
	return v
}

// trX is the true range; na on the first bar unless handleNa, then high - low.
func trX(handleNa bool) cx {
	return numX(func(m *Machine) float64 { return trueRange(m, handleNa) })
}

func trueRange(m *Machine, handleNa bool) float64 {
	b := m.bars[m.i]
	if m.i == 0 {
		if handleNa {
			return b.H - b.L
		}
		return nan
	}
	pc := m.bars[m.i-1].C
	return math.Max(b.H-b.L, math.Max(math.Abs(b.H-pc), math.Abs(b.L-pc)))
}

// pure is a function of numbers that gives what f makes of them.
func pure(params []string, f func(a []num) func(m *Machine) float64) *bfn {
	return direct(params, func(c *compiler, a []cx) cx { return numX(f(c.operands(a))) })
}

// direct is pure for what gives its value in other ways as well.
func direct(params []string, f func(c *compiler, a []cx) cx) *bfn {
	return &bfn{params: params, pure: true, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		for i, v := range a {
			if given(v) && v.k != kFloat {
				return cx{}, errAt(v.tok, "%s 的参数 %s 要是数值", x.fn, params[min(i, len(params)-1)])
			}
		}
		return f(c, a), nil
	}}
}

func math1(fn func(float64) float64) *bfn {
	return pure([]string{"number"}, func(a []num) func(m *Machine) float64 {
		x := a[0]
		return func(m *Machine) float64 { return fn(x.get(m)) }
	})
}

// fold folds the numbers given, as math.max does: na when one is.
func fold(fn func(a, b float64) float64, avg bool) *bfn {
	return &bfn{params: []string{"number0", "number1", "number…"}, pure: true, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		var xs []cx
		for _, v := range a {
			if given(v) {
				if v.k != kFloat {
					return cx{}, errAt(v.tok, "%s 的参数要是数值", x.fn)
				}
				xs = append(xs, v)
			}
		}
		if len(xs) < 2 {
			return cx{}, errAt(x.t, "%s 至少要两个数", x.fn)
		}
		nums := c.operands(xs)
		if a, b := nums[0], nums[1]; len(nums) == 2 && !avg { // fn of na is na
			return numX(func(m *Machine) float64 { x := a.get(m); return fn(x, b.get(m)) }), nil
		}
		return numX(func(m *Machine) float64 {
			r := nums[0].get(m)
			for _, v := range nums[1:] {
				y := v.get(m)
				if r != r || y != y {
					return nan
				}
				r = fn(r, y)
			}
			if avg {
				return r / float64(len(nums))
			}
			return r
		}), nil
	}}
}

var builtinFuncs map[string]*bfn

func init() {
	builtinFuncs = map[string]*bfn{
		"na": direct([]string{"x"}, func(c *compiler, a []cx) cx {
			if x := c.operands(a)[0]; x.reg < 0 {
				f := x.f
				return flagX(func(m *Machine) bool { v := f(m); return v != v })
			} else {
				reg := x.reg
				return flagX(func(m *Machine) bool { v := m.regs[reg]; return v != v })
			}
		}),
		"nz": pure([]string{"source", "replacement"}, func(a []num) func(m *Machine) float64 {
			x, r := a[0], a[1].or(0)
			return func(m *Machine) float64 {
				if v := x.get(m); v == v {
					return v
				}
				return r.get(m)
			}
		}),
		"iff": pure([]string{"condition", "then", "_else"}, func(a []num) func(m *Machine) float64 {
			cond, yes, no := a[0], a[1], a[2]
			return func(m *Machine) float64 {
				if truth(cond.get(m)) {
					return yes.get(m)
				}
				return no.get(m)
			}
		}),
		"int": math1(math.Trunc),
		"float": direct([]string{"x"}, func(_ *compiler, a []cx) cx {
			v := numX(a[0].f)
			v.fast = a[0].fast
			return v
		}),
		"color": pure([]string{"x", "transp"}, func(a []num) func(m *Machine) float64 {
			col, tr := a[0], a[1]
			if !tr.given() {
				return col.get
			}
			return func(m *Machine) float64 { // version 3's color.new
				r, g, b, _, ok := Unpack(col.get(m))
				if !ok {
					return nan
				}
				return Pack(r, g, b, alphaOf(tr.get(m)))
			}
		}),
		"bool": direct([]string{"x"}, func(c *compiler, a []cx) cx { return flagX(c.when(a[0])) }),
		"fixnan": {params: []string{"source"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"source"}, "source"); err != nil {
				return cx{}, err
			}
			o := c.previousSlot()
			src := c.operand(a[0])
			return numX(func(m *Machine) float64 {
				v := src.get(m)
				if v != v && m.i > 0 {
					v = m.history(o, 1)
				}
				m.regs[o] = v
				return v
			}), nil
		}},

		"math.abs": pure([]string{"number"}, func(a []num) func(m *Machine) float64 {
			x := a[0]
			return func(m *Machine) float64 { return math.Abs(x.get(m)) }
		}),
		"math.acos":      math1(math.Acos),
		"math.asin":      math1(math.Asin),
		"math.atan":      math1(math.Atan),
		"math.ceil":      math1(math.Ceil),
		"math.cos":       math1(math.Cos),
		"math.exp":       math1(math.Exp),
		"math.floor":     math1(math.Floor),
		"math.log":       math1(math.Log),
		"math.log10":     math1(math.Log10),
		"math.sin":       math1(math.Sin),
		"math.sqrt":      math1(math.Sqrt),
		"math.tan":       math1(math.Tan),
		"math.todegrees": math1(func(v float64) float64 { return v * 180 / math.Pi }),
		"math.toradians": math1(func(v float64) float64 { return v * math.Pi / 180 }),
		"math.sign": math1(func(v float64) float64 {
			switch {
			case v > 0:
				return 1
			case v < 0:
				return -1
			}
			return v
		}),
		"math.pow": pure([]string{"base", "exponent"}, func(a []num) func(m *Machine) float64 {
			x, y := a[0], a[1]
			return func(m *Machine) float64 { b := x.get(m); return math.Pow(b, y.get(m)) }
		}),
		"math.round": pure([]string{"number", "precision"}, func(a []num) func(m *Machine) float64 {
			x, digits := a[0], a[1]
			if !digits.given() {
				return func(m *Machine) float64 { return roundHalfAway(x.get(m)) }
			}
			return func(m *Machine) float64 {
				v, d := x.get(m), digits.get(m)
				if d > 0 {
					return roundTo(v, math.Pow(10, math.Round(min(d, 16))))
				}
				return roundHalfAway(v)
			}
		}),
		"math.round_to_mintick": {params: []string{"number"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			return numX(func(m *Machine) float64 {
				if t := m.tick(); t < 1 {
					return roundTo(a[0].f(m), 1/t)
				} else {
					return roundHalfAway(a[0].f(m)/t) * t
				}
			}), nil
		}},
		"math.max": fold(func(a, b float64) float64 { return max(a, b) }, false),
		"math.min": fold(func(a, b float64) float64 { return min(a, b) }, false),
		"math.avg": fold(func(a, b float64) float64 { return a + b }, true),
		"math.sum": rolling(sum),

		"ta.sma": rolling(mean),
		"ta.ema": smoothing(emaAlpha),
		"ta.rma": smoothing(rmaAlpha),
		"ta.wma": rollingBy("", (*compiler).wma),
		"ta.stdev": {params: []string{"source", "length", "biased"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			return c.deviation(a, x, true)
		}},
		"ta.variance": {params: []string{"source", "length", "biased"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			return c.deviation(a, x, false)
		}},
		"ta.dev": byBars(func(w []float64) float64 {
			mu := mean(w)
			if mu != mu {
				return nan
			}
			s := 0.0
			for _, v := range w {
				s += math.Abs(v - mu)
			}
			return s / float64(len(w))
		}),
		"ta.median": standing(func(w []float64) float64 {
			s := slices.Clone(w)
			sort.Float64s(s)
			if len(s)%2 == 1 {
				return s[len(s)/2]
			}
			return (s[len(s)/2-1] + s[len(s)/2]) / 2
		}),
		"ta.highest":     rollingBy("high", extremeOver(true)),
		"ta.lowest":      rollingBy("low", extremeOver(false)),
		"ta.highestbars": rollingBy("high", extremeBars(1)),
		"ta.lowestbars":  rollingBy("low", extremeBars(-1)),
		"ta.range": rollingBy("", func(c *compiler, src, ln cx) cx {
			x, n, top, bottom := c.operand(src), c.span(ln), c.extreme(true), c.extreme(false)
			return numX(func(m *Machine) float64 {
				v := x.get(m)
				bars := n.get(m)
				hi, lo := top.with(m, v, bars), bottom.with(m, v, bars)
				if v != v {
					return nan
				}
				return hi - lo
			})
		}),
		"ta.percentrank": percentRank(),
		"ta.vwma": {params: []string{"source", "length"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"source", "length"}, "source", "length"); err != nil {
				return cx{}, err
			}
			src := c.operand(a[0])
			pv := c.sma(numX(func(m *Machine) float64 { return src.get(m) * m.bars[m.i].V }), a[1]).f
			v := c.sma(c.barX("volume"), a[1]).f
			return numX(func(m *Machine) float64 {
				p, q := pv(m), v(m)
				if q == 0 {
					return nan
				}
				return p / q
			}), nil
		}},
		"ta.hma": {params: []string{"source", "length"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"source", "length"}, "source", "length"); err != nil {
				return cx{}, err
			}
			ln := a[1].f
			half := c.wma(a[0], numX(func(m *Machine) float64 { return math.Floor(ln(m) / 2) })).f
			full := c.wma(a[0], a[1]).f
			diff := numX(func(m *Machine) float64 { h := half(m); return 2*h - full(m) })
			return c.wma(diff, numX(func(m *Machine) float64 { return math.Floor(math.Sqrt(ln(m))) })), nil
		}},
		"ta.alma": {params: []string{"series", "length", "offset", "sigma", "floor"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"series", "length", "offset", "sigma"}, "series", "length", "offset", "sigma"); err != nil {
				return cx{}, err
			}
			last, offset, width, floor := c.lastBars(a[0], a[1]), c.operand(a[2]), c.operand(a[3]), c.when(or(a[4], 0))
			return numX(func(m *Machine) float64 {
				w := last(m)
				if w == nil || anyNaN(w) {
					return nan
				}
				n := len(w)
				off := offset.get(m)
				sigma := width.get(m)
				mm := off * float64(n-1)
				if floor(m) {
					mm = math.Floor(mm)
				}
				s := float64(n) / sigma
				norm, sum := 0.0, 0.0
				for i := 0; i < n; i++ {
					wt := math.Exp(-((float64(i) - mm) * (float64(i) - mm)) / (2 * s * s))
					norm += wt
					sum += w[i] * wt
				}
				return sum / norm
			}), nil
		}},
		"ta.swma": {params: []string{"source"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"source"}, "source"); err != nil {
				return cx{}, err
			}
			last := c.lastBars(a[0], konstX(4))
			return numX(func(m *Machine) float64 {
				w := last(m)
				if w == nil {
					return nan
				}
				return w[0]/6 + w[1]*2/6 + w[2]*2/6 + w[3]/6
			}), nil
		}},
		"ta.linreg": {params: []string{"source", "length", "offset"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"source", "length"}, "source", "length"); err != nil {
				return cx{}, err
			}
			last, off := c.lastBars(a[0], a[1]), c.operand(or(a[2], 0))
			return numX(func(m *Machine) float64 {
				w := last(m)
				if w == nil {
					return nan
				}
				var sx, sy, sxx, sxy float64
				for j, v := range w {
					fx := float64(j)
					sx, sy, sxx, sxy = sx+fx, sy+v, sxx+fx*fx, sxy+fx*v
				}
				fn := float64(len(w))
				d := fn*sxx - sx*sx
				slope := 0.0
				if d != 0 {
					slope = (fn*sxy - sx*sy) / d
				}
				intercept := (sy - slope*sx) / fn
				return intercept + slope*(fn-1-off.get(m))
			}), nil
		}},
		"ta.correlation": {params: []string{"source1", "source2", "length"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"source1", "source2", "length"}, "source1", "source2", "length"); err != nil {
				return cx{}, err
			}
			ra, ba := c.record(a[0])
			rb, bb := c.record(a[1])
			bars := c.span(a[2])
			return numX(func(m *Machine) float64 {
				ra(m)
				rb(m)
				n := bars.get(m)
				wa, wb := ba.win(m, n), bb.win(m, n)
				if wa == nil {
					return nan
				}
				ma, mb := mean(wa), mean(wb)
				if ma != ma || mb != mb {
					return nan
				}
				var sab, saa, sbb float64
				for j := range wa {
					da, db := wa[j]-ma, wb[j]-mb
					sab, saa, sbb = sab+da*db, saa+da*da, sbb+db*db
				}
				if saa == 0 || sbb == 0 {
					return nan
				}
				return sab / math.Sqrt(saa*sbb)
			}), nil
		}},
		"ta.change": {params: []string{"source", "length"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			return c.change(a, x, func(v, old float64) float64 { return v - old })
		}},
		"ta.mom": {params: []string{"source", "length"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"source", "length"}, "source", "length"); err != nil {
				return cx{}, err
			}
			return c.change(a, x, func(v, old float64) float64 { return v - old })
		}},
		"ta.roc": {params: []string{"source", "length"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"source", "length"}, "source", "length"); err != nil {
				return cx{}, err
			}
			return c.change(a, x, func(v, old float64) float64 {
				if old == 0 {
					return nan
				}
				return 100 * (v - old) / old
			})
		}},
		"ta.rsi": {params: []string{"source", "length"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"source", "length"}, "source", "length"); err != nil {
				return cx{}, err
			}
			src, k, step := c.operand(a[0]), c.keep(), c.newLocal(false)
			up := c.smooth(numX(func(m *Machine) float64 { // the step from the value before
				v, d := src.get(m), nan
				if n := k.add(m, v); v == v && n > 1 {
					d = v - m.buf[k.b][n-2]
				}
				m.regs[step] = d
				return max(d, 0)
			}), a[1], rmaAlpha).f
			down := c.smooth(numX(func(m *Machine) float64 { return -min(m.regs[step], 0) }), a[1], rmaAlpha).f
			return numX(func(m *Machine) float64 {
				u := up(m)
				d := down(m)
				switch {
				case u != u || d != d:
					return nan
				case d <= apart:
					return 100
				case u <= apart:
					return 0
				}
				return 100 - 100/(1+u/d)
			}), nil
		}},
		"ta.tr": {params: []string{"handle_na"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			handle := c.when(or(a[0], 0))
			return numX(func(m *Machine) float64 { return trueRange(m, handle(m)) }), nil
		}},
		"ta.atr": {params: []string{"length"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"length"}, "length"); err != nil {
				return cx{}, err
			}
			return c.smooth(trX(true), a[0], rmaAlpha), nil
		}},
		"ta.cum": {params: []string{"source"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"source"}, "source"); err != nil {
				return cx{}, err
			}
			return c.cum(a[0]), nil
		}},
		"ta.max": {params: []string{"source"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			return c.allTime(a[0], math.Max), nil
		}},
		"ta.min": {params: []string{"source"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			return c.allTime(a[0], math.Min), nil
		}},
		"ta.cross": {params: []string{"source1", "source2"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			return c.cross(a, x, 0)
		}},
		"ta.crossover": {params: []string{"source1", "source2"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			return c.cross(a, x, 1)
		}},
		"ta.crossunder": {params: []string{"source1", "source2"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			return c.cross(a, x, -1)
		}},
		"ta.rising": {params: []string{"source", "length"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			return c.trend(a, x, 1)
		}},
		"ta.falling": {params: []string{"source", "length"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			return c.trend(a, x, -1)
		}},
		"ta.barssince": {params: []string{"condition"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"condition"}, "condition"); err != nil {
				return cx{}, err
			}
			last, cond := c.previousSlot(), c.when(a[0])
			return numX(func(m *Machine) float64 {
				at := nan
				if m.i > 0 {
					at = m.history(last, 1)
				}
				if cond(m) {
					at = float64(m.i)
				}
				m.regs[last] = at
				return float64(m.i) - at
			}), nil
		}},
		"ta.valuewhen": {params: []string{"condition", "source", "occurrence"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"condition", "source"}, "condition", "source"); err != nil {
				return cx{}, err
			}
			rc, bc := c.record(a[0])
			rs, bs := c.record(a[1])
			occ := c.span(or(a[2], 0))
			return numX(func(m *Machine) float64 {
				rc(m)
				rs(m)
				k, conds := occ.get(m), m.buf[bc.b]
				for j := bc.at(m); j >= 0; j-- {
					if truth(conds[j]) {
						if k == 0 {
							return m.buf[bs.b][j]
						}
						k--
					}
				}
				return nan
			}), nil
		}},
		"ta.pivothigh": {params: []string{"source", "leftbars", "rightbars"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			return c.pivot(a, x, "high", 1)
		}},
		"ta.pivotlow": {params: []string{"source", "leftbars", "rightbars"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			return c.pivot(a, x, "low", -1)
		}},
		"ta.macd": {params: []string{"source", "fastlen", "slowlen", "siglen"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"source", "fastlen", "slowlen", "siglen"}, "source", "fastlen", "slowlen", "siglen"); err != nil {
				return cx{}, err
			}
			fast, slow := c.smooth(a[0], a[1], emaAlpha).f, c.smooth(a[0], a[2], emaAlpha).f
			db, sb, hb := c.newLocal(false), c.newLocal(false), c.newLocal(false)
			sig := c.smooth(inReg(db), a[3], emaAlpha).f
			return tupleIn(func(m *Machine) {
				d := fast(m)
				d -= slow(m)
				m.regs[db] = d
				s := sig(m)
				m.regs[sb], m.regs[hb] = s, d-s
			}, db, sb, hb), nil
		}},
		"ta.stoch": {params: []string{"source", "high", "low", "length"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"source", "high", "low", "length"}, "source", "high", "low", "length"); err != nil {
				return cx{}, err
			}
			high, low := c.operand(a[1]), c.operand(a[2])
			src, bars := c.operand(a[0]), c.span(a[3])
			top, bottom := c.extreme(true), c.extreme(false)
			return numX(func(m *Machine) float64 {
				h := high.get(m)
				l := low.get(m)
				v := src.get(m)
				n := bars.get(m)
				hi, lo := top.with(m, h, n), bottom.with(m, l, n)
				if hi == lo || h != h || l != l {
					return nan
				}
				return 100 * (v - lo) / (hi - lo)
			}), nil
		}},
		"ta.cci": {params: []string{"source", "length"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"source", "length"}, "source", "length"); err != nil {
				return cx{}, err
			}
			last := c.lastBars(a[0], a[1])
			return numX(func(m *Machine) float64 {
				w := last(m)
				if w == nil {
					return nan
				}
				v, mu := w[len(w)-1], mean(w)
				if mu != mu {
					return nan
				}
				dev := 0.0
				for _, u := range w {
					dev += math.Abs(u - mu)
				}
				dev /= float64(len(w))
				if dev == 0 {
					return 0
				}
				return (v - mu) / (0.015 * dev)
			}), nil
		}},
		"ta.vwap": {params: []string{"source", "anchor", "stdev_mult"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"source"}, "source"); err != nil {
				return cx{}, err
			}
			return c.vwap(a[0], a[1], a[2]), nil
		}},

		"color.new": pure([]string{"color", "transp"}, func(a []num) func(m *Machine) float64 {
			col, tr := a[0], a[1].or(0)
			return func(m *Machine) float64 {
				r, g, b, _, ok := Unpack(col.get(m))
				t := tr.get(m)
				if !ok || math.IsNaN(t) {
					return nan
				}
				return Pack(r, g, b, alphaOf(t))
			}
		}),
		"color.rgb": pure([]string{"red", "green", "blue", "transp"}, func(a []num) func(m *Machine) float64 {
			tr := a[3].or(0)
			return func(m *Machine) float64 {
				r, g, b, t := a[0].get(m), a[1].get(m), a[2].get(m), tr.get(m)
				if math.IsNaN(r + g + b + t) {
					return nan
				}
				return Pack(channel(r), channel(g), channel(b), alphaOf(t))
			}
		}),
		"color.r": channelFn(0), "color.g": channelFn(1), "color.b": channelFn(2), "color.t": channelFn(3),
		"color.from_gradient": pure([]string{"value", "bottom_value", "top_value", "bottom_color", "top_color"}, func(a []num) func(m *Machine) float64 {
			return func(m *Machine) float64 {
				v, lo, hi := a[0].get(m), a[1].get(m), a[2].get(m)
				r1, g1, b1, a1, ok1 := Unpack(a[3].get(m))
				r2, g2, b2, a2, ok2 := Unpack(a[4].get(m))
				if math.IsNaN(v) || !ok1 || !ok2 {
					return nan
				}
				t := 0.0
				if hi != lo {
					t = min(max((v-lo)/(hi-lo), 0), 1)
				}
				mix := func(p, q uint8) uint8 { return uint8(math.Round(float64(p) + (float64(q)-float64(p))*t)) }
				return Pack(mix(r1, r2), mix(g1, g2), mix(b1, b2), mix(a1, a2))
			}
		}),

		"timeframe.change": {params: []string{"timeframe"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if !given(a[0]) || a[0].k != kStr {
				return cx{}, errAt(x.t, "timeframe.change 的周期要是文字，如 \"D\"")
			}
			tfFn := a[0].s
			return numX(func(m *Machine) float64 {
				tf := shortTF(tfFn(m))
				if m.i == 0 || tf == "" || tf == m.env.Period {
					return 1
				}
				return boolF(m.periodOf(tf, m.bars[m.i].T) != m.periodOf(tf, m.bars[m.i-1].T))
			}), nil
		}},
		"timeframe.in_seconds": {params: []string{"timeframe"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if !given(a[0]) {
				return numX(func(m *Machine) float64 { return float64(m.env.IntervalMs / 1000) }), nil
			}
			if a[0].k != kStr {
				return cx{}, errAt(a[0].tok, "timeframe.in_seconds 的周期要是文字，如 \"D\"")
			}
			tf := a[0].s
			return numX(func(m *Machine) float64 { return float64(tfMillis(tf(m), m.env) / 1000) }), nil
		}},
		"timeframe.from_seconds": {params: []string{"seconds"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"seconds"}, "seconds"); err != nil {
				return cx{}, err
			}
			sec := a[0]
			return cx{k: kStr, simple: sec.simple, s: func(m *Machine) string {
				v := sec.f(m)
				if math.IsNaN(v) || v <= 0 {
					return ""
				}
				return tfFromSeconds(int64(math.Round(v)))
			}}, nil
		}},
	}
	for name, part := range timeParts {
		builtinFuncs[name] = &bfn{params: []string{"time", "timezone"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"time"}, "time"); err != nil {
				return cx{}, err
			}
			at, zone := c.operand(a[0]), zoneArg(a[1])
			return numX(func(m *Machine) float64 {
				t := at.get(m)
				if math.IsNaN(t) {
					return nan
				}
				return part(time.UnixMilli(int64(t)).In(zone(m)))
			}), nil
		}}
	}
	for name, kind := range map[string]string{"input.int": "int", "input.float": "float", "input.bool": "bool",
		"input.source": "source", "input.string": "string", "input.color": "color", "input": "", "input.price": "price",
		"input.timeframe": "timeframe", "input.session": "session", "input.symbol": "symbol", "input.text_area": "text_area", "input.time": "time",
		"input.enum": "enum"} {
		builtinFuncs[name] = inputFn(kind)
	}
	builtinFuncs["indicator"] = &bfn{params: indicatorParams, global: true, compile: compileIndicator}
	builtinFuncs["library"] = &bfn{params: []string{"title", "overlay", "dynamic_requests"}, global: true, compile: compileLibrary}
	builtinFuncs["plot"] = &bfn{params: []string{"series", "title", "color", "linewidth", "style", "trackprice", "histbase", "offset", "join", "editable", "show_last", "display", "format", "precision", "force_overlay", "linestyle"}, global: true, compile: compilePlot}
	builtinFuncs["plotcandle"] = &bfn{params: []string{"open", "high", "low", "close", "title", "color", "wickcolor", "editable", "show_last", "bordercolor", "display", "format", "precision", "force_overlay"}, global: true, compile: compileCandle}
	builtinFuncs["plotbar"] = &bfn{params: []string{"open", "high", "low", "close", "title", "color", "editable", "show_last", "display", "format", "precision", "force_overlay"}, global: true, compile: compileBar}
	builtinFuncs["hline"] = &bfn{params: []string{"price", "title", "color", "linestyle", "linewidth", "editable", "display"}, global: true, compile: compileHline}
	builtinFuncs["barcolor"] = &bfn{params: []string{"color", "offset", "editable", "show_last", "title", "display"}, global: true, compile: compileBarcolor}
	builtinFuncs["bgcolor"] = &bfn{params: []string{"color", "offset", "editable", "show_last", "title", "display", "overlay", "force_overlay"}, global: true, compile: compileBg}
	builtinFuncs["plotshape"] = &bfn{params: []string{"series", "title", "style", "location", "color", "offset", "text", "textcolor", "editable", "size", "show_last", "display", "format", "precision", "force_overlay"}, global: true, compile: shapeFn(false)}
	builtinFuncs["plotchar"] = &bfn{params: []string{"series", "title", "char", "location", "color", "offset", "text", "textcolor", "editable", "size", "show_last", "display", "format", "precision", "force_overlay"}, global: true, compile: shapeFn(true)}
	builtinFuncs["plotarrow"] = &bfn{params: []string{"series", "title", "colorup", "colordown", "offset", "minheight", "maxheight", "editable", "show_last", "display", "format", "precision", "force_overlay"}, global: true, compile: compileArrow}
	builtinFuncs["alertcondition"] = &bfn{params: []string{"condition", "title", "message"}, global: true, compile: compileAlertCond}
	builtinFuncs["alert"] = &bfn{params: []string{"message", "freq"}, compile: compileAlertCall}
	initStrategyBuiltins()
}

// roundHalfAway is the whole number nearest to v, of two as near the one
// further from 0.
func roundHalfAway(v float64) float64 {
	size := math.Abs(v)
	whole := math.Floor(size)
	if size-whole >= 0.5 { // not of size + 0.5, which is rounded itself
		whole++
	}
	return math.Copysign(whole, v) + 0 // no -0
}

// roundTo is v with its fraction rounded to parts of 1/scale. As the
// language's comparisons do, it takes what is within 1e-10 of a tie for one.
func roundTo(v, scale float64) float64 {
	size := math.Abs(v)
	frac := size - math.Floor(size)
	parts := frac * scale
	n := math.Floor(parts)
	if parts-n >= 0.5-1e-10 {
		n++
	}
	return math.Copysign(size-frac+n/scale, v) + 0
}

func channel(v float64) uint8 { return uint8(min(max(math.Round(v), 0), 255)) }

// alphaOf is the alpha of transparency t, 0 opaque to 100 clear.
func alphaOf(t float64) uint8 { return uint8(math.Round(255 * (1 - min(max(t, 0), 100)/100))) }

func channelFn(k int) *bfn {
	return pure([]string{"color"}, func(a []num) func(m *Machine) float64 {
		return func(m *Machine) float64 {
			r, g, b, al, ok := Unpack(a[0].get(m))
			if !ok {
				return nan
			}
			switch k {
			case 0:
				return float64(r)
			case 1:
				return float64(g)
			case 2:
				return float64(b)
			}
			return math.Round((1 - float64(al)/255) * 100)
		}
	})
}

func (c *compiler) deviation(a []cx, x *callX, root bool) (cx, error) {
	if err := need(x, a, []string{"source", "length"}, "source", "length"); err != nil {
		return cx{}, err
	}
	last, biased := c.window(a[0], a[1]), c.when(or(a[2], 1))
	return numX(func(m *Machine) float64 {
		w := last(m)
		if w == nil {
			return nan
		}
		mu := mean(w)
		if mu != mu {
			return nan
		}
		s := 0.0
		for _, v := range w {
			s += (v - mu) * (v - mu)
		}
		d := float64(len(w))
		if !biased(m) {
			d--
		}
		v := s / d
		if root {
			return math.Sqrt(v)
		}
		return v
	}), nil
}

func (c *compiler) change(a []cx, x *callX, f func(v, old float64) float64) (cx, error) {
	if !given(a[0]) || a[0].k != kFloat {
		return cx{}, errAt(x.t, "%s 少了参数 source", x.fn)
	}
	rec, b := c.record(a[0])
	bars := c.span(or(a[1], 1))
	return numX(func(m *Machine) float64 {
		v := rec(m)
		return f(v, b.past(m, bars.get(m)))
	}), nil
}

func (c *compiler) cum(src cx) cx {
	x, o := c.operand(src), c.previousSlot()
	return numX(func(m *Machine) float64 {
		v, prev := x.get(m), 0.0
		if m.i > 0 {
			prev = nzOr(m.history(o, 1), 0)
		}
		if v == v {
			prev += v
		}
		m.regs[o] = prev
		return prev
	})
}

func (c *compiler) allTime(src cx, f func(a, b float64) float64) cx {
	x, o := c.operand(src), c.previousSlot()
	return numX(func(m *Machine) float64 {
		v := x.get(m)
		if m.i > 0 && !math.IsNaN(m.history(o, 1)) {
			if math.IsNaN(v) {
				v = m.history(o, 1)
			} else {
				v = f(v, m.history(o, 1))
			}
		}
		m.regs[o] = v
		return v
	})
}

// cross is whether source1 has gone above source2 (up 1), below it (-1), or to
// the other side of where it last was (0), since the last bar with both. That
// asks for the numbers as they are, not for ones that are apart.
func (c *compiler) cross(a []cx, x *callX, up float64) (cx, error) {
	if err := need(x, a, []string{"source1", "source2"}, "source1", "source2"); err != nil {
		return cx{}, err
	}
	l, r, side := c.operand(a[0]), c.operand(a[1]), c.slot(1, true)
	return flagX(func(m *Machine) bool {
		p := l.get(m)
		q := r.get(m)
		if p != p || q != q {
			return false
		}
		was, now := nan, 0.0
		if m.i > 0 {
			was = m.history(side, 1)
		}
		if p > q {
			now = 1
		} else if p < q {
			now = -1
		}
		m.regs[side] = now
		if up != 0 {
			return now == up && was*up <= 0
		}
		if now == 0 {
			m.regs[side] = was
		}
		return now*was < 0
	}), nil
}

// trend is whether the source has gone up (sign 1) or down with each of the
// last length bars.
func (c *compiler) trend(a []cx, x *callX, sign float64) (cx, error) {
	if err := need(x, a, []string{"source", "length"}, "source", "length"); err != nil {
		return cx{}, err
	}
	src, bars, last, steps := c.operand(a[0]), c.span(a[1]), c.slot(1, true), c.slot(1, true)
	return flagX(func(m *Machine) bool {
		v, n := src.get(m), 0.0
		if m.i > 0 && (v-m.history(last, 1))*sign > apart {
			n = m.history(steps, 1) + 1
		}
		m.regs[last], m.regs[steps] = v, n
		return v == v && n >= float64(bars.get(m))
	}), nil
}

// pivot is the value rightbars back when it is the highest (sign 1) or the
// lowest of the last leftbars + rightbars + 1, the newest of those alike: one
// of the same value may come before it and none after. Else na.
func (c *compiler) pivot(a []cx, x *callX, def string, sign float64) (cx, error) {
	src, left, right := a[0], a[1], a[2]
	if !given(right) {
		src, left, right = c.barX(def), a[0], a[1]
	}
	if err := complete(x.fn, x.t, []string{"source", "leftbars", "rightbars"}, []cx{src, left, right}, []string{"source", "leftbars", "rightbars"}); err != nil {
		return cx{}, err
	}
	of, p := c.operand(src), c.place()
	before, after := c.span(left), c.span(right)
	return numX(func(m *Machine) float64 {
		v := of.get(m)
		count := p.add(m, v)
		l := before.get(m)
		r := after.get(m)
		if v != v || m.i < l+r {
			return nan
		}
		values, bars := m.buf[p.b][:count], m.buf[p.bars]
		at := count - 1
		for ; at >= 0 && bars[at] > float64(m.i-r); at-- {
		}
		from := max(0, count-l-r-1)
		if at < from || bars[at] != float64(m.i-r) {
			return nan
		}
		top := values[at]
		hair := math.Abs(top) * 1e-12 // an RSI that stays what it was does so but for rounding
		for _, v := range values[at+1:] {
			if (top-v)*sign <= hair {
				return nan
			}
		}
		for _, v := range values[from:at] {
			if (top-v)*sign < -hair {
				return nan
			}
		}
		return top
	}), nil
}

// vwap is the volume weighted average of src from the start of each
// trading day, or the bars anchor holds on, on; with a multiplier, that
// and the bands that many standard deviations above and below it.
func (c *compiler) vwap(src, anchor, mult cx) cx {
	pv, vv, p2 := c.slot(1, true), c.slot(1, true), c.slot(1, true)
	calc := func(m *Machine) (float64, float64) {
		p, v := src.f(m), m.bars[m.i].V
		start := m.i == 0
		if given(anchor) {
			start = start || truth(anchor.f(m))
		} else if !start {
			start = m.dayOf(m.bars[m.i].T) != m.dayOf(m.bars[m.i-1].T)
		}
		a, b, s := p*v, v, p*p*v
		if p != p { // left out, but where a day begins with it
			a, b, s = 0, 0, 0
		}
		if !start {
			a, b, s = a+m.history(pv, 1), b+m.history(vv, 1), s+m.history(p2, 1)
		}
		m.regs[pv], m.regs[vv], m.regs[p2] = a, b, s
		if b == 0 || p != p {
			return nan, nan
		}
		w := a / b
		return w, math.Sqrt(math.Max(s/b-w*w, 0))
	}
	if !given(mult) {
		return numX(func(m *Machine) float64 { w, _ := calc(m); return w })
	}
	return cx{k: kTuple, n: 3, tu: func(m *Machine) []float64 {
		w, sd := calc(m)
		k := mult.f(m)
		return []float64{w, w + sd*k, w - sd*k}
	}}
}

func (m *Machine) tick() float64 {
	if m.env.Tick > 0 {
		return m.env.Tick
	}
	return 0.01
}

func (m *Machine) dayOf(t int64) int64 {
	root := m.root()
	if m.foreign {
		return m.env.DayOf(t)
	}
	root.usedDay = true
	if m.env.DayOf != nil {
		day := m.env.DayOf(t)
		root.tradingDays.note(t, day)
		return day
	}
	return time.UnixMilli(t).In(m.env.Loc).Truncate(24 * time.Hour).UnixMilli()
}
