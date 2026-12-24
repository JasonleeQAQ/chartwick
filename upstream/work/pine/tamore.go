package pine

import (
	"math"
	"slices"

	"candle/market"
)

// More of the ta functions: those worked out over a window as arrays'
// percentiles are, the volume measures, and pivot points.

// windowed is a function of a source's last length values and one more
// number, its parameters named in params.
func windowed(params []string, f func(w []float64, k float64) float64) *bfn {
	return &bfn{params: params, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		if err := need(x, a, params, params...); err != nil {
			return cx{}, err
		}
		last, second := c.lastBars(a[0], a[1]), konstX(nan)
		if len(a) > 2 {
			second = a[2]
		}
		more := c.operand(second)
		return numX(func(m *Machine) float64 {
			w := last(m)
			k := more.get(m)
			if w == nil || anyNaN(w) {
				return nan
			}
			return f(w, k)
		}), nil
	}}
}

// centerOfGravity is Ehlers's: how far back the window's weight lies, the
// newest value at 1, negative.
func centerOfGravity(w []float64) float64 {
	num, sum := 0.0, 0.0
	for i, v := range w {
		num += v * float64(len(w)-i)
		sum += v
	}
	if sum == 0 {
		return nan
	}
	return -num / sum
}

// rci is Spearman's rank correlation between the last values and their
// order in time, times 100: 1 - 6 Σd² / (n (n² - 1)), d how far a value's
// rank is from its place. Equal values share the mean of their ranks, and then
// it is the covariance of rank and place over the root of both variances.
//
// Σd² = Σrank² + Σplace² - 2 Σrank·place needs no ranks. Without equal values
// both squares sum to n (n+1) (2n+1) / 6, each group of t equal ones taking
// (t³ - t) / 12 from the first; and rank·place sums to n (n+1)² / 4 and half
// of what the pairs give, a pair being as far apart as it is, for it when the
// later value is the greater and against it when it is the less.
//
// A window that moves by a bar loses the pairs of its oldest value and gains
// those of the new one: they are kept from bar to bar, as whole numbers, and
// so exactly.
func (c *compiler) rci(a []cx, x *callX) (cx, error) {
	params := []string{"source", "length"}
	if err := need(x, a, params, params...); err != nil {
		return cx{}, err
	}
	src, bars, t := c.operand(a[0]), c.span(a[1]), c.track()
	// What the pairs gave on the bar before, a third of t³ - t of the groups,
	// and of how many values they are.
	pairsOf, tiesOf, countOf := c.previousSlot(), c.previousSlot(), c.previousSlot()
	return numX(func(m *Machine) float64 {
		v := src.get(m)
		t.put(m, v)
		n := bars.get(m)
		w := t.win(m, n)
		m.regs[countOf] = nan
		if w == nil || n < 2 || v != v {
			return nan
		}
		pairs, ties := 0, 0
		if t.at(m) >= n && m.history(countOf, 1) == float64(n) {
			pairs, ties = int(m.history(pairsOf, 1)), int(m.history(tiesOf, 1))
			gone := t.past(m, n)
			apart, same := rankPairs(w[:n-1], gone, 1, 1)
			pairs, ties = pairs+apart, ties-same*(same+1)
			apart, same = rankPairs(w[:n-1], v, n-1, -1)
			pairs, ties = pairs+apart, ties+same*(same+1)
		} else if anyNaN(w) {
			return nan
		} else {
			for j, v := range w {
				apart, same := rankPairs(w[:j], v, j, -1)
				pairs, ties = pairs+apart, ties+same*(same+1)
			}
		}
		m.regs[pairsOf], m.regs[tiesOf], m.regs[countOf] = float64(pairs), float64(ties), float64(n)
		full := n * (n*n - 1)
		if ties > 0 { // the formula is for ranks that all differ
			return 600 * float64(pairs) / math.Sqrt(float64(full)*float64(full-3*ties)) // na where all are equal
		}
		d2 := float64(2*full/3-4*pairs) / 4
		return 100 * (1 - 6*d2/float64(full))
	}), nil
}

// rankPairs is what v gives with each of w, the first of which is far bars
// from it and each next one step more: that many for each less than v,
// against it for each greater. And how many are v's equals.
func rankPairs(w []float64, v float64, far, step int) (sum, same int) {
	differ := 0
	for _, u := range w {
		less, greater := 0, 0 // no jumps: there is no guessing these
		if u < v {
			less = 1
		}
		if u > v {
			greater = 1
		}
		sum += (less - greater) * far
		differ += less + greater
		far += step
	}
	return sum, len(w) - differ
}

type barView = market.Bar

// barFn is a variable worked out of each bar and the one before, nil on
// the first.
func barFn(f func(b, prev *barView) float64) func(c *compiler) cx {
	return func(*compiler) cx {
		of := func(m *Machine, i int) float64 {
			b := m.bars[i]
			if i == 0 {
				return f(&b, nil)
			}
			p := m.bars[i-1]
			return f(&b, &p)
		}
		v := numX(func(m *Machine) float64 { return of(m, m.i) })
		v.hist = func(m *Machine, k int) float64 {
			if k > m.i {
				return nan
			}
			return of(m, m.i-k)
		}
		return v
	}
}

// pivotLevels are P, R1, S1, R2, S2 … R5, S5 by the method kind, of the
// open, high, low and close of the period before, and the open of the one
// they are for.
func pivotLevels(kind string, o, h, l, c, now float64) ([]float64, bool) {
	out := make([]float64, 11)
	for i := range out {
		out[i] = nan
	}
	set := func(p float64, levels ...float64) {
		out[0] = p
		copy(out[1:], levels)
	}
	d := h - l
	p := (h + l + c) / 3
	switch kind {
	case "Traditional":
		set(p, 2*p-l, 2*p-h, p+d, p-d, 2*p+h-2*l, 2*p-(2*h-l), 3*p+h-3*l, 3*p-(3*h-l), 4*p+h-4*l, 4*p-(4*h-l))
	case "Fibonacci":
		set(p, p+0.382*d, p-0.382*d, p+0.618*d, p-0.618*d, p+d, p-d)
	case "Woodie":
		p = (h + l + 2*now) / 4
		r3, s3 := h+2*(p-l), l-2*(h-p)
		set(p, 2*p-l, 2*p-h, p+d, p-d, r3, s3, r3+d, s3-d)
	case "Classic":
		set(p, 2*p-l, 2*p-h, p+d, p-d, p+2*d, p-2*d, p+3*d, p-3*d)
	case "DM":
		x := h + l + 2*c
		if c > o {
			x = 2*h + l + c
		} else if c < o {
			x = 2*l + h + c
		}
		set(x/4, x/2-l, x/2-h)
	case "Camarilla":
		r5 := h / l * c
		set(p, c+1.1*d/12, c-1.1*d/12, c+1.1*d/6, c-1.1*d/6, c+1.1*d/4, c-1.1*d/4, c+1.1*d/2, c-1.1*d/2, r5, c-(r5-c))
	default:
		return nil, false
	}
	return out, true
}

// compilePivotLevels is ta.pivot_point_levels(type, anchor, developing):
// the levels of the period that ended where anchor last held, or, with
// developing, of the one going on.
func compilePivotLevels(c *compiler, a []cx, x *callX) (cx, error) {
	if !given(a[0]) || a[0].k != kStr {
		return cx{}, errAt(x.t, "%s 的参数 %s 要是文字", x.fn, "type")
	}
	if err := need(x, a, []string{"type", "anchor"}, "anchor"); err != nil {
		return cx{}, err
	}
	kind, anchor, developing := a[0].text(), a[1], or(a[2], 0)
	c.s.arrays = true
	// The open, high, low and close of the period going on, and of the last
	// one that ended; a period starts where anchor holds.
	var cur, last [4]int
	for i := range cur {
		cur[i], last[i] = c.newLocal(true), c.newLocal(true)
	}
	began := c.newLocal(true)
	pos := int32(x.t.start)
	out := numX(func(m *Machine) float64 {
		b := m.bars[m.i]
		if truth(anchor.f(m)) {
			for i := range cur {
				m.regs[last[i]] = nan
				if m.regs[began] == 1 {
					m.regs[last[i]] = m.regs[cur[i]]
				}
				m.regs[cur[i]] = nan
			}
			m.regs[began] = 1
		}
		if math.IsNaN(m.regs[cur[0]]) {
			m.regs[cur[0]], m.regs[cur[1]], m.regs[cur[2]] = b.O, b.H, b.L
		}
		m.regs[cur[1]], m.regs[cur[2]], m.regs[cur[3]] = max(m.regs[cur[1]], b.H), min(m.regs[cur[2]], b.L), b.C
		k, of := kind(m), last
		m.at = pos
		if truth(developing.f(m)) {
			if k == "Woodie" {
				m.runErr("Woodie 的枢轴点不能用 developing")
			}
			of = cur
		}
		v, ok := pivotLevels(k, m.regs[of[0]], m.regs[of[1]], m.regs[of[2]], m.regs[of[3]], m.regs[cur[0]])
		if !ok {
			m.runErr("不认识枢轴点的算法 %s", k)
		}
		return m.newArray(v, false)
	})
	out.ref = ref{arr: true, elem: "float"}
	return out, nil
}

func init() {
	src := []string{"source", "length"}
	builtinFuncs["ta.cog"] = standing(centerOfGravity)
	builtinFuncs["ta.rci"] = &bfn{params: src, compile: (*compiler).rci}
	builtinFuncs["ta.mode"] = standing(modeOf)
	builtinFuncs["ta.percentile_linear_interpolation"] = windowed([]string{"source", "length", "percentage"}, percentile)
	builtinFuncs["ta.percentile_nearest_rank"] = windowed([]string{"source", "length", "percentage"}, nearestRank)
	builtinFuncs["ta.pivot_point_levels"] = &bfn{params: []string{"type", "anchor", "developing"}, compile: compilePivotLevels}

	builtinVars["ta.iii"] = barFn(func(b, _ *barView) float64 {
		if b.H == b.L || b.V == 0 {
			return nan
		}
		return (2*b.C - b.H - b.L) / ((b.H - b.L) * b.V)
	})
	builtinVars["ta.wvad"] = barFn(func(b, _ *barView) float64 {
		if b.H == b.L {
			return nan
		}
		return (b.C - b.O) / (b.H - b.L) * b.V
	})
	pvt := barFn(func(b, p *barView) float64 {
		if p == nil || p.C == 0 {
			return nan
		}
		return (b.C - p.C) / p.C * b.V
	})
	builtinVars["ta.pvt"] = func(c *compiler) cx { return c.cum(pvt(c)) }
	wad := barFn(func(b, p *barView) float64 {
		switch {
		case p == nil:
			return nan
		case b.C > p.C:
			return b.C - min(b.L, p.C)
		case b.C < p.C:
			return b.C - max(b.H, p.C)
		}
		return 0
	})
	builtinVars["ta.wad"] = func(c *compiler) cx { return c.cum(wad(c)) }

	builtinFuncs["math.random"] = &bfn{params: []string{"min", "max", "seed"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		lo, hi, seed := or(a[0], 0), or(a[1], 1), or(a[2], 0)
		if lo.k != kFloat || hi.k != kFloat || seed.k != kFloat {
			return cx{}, errAt(x.t, "%s 的参数要是数值", x.fn)
		}
		// The numbers are the same at each run: of the seed, the call's place,
		// the bar, and how often the call was made on it.
		n, site := c.newLocal(false), uint64(x.t.start)
		return numX(func(m *Machine) float64 {
			if math.IsNaN(m.regs[n]) {
				m.regs[n] = 0
			}
			m.regs[n]++
			h := math.Float64bits(seed.f(m)) ^ site<<40 ^ uint64(m.i)<<20 ^ uint64(m.regs[n])
			for range 2 {
				h += 0x9e3779b97f4a7c15
				h = (h ^ h>>30) * 0xbf58476d1ce4e5b9
				h = (h ^ h>>27) * 0x94d049bb133111eb
				h ^= h >> 31
			}
			a, b := lo.f(m), hi.f(m)
			return a + (b-a)*float64(h>>11)/(1<<53)
		}), nil
	}}

	// na, nz and fixnan take text too, and na anything.
	of := *builtinFuncs["na"]
	num := of.compile
	of.compile = func(c *compiler, a []cx, x *callX) (cx, error) {
		if !given(a[0]) {
			return naX, nil
		}
		if a[0].k == kStr {
			s := a[0].s
			return numX(func(m *Machine) float64 { return boolF(s(m) == naStr) }), nil
		}
		if a[0].k == kPlot || a[0].k == kHline {
			return konstX(0), nil
		}
		if kind := a[0].obj; !a[0].held() && slices.Contains(drawingKinds, kind) { // na once deleted
			f := a[0].f
			return numX(func(m *Machine) float64 { return boolF(m.kindOf(f(m)) == "") }), nil
		}
		return num(c, a, x)
	}
	builtinFuncs["na"] = &of
	nz := *builtinFuncs["nz"]
	nzNum := nz.compile
	nz.compile = func(c *compiler, a []cx, x *callX) (cx, error) {
		if !given(a[0]) || a[0].k != kStr {
			return nzNum(c, a, x)
		}
		s, r := a[0].s, func(*Machine) string { return "" }
		if given(a[1]) && a[1].k == kStr {
			r = a[1].s
		}
		return cx{k: kStr, s: func(m *Machine) string {
			if t := s(m); t != naStr {
				return t
			}
			return r(m)
		}}, nil
	}
	builtinFuncs["nz"] = &nz
	builtinFuncs["string"] = &bfn{params: []string{"x"}, pure: true, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		if isNaX(a[0]) {
			return naStrX, nil
		}
		if a[0].k != kStr {
			return cx{}, errAt(x.t, "%s 要一段文字", x.fn)
		}
		return a[0], nil
	}}
}
