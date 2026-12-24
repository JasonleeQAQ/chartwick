package pine

import "math"

// The loops: for i = a to b, for x in a, while, and once, which is none but
// keeps whether it ran.

// looped is a loop's body compiled: what a pass runs, and, when the loop
// stands for a value, that value, the last pass's.
type looped struct {
	ss []instr
	// begin readies the value: na until a pass ends, which keep notes it from.
	begin, keep func(m *Machine)
	v           cx
}

// pass runs the body once; stop is whether that left the loop.
func (l *looped) pass(m *Machine) (stop bool) {
	runBlock(m, l.ss)
	return l.passed(m)
}

// passed is what pass does once the body has run.
func (l *looped) passed(m *Machine) (stop bool) {
	if m.jump == 0 && l.keep != nil {
		l.keep(m)
	}
	stop = m.jump == jumpBreak
	m.jump = 0
	return stop
}

func (c *compiler) loopBody(body []stmt, sc *scope, value bool) (looped, error) {
	c.local++
	c.loops++
	c.forks++
	defer func() { c.local--; c.loops--; c.forks-- }()
	nothing := func(*Machine) {}
	if !value {
		return looped{ss: c.block(body, sc), begin: nothing}, nil
	}
	ss, v, err := c.blockValue(body, sc)
	if err != nil {
		return looped{}, err
	}
	switch v.k {
	case kStr:
		slot, text := c.newStr(), v.s
		return looped{
			ss:    ss,
			begin: func(m *Machine) { m.str[slot] = naStr },
			keep:  func(m *Machine) { m.str[slot] = text(m) },
			v:     cx{k: kStr, s: func(m *Machine) string { return m.str[slot] }}}, nil
	case kTuple:
		slots, tu := make([]int, v.n), v.tu
		for i := range slots {
			slots[i] = c.newLocal(false)
		}
		return looped{
			ss: ss,
			begin: func(m *Machine) {
				for _, s := range slots {
					m.regs[s] = nan
				}
			},
			keep: func(m *Machine) {
				for i, x := range tu(m) {
					m.regs[slots[i]] = x
				}
			},
			v: cx{k: kTuple, n: v.n, refs: v.refs, tu: func(m *Machine) []float64 {
				out := make([]float64, len(slots))
				for i, s := range slots {
					out[i] = m.regs[s]
				}
				return out
			}}}, nil
	case kFloat:
		slot, value := c.newLocal(false), v.f
		out := inReg(slot)
		out.ref = v.ref
		return looped{
			ss:    ss,
			begin: func(m *Machine) { m.regs[slot] = nan },
			keep:  func(m *Machine) { m.regs[slot] = value(m) },
			v:     out}, nil
	}
	return looped{ss: ss, begin: nothing, v: naX}, nil
}

// loopValue compiles a loop standing for a value.
func (c *compiler) loopValue(x *loopX, sc *scope) (cx, error) {
	run, v, err := c.loop(x.s, sc, true)
	if err != nil {
		return cx{}, err
	}
	switch v.k {
	case kStr:
		get := v.s
		v.s = func(m *Machine) string { run(m); return get(m) }
	case kTuple:
		get := v.tu
		v.tu = func(m *Machine) []float64 { run(m); return get(m) }
	default:
		get := v.f
		v = v.with(func(m *Machine) float64 { run(m); return get(m) })
		v.konst, v.simple = false, false
	}
	return v, nil
}

func (c *compiler) loop(st stmt, sc *scope, value bool) (func(*Machine), cx, error) {
	switch st := st.(type) {
	case *forS:
		return c.forStmt(st, sc, value)
	case *forInS:
		return c.forIn(st, sc, value)
	case *whileS:
		cond, err := c.expr(st.cond, sc)
		if err != nil {
			return nil, cx{}, err
		}
		if cond.k != kFloat {
			return nil, cx{}, errAt(st.t, "while 的条件要是真假值")
		}
		body, err := c.loopBody(st.body, newScope(sc), value)
		if err != nil {
			return nil, cx{}, err
		}
		test := c.when(cond)
		return func(m *Machine) {
			body.begin(m)
			for n := 0; test(m); n++ {
				m.loop(n)
				if body.pass(m) {
					return
				}
			}
		}, body.v, nil
	}
	return nil, cx{}, nil
}

func (c *compiler) forStmt(st *forS, sc *scope, value bool) (func(*Machine), cx, error) {
	from, err := c.expr(st.from, sc)
	if err != nil {
		return nil, cx{}, err
	}
	to, err := c.expr(st.to, sc)
	if err != nil {
		return nil, cx{}, err
	}
	by := cx{}
	if st.by != nil {
		if by, err = c.expr(st.by, sc); err != nil {
			return nil, cx{}, err
		}
	}
	if from.k != kFloat || to.k != kFloat || st.by != nil && by.k != kFloat {
		return nil, cx{}, errAt(st.t, "for 的起止要是数")
	}
	inner := newScope(sc)
	slot := c.newLocal(false)
	inner.vars[st.v] = &variable{k: kFloat, slot: slot, tok: st.t, ref: join(from, or(by, 1)), local: true, counter: true}
	counts := ref{num: "float"}
	if typeOf(from) == "int" && (st.by == nil || typeOf(by) == "int") {
		counts.num = "int"
	}
	c.named(st.t, st.v, &variable{k: kFloat, ref: counts})
	body, err := c.loopBody(st.body, inner, value)
	if err != nil {
		return nil, cx{}, err
	}
	// Version 6 works the end out again before each pass.
	again := c.mod.version >= 6 && !to.konst
	first, last, stride := c.operand(from), c.operand(to), c.operand(konstX(1))
	if st.by != nil {
		stride = c.operand(by)
	}
	return func(m *Machine) {
		body.begin(m)
		a := first.get(m)
		b := last.get(m)
		if math.IsNaN(a) || math.IsNaN(b) {
			return
		}
		step := math.Abs(stride.get(m))
		if step == 0 || math.IsNaN(step) {
			return
		}
		if b < a {
			step = -step
		}
		n := 0
		for v := a; step > 0 && v <= b || step < 0 && v >= b; v += step {
			m.loop(n)
			n++
			m.regs[slot] = v
			runBlock(m, body.ss) // body.pass, spelt out: most loops need no more
			if (m.jump != 0 || body.keep != nil) && body.passed(m) {
				return
			}
			if again {
				b = last.get(m)
			}
		}
	}, body.v, nil
}

// forIn compiles for x in a and for [i, x] in a: over an array's elements,
// a matrix's rows or a map's pairs.
func (c *compiler) forIn(st *forInS, sc *scope, value bool) (func(*Machine), cx, error) {
	arr, err := c.expr(st.arr, sc)
	if err != nil {
		return nil, cx{}, err
	}
	if !arr.held() || arr.dict && st.idx == "" {
		if arr.dict {
			return nil, cx{}, errAt(st.arr.at(), "遍历 map 要写成 for [key, value] in …")
		}
		return nil, cx{}, errAt(st.arr.at(), "for … in 后面要是数组")
	}
	inner := newScope(sc)
	// bind declares a variable of the loop's, and gives what sets it.
	bind := func(name string, r ref) func(m *Machine, v float64) {
		if r.num == "string" {
			slot := c.newStr()
			inner.vars[name] = &variable{k: kStr, slot: slot, tok: st.t, local: true, counter: true}
			c.named(st.t, name, inner.vars[name])
			return func(m *Machine, v float64) { m.str[slot] = m.unbox(v) }
		}
		slot := c.newLocal(false)
		inner.vars[name] = &variable{k: kFloat, slot: slot, ref: r, tok: st.t, local: true, counter: true}
		c.named(st.t, name, inner.vars[name])
		return func(m *Machine, v float64) { m.regs[slot] = v }
	}
	setIdx := func(*Machine, float64) {}
	if st.idx != "" {
		r := ref{num: "int"}
		if arr.dict {
			r = arr.keyRef()
		}
		setIdx = bind(st.idx, r)
	}
	r := arr.elemRef()
	if arr.mat {
		r = ref{arr: true, elem: arr.elem}
		c.s.arrays = true
	}
	setVal := bind(st.v, r)
	body, err := c.loopBody(st.body, inner, value)
	if err != nil {
		return nil, cx{}, err
	}
	of := arr.f
	switch {
	case arr.dict:
		return func(m *Machine) {
			body.begin(m)
			keys, vals := m.dict(of(m)).pairs()
			for n, k := range keys {
				m.loop(n)
				setIdx(m, k)
				setVal(m, vals[n])
				if body.pass(m) {
					return
				}
			}
		}, body.v, nil
	case arr.mat:
		return func(m *Machine) {
			body.begin(m)
			id := of(m)
			for n := 0; n < m.matrix(id).rows; n++ {
				m.loop(n)
				setIdx(m, float64(n))
				x := m.matrix(id)
				setVal(m, m.newArray(x.row(n), x.refs))
				if body.pass(m) {
					return
				}
			}
		}, body.v, nil
	}
	return func(m *Machine) {
		body.begin(m)
		id := of(m)
		for n := 0; ; n++ {
			a := m.array(id)
			if n >= len(a) {
				return
			}
			m.loop(n)
			setIdx(m, float64(n))
			setVal(m, a[n])
			if body.pass(m) {
				return
			}
		}
	}, body.v, nil
}

// onceStmt compiles once: its block runs the first time its condition
// holds, on a bar that closes, and never again.
func (c *compiler) onceStmt(st *onceS, sc *scope) (func(*Machine), error) {
	cond := konstX(1)
	if st.cond != nil {
		var err error
		if cond, err = c.expr(st.cond, sc); err != nil {
			return nil, err
		}
		if cond.k != kFloat {
			return nil, errAt(st.t, "once 的条件要是真假值")
		}
	}
	done := c.newLocal(true)
	c.local++
	c.forks++
	body := c.block(st.body, newScope(sc))
	c.local--
	c.forks--
	test := c.when(cond)
	return func(m *Machine) {
		if m.regs[done] != 1 && test(m) {
			m.regs[done] = 1
			runBlock(m, body)
		}
	}, nil
}
