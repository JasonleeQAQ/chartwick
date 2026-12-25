package pine

import (
	"math"
	"slices"
	"strings"

	"candle/lang"
)

// The request functions that work an expression out on other bars:
// request.security and its kin. The expression is a script of its own, run
// on the bars asked for (see slice.go); each of the chart's bars is given
// the value of the one of those it goes with (see secrun.go).

// request is one such call in the script.
type request struct {
	id        int
	at        int32
	fn        string
	sub       *Script
	sym       func(*Machine) string
	tf        func(*Machine) string
	currency  func(*Machine) string
	count     func(*Machine) float64 // calc_bars_count, na for all
	gaps      func(*Machine) bool
	lookahead func(*Machine) bool
	skipSym   func(*Machine) bool // ignore_invalid_symbol
	skipTF    func(*Machine) bool // ignore_invalid_timeframe
	outs      []output
	caps      []cx // what the expression reads of this script that changes from bar to bar
	fixed     bool // symbol and timeframe are the same on every bar
	inner     bool // security_lower_tf: every one of the shorter bars
}

// output is a value of the expression: the sub script's buffer it is in,
// and what it is.
type output struct {
	slot int
	ref
	kept int // of what refers to an array or an object: its place in Machine.frozen, else -1
}

var requestParams = map[string][]string{
	"request.security":          {"symbol", "timeframe", "expression", "gaps", "lookahead", "ignore_invalid_symbol", "currency", "calc_bars_count"},
	"request.security_lower_tf": {"symbol", "timeframe", "expression", "ignore_invalid_symbol", "currency", "ignore_invalid_timeframe", "calc_bars_count"},
	"request.seed":              {"source", "symbol", "expression", "ignore_invalid_symbol", "calc_bars_count"},
}

func (c *compiler) security(x *callX, sc *scope) (cx, error) {
	params := requestParams[x.fn]
	given := map[string]expr{}
	named := false
	for i, a := range x.args {
		name := a.name
		if name == "" {
			if i >= len(params) {
				return cx{}, tooMany(a.x.at(), x.fn, params)
			}
			if named {
				return cx{}, errAt(a.x.at(), "带名字的参数后面不能再跟不带名字的")
			}
			name = params[i]
		} else {
			named = true
		}
		if !slices.Contains(params, name) {
			return cx{}, noParam(a.t, x.fn, name, params)
		}
		if given[name] != nil {
			return cx{}, errAt(a.x.at(), "%s 的参数 %s 给了两次", x.fn, name)
		}
		given[name] = a.x
	}
	for _, p := range params[:3] {
		if given[p] == nil {
			return cx{}, lacks(x.t, x.fn, p)
		}
	}
	ex := given["expression"]
	q := &request{id: c.s.nsec, at: int32(x.t.start), fn: x.fn, fixed: true, inner: x.fn == "request.security_lower_tf"}
	c.s.nsec++
	text := func(name, def string) (func(*Machine) string, error) {
		e := given[name]
		if e == nil {
			return func(*Machine) string { return def }, nil
		}
		v, err := c.expr(e, sc)
		if err != nil {
			return nil, err
		}
		if isNaX(v) {
			v = strX("")
		}
		if v.k != kStr {
			if name == "timeframe" {
				return nil, errAt(e.at(), "request.security 的周期要是文字，如 \"D\"、\"240\"")
			}
			return nil, errAt(e.at(), "%s 的参数 %s 要是文字", x.fn, name)
		}
		q.fixed = q.fixed && v.simple
		return v.text(), nil
	}
	lookahead := false
	flag := func(name string) (func(*Machine) bool, error) {
		e := given[name]
		if e == nil {
			return func(*Machine) bool { return false }, nil
		}
		v, err := c.expr(e, sc)
		if err != nil {
			return nil, err
		}
		if v.k != kFloat {
			return nil, errAt(e.at(), "%s 的参数 %s 要是数值", x.fn, name)
		}
		if v.konst {
			on := truth(v.kv)
			lookahead = lookahead || name == "lookahead" && on
			return func(*Machine) bool { return on }, nil
		}
		lookahead = lookahead || name == "lookahead"
		return func(m *Machine) bool { return truth(v.f(m)) }, nil
	}
	var err error
	if q.sym, err = text("symbol", ""); err != nil {
		return cx{}, err
	}
	if q.tf, err = text("timeframe", "D"); err != nil {
		return cx{}, err
	}
	if q.currency, err = text("currency", ""); err != nil {
		return cx{}, err
	}
	if x.fn == "request.seed" {
		source, err := text("source", "")
		if err != nil {
			return cx{}, err
		}
		sym := q.sym
		q.sym = func(m *Machine) string { return "SEED_" + strings.ToUpper(source(m)) + ":" + sym(m) }
	}
	for name, f := range map[string]*func(*Machine) bool{"gaps": &q.gaps, "lookahead": &q.lookahead, "ignore_invalid_symbol": &q.skipSym, "ignore_invalid_timeframe": &q.skipTF} {
		if *f, err = flag(name); err != nil {
			return cx{}, err
		}
	}
	q.count = func(*Machine) float64 { return nan }
	if e := given["calc_bars_count"]; e != nil {
		v, err := c.expr(e, sc)
		if err != nil {
			return cx{}, err
		}
		if v.k != kFloat || v.held() {
			return cx{}, errAt(e.at(), "%s 的参数 %s 要是数值", x.fn, "calc_bars_count")
		}
		q.count, q.fixed = v.f, q.fixed && v.simple
	}
	v, confirmed, err := c.requested(q, ex, sc)
	if err != nil {
		return cx{}, err
	}
	// Prior-bar expressions stay fixed within a developing bucket. Nested
	// lookahead can still repaint that history, so retain its invalidation.
	c.s.securityLookahead = c.s.securityLookahead || lookahead && !confirmed || q.sub.securityLookahead
	if lookahead && !confirmed && c.trades() && !known(ex) && !ownTimeframe(given["timeframe"]) {
		c.warn(given["lookahead"].at(), "打开了 lookahead，表达式又没有加 [1]：%s 的周期比图表长时，过去的K线用的是当时还不知道的值，测出来的结果会比真的好", x.fn)
	}
	return c.gives(q, v, x.t)
}

// trades is whether what c compiles is part of a strategy.
func (c *compiler) trades() bool {
	for c.from != nil {
		c = c.from
	}
	return c.s.IsStrategy
}

// known is whether what x gives of a bar is known as the bar opens.
func known(x expr) bool {
	switch x := x.(type) {
	case *nameRef:
		return x.t.text == "open" || x.t.text == "time"
	case *indexX:
		n, ok := x.off.(*numLit)
		return ok && n.t.num >= 1
	case *tupleX:
		return !slices.ContainsFunc(x.xs, func(x expr) bool { return !known(x) })
	}
	return false
}

func ownTimeframe(x expr) bool {
	switch x := x.(type) {
	case *nameRef:
		return x.t.text == "timeframe.period"
	case *strLit:
		return x.t.text == ""
	}
	return false
}

// requested compiles the expression of q as a script of its own.
func (c *compiler) requested(q *request, ex expr, sc *scope) (v cx, confirmed bool, err error) {
	sub := newScript(c.s.src)
	sub.declared, sub.Version = true, c.s.Version
	cc := &compiler{s: sub, mod: c.mod, types: c.types, enums: c.enums, libs: c.libs, files: c.files, strHist: map[int]int{},
		preludeAt: c.preludeAt, from: c, globs: map[*module]*scope{}, inlined: c.inlined, spent: c.spent, inside: c.inside, stop: c.stop, depth: 0, asks: ex.at()}
	if c.requests++; c.requests > 200 || c.nested() > 8 {
		return cx{}, false, errAt(ex.at(), "脚本里的 request.* 太多了")
	}
	xs := []expr{ex}
	tu, tuple := ex.(*tupleX)
	if tuple {
		xs = tu.xs
	}
	in, r, err := c.slice(cc, xs, sc)
	if err != nil {
		return cx{}, false, err
	}
	in = newScope(in)
	confirmed = true
	if tuple { // [close[1], time[1]]
		parts := make([]cx, len(xs))
		for j, e := range xs {
			if parts[j], err = cc.expr(e, in); err != nil {
				return cx{}, false, err
			}
			if parts[j].k != kFloat && parts[j].k != kStr {
				return cx{}, false, errAt(e.at(), "request.security 的表达式要是数或 [a, b] 这样的几个数")
			}
			confirmed = confirmed && parts[j].past
		}
		v = cc.tupleOf(parts, tu.t)
	} else if v, err = cc.expr(ex, in); err != nil {
		return cx{}, false, err
	} else {
		confirmed = v.past
	}
	if len(cc.errs) > 0 {
		for _, e := range cc.errs {
			c.report(e)
		}
		return cx{}, false, errPoison
	}
	q.caps = r.caps
	q.fixed = q.fixed && len(q.caps) == 0
	put := func(ref ref) (func(m *Machine, v float64), error) {
		o := output{slot: cc.slot(seriesBuffer, false), ref: ref, kept: -1}
		slot := o.slot
		set := func(m *Machine, v float64) { m.buf[slot][m.i] = v }
		if refers(ref) {
			if slices.Contains(drawingKinds, ref.obj) || slices.Contains(drawingKinds, ref.elem) {
				return nil, errAt(ex.at(), "request.security 不能给出画的图形")
			}
			at := sub.nfrozen
			o.kept = at
			sub.nfrozen++
			set = func(m *Machine, v float64) {
				was := m.frozen[at]
				i := min(m.i, len(was))
				x := m.freeze(v, ref, 0)
				m.hasIced(x, was[i:])
				m.frozen[at] = append(was[:i], x)
			}
		}
		q.outs = append(q.outs, o)
		return set, nil
	}
	var store func(m *Machine)
	switch v.k {
	case kFloat, kStr:
		one := boxed(v)
		set, err := put(one.ref)
		if err != nil {
			return cx{}, false, err
		}
		store = func(m *Machine) { set(m, one.f(m)) }
	case kTuple:
		sets := make([]func(*Machine, float64), v.n)
		for j := range sets {
			var r ref
			if j < len(v.refs) {
				r = v.refs[j]
			}
			if sets[j], err = put(r); err != nil {
				return cx{}, false, err
			}
		}
		store = func(m *Machine) {
			for j, t := range v.tu(m) {
				sets[j](m, t)
			}
		}
	default:
		return cx{}, false, errAt(ex.at(), "request.security 的表达式要是数或 [a, b] 这样的几个数")
	}
	last := does(store)
	if ex.at().start < preludeBase {
		last.pos = int32(ex.at().start)
	}
	sub.run = append(append(cc.pre, cc.preRun...), last)
	cc.finish()
	c.subs = append(append(c.subs, sub), cc.subs...)
	c.requests, c.inlined, c.spent = cc.requests, cc.inlined, cc.spent
	for _, w := range sub.Warnings {
		if !slices.ContainsFunc(c.s.Warnings, func(o *Error) bool { return o.Start == w.Start && o.Msg == w.Msg }) {
			c.warned(w)
		}
	}
	if c.s.ReadsRange == nil {
		c.s.ReadsRange = sub.ReadsRange
	}
	c.s.wallClock = c.s.wallClock || sub.wallClock
	c.s.globalTail = c.s.globalTail || sub.globalTail
	c.s.lastHistory = c.s.lastHistory || sub.lastHistory
	q.sub = sub
	return v, confirmed, nil
}

// nested is how many requests the code is in the expressions of.
func (c *compiler) nested() int {
	n := 0
	for ; c.from != nil; c = c.from {
		n++
	}
	return n
}

// gives is what the call q, of an expression of v's kind, gives on a bar.
func (c *compiler) gives(q *request, v cx, t token) (cx, error) {
	for _, o := range q.outs {
		if q.inner || o.kept >= 0 {
			c.s.arrays, c.s.objects, c.s.points, c.s.udts = true, true, true, true
		}
		if q.inner && refers(o.ref) && o.held() {
			return cx{}, errAt(t, "request.security_lower_tf 的表达式不能是数组")
		}
	}
	one := func(m *Machine, r *secRun, k int, o output) float64 { return r.value(m, k, o) }
	if q.inner {
		refs := make([]ref, len(q.outs))
		for i, o := range q.outs {
			elem := o.obj
			if elem == "" {
				elem = o.num
			}
			refs[i] = ref{arr: true, elem: elem}
		}
		all := func(m *Machine, r *secRun, o output) float64 {
			from, to := r.within(m)
			out := make([]float64, 0, max(to-from, 0))
			for k := from; k < to; k++ {
				out = append(out, r.value(m, k, o))
			}
			return m.newArray(out, refers(o.ref))
		}
		if v.k != kTuple {
			out := numX(func(m *Machine) float64 {
				if r := m.runOf(q); r != nil {
					return all(m, r, q.outs[0])
				}
				return nan
			})
			out.ref = refs[0]
			return out, nil
		}
		return cx{k: kTuple, n: v.n, refs: refs, tu: func(m *Machine) []float64 {
			out := make([]float64, len(q.outs))
			r := m.runOf(q)
			for j, o := range q.outs {
				if out[j] = nan; r != nil {
					out[j] = all(m, r, o)
				}
			}
			return out
		}}, nil
	}
	if v.k == kTuple {
		return cx{k: kTuple, n: v.n, refs: v.refs, tu: func(m *Machine) []float64 {
			out := make([]float64, len(q.outs))
			r, k := m.bar(q)
			for j, o := range q.outs {
				out[j] = one(m, r, k, o)
			}
			return out
		}}, nil
	}
	o := q.outs[0]
	if v.k == kStr {
		return cx{k: kStr, s: func(m *Machine) string {
			r, k := m.bar(q)
			if k < 0 {
				return naStr
			}
			return r.sub.unbox(r.sub.buf[o.slot][k])
		}}, nil
	}
	out := numX(func(m *Machine) float64 {
		r, k := m.bar(q)
		return one(m, r, k, o)
	})
	out.ref = v.ref
	if v.num == "bool" && c.mod.version >= 6 {
		f := out.f
		out.f = func(m *Machine) float64 { return nzOr(f(m), 0) }
	}
	return out, nil
}

// bar is the run of q for the bar m is on, and which of its bars goes with
// that one, below 0 for none.
func (m *Machine) bar(q *request) (*secRun, int) {
	r := m.runOf(q)
	if r == nil {
		return nil, -1
	}
	lookahead := q.lookahead(m)
	k := r.bar(m, m.i, lookahead)
	if k >= 0 && m.i > 0 && q.gaps(m) && r.bar(m, m.i-1, lookahead) == k {
		k = -1
	}
	return r, k
}

func (r *secRun) value(m *Machine, k int, o output) float64 {
	switch {
	case k < 0:
		return nan
	case o.kept >= 0:
		return m.thaw(r.sub.frozen[o.kept][k], o.ref)
	case o.num == "string":
		return m.box(r.sub.unbox(r.sub.buf[o.slot][k]))
	}
	return r.sub.buf[o.slot][k]
}

// noData is what a request of what is not to be had says.
func (m *Machine) noData(q *request, sym, tf string, err error) {
	m.at = q.at
	if err == nil {
		m.runErr("%s：没有 %s 的数据来源", q.fn, strings.TrimSpace(sym+" "+tf))
	}
	why := Words(err)
	if err == ErrNoSymbol {
		why = lang.W("没有这个品种，或没有这个周期")
	}
	m.runErr("%s：拿不到 %s 的数据：%s", q.fn, strings.TrimSpace(sym+" "+tf), why)
}

func finite(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }
