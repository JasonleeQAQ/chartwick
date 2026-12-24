package pine

import (
	"math"
	"slices"
)

// The operators, compiled for where their operands are.
//
// Most of what a script does on a bar is a few operations on variables,
// constants and prices. Were each operand a function to call, the calls would
// cost far more than the sums. So whatever has its value ready as a bar runs
// is in a register, one of Machine.regs: a variable, a constant (written once,
// see layout.go) and a price of the bar (written as the bar begins). Each
// operator then has four forms: both operands in registers, only the left
// one, only the right one, or neither.
//
// The left operand is worked out before the right one, and read before it as
// well: a function called on the right may change the variable on the left.
//
// A closure here holds the few words it needs and never a cx, which is large:
// what a script's closures take together decides whether they stay in the
// processor's cache.

// num is a number to read: a register, or what a function gives.
type num struct {
	reg int // -1 when f gives it
	f   func(m *Machine) float64
}

func (n num) get(m *Machine) float64 {
	if n.reg >= 0 {
		return m.regs[n.reg]
	}
	return n.f(m)
}

// given is whether n is there at all, and or n or, when it is not, v.
func (n num) given() bool { return n.reg >= 0 || n.f != nil }

func (n num) or(v float64) num {
	if n.given() {
		return n
	}
	return fixedNum(v)
}

// inReg is the value of the register reg.
func inReg(reg int) cx {
	return cx{k: kFloat, f: func(m *Machine) float64 { return m.regs[reg] }, fast: fast{reg: reg + 1}}
}

// operand is how to read v, a number.
func (c *compiler) operand(v cx) num {
	switch {
	case v.konst && v.k == kFloat:
		return num{reg: c.constant(v.kv)}
	case v.reg > 0:
		return num{reg: v.reg - 1}
	}
	return num{reg: -1, f: v.f}
}

// operands are how to read vs, those given. When all are constants they need no registers,
// for the call to be worked out as the script compiles.
func (c *compiler) operands(vs []cx) []num {
	out := make([]num, len(vs))
	konst := !slices.ContainsFunc(vs, func(v cx) bool { return given(v) && !v.konst })
	for i, v := range vs {
		switch {
		case !given(v):
			out[i] = num{reg: -1}
		case konst:
			out[i] = fixedNum(v.kv)
		default:
			out[i] = c.operand(v)
		}
	}
	return out
}

// tupleIn is [a, b, …] of the registers regs once work has run.
func tupleIn(work func(m *Machine), regs ...int) cx {
	v := cx{k: kTuple, n: len(regs), tu: func(m *Machine) []float64 {
		work(m)
		out := make([]float64, len(regs))
		for i, reg := range regs {
			out[i] = m.regs[reg]
		}
		return out
	}}
	v.first = work
	for _, reg := range regs {
		v.parts = append(v.parts, num{reg: reg})
	}
	return v
}

// flagX is a value that is 1 where test holds, else 0.
func flagX(test func(m *Machine) bool) cx {
	return cx{k: kFloat, f: func(m *Machine) float64 { return boolF(test(m)) }, fast: fast{test: test, flag: true}}
}

// cond is a condition to look at: whether a register counts as true, or what
// a function says.
type cond struct {
	reg int // -1 when f says it
	f   func(m *Machine) bool
}

func (t cond) holds(m *Machine) bool {
	if t.reg >= 0 {
		return truth(m.regs[t.reg])
	}
	return t.f(m)
}

// cond is whether v, a number, counts as true.
func (c *compiler) cond(v cx) cond {
	if v.reg > 0 && !v.konst {
		return cond{reg: v.reg - 1}
	}
	return cond{reg: -1, f: c.when(v)}
}

// test is t as a function.
func (t cond) test() func(m *Machine) bool {
	if reg := t.reg; reg >= 0 {
		return func(m *Machine) bool { return truth(m.regs[reg]) }
	}
	return t.f
}

// when is cond as a function.
func (c *compiler) when(v cx) func(m *Machine) bool {
	switch {
	case v.konst && v.k == kFloat:
		on := truth(v.kv)
		return func(*Machine) bool { return on }
	case v.test != nil:
		return v.test
	case v.reg > 0:
		reg := v.reg - 1
		return func(m *Machine) bool { return truth(m.regs[reg]) }
	}
	f := v.f
	return func(m *Machine) bool { return truth(f(m)) }
}

func divide(a, b float64) float64 {
	if b == 0 {
		return math.NaN()
	}
	return a / b
}

func remainder(a, b float64) float64 {
	if b == 0 {
		return math.NaN()
	}
	return math.Mod(a, b)
}

// arith is the function an arithmetic operator stands for, nil for others.
func arith(op string) func(a, b float64) float64 {
	switch op {
	case "+":
		return func(a, b float64) float64 { return a + b }
	case "-":
		return func(a, b float64) float64 { return a - b }
	case "*":
		return func(a, b float64) float64 { return a * b }
	case "/":
		return divide
	case "%":
		return remainder
	}
	return nil
}

// arithOf is l op r, op an arithmetic operator.
func arithOf(op string, l, r num) func(m *Machine) float64 {
	switch op {
	case "+":
		return plus(l, r)
	case "-":
		return minus(l, r)
	case "*":
		return times(l, r)
	case "/":
		return over(l, r)
	}
	return func(m *Machine) float64 { x := l.get(m); return remainder(x, r.get(m)) }
}

func plus(l, r num) func(m *Machine) float64 {
	a, b, f, g := l.reg, r.reg, l.f, r.f
	switch {
	case a >= 0 && b >= 0:
		return func(m *Machine) float64 { return m.regs[a] + m.regs[b] }
	case a >= 0:
		return func(m *Machine) float64 { x := m.regs[a]; return x + g(m) }
	case b >= 0:
		return func(m *Machine) float64 { x := f(m); return x + m.regs[b] }
	}
	return func(m *Machine) float64 { x := f(m); return x + g(m) }
}

func minus(l, r num) func(m *Machine) float64 {
	a, b, f, g := l.reg, r.reg, l.f, r.f
	switch {
	case a >= 0 && b >= 0:
		return func(m *Machine) float64 { return m.regs[a] - m.regs[b] }
	case a >= 0:
		return func(m *Machine) float64 { x := m.regs[a]; return x - g(m) }
	case b >= 0:
		return func(m *Machine) float64 { x := f(m); return x - m.regs[b] }
	}
	return func(m *Machine) float64 { x := f(m); return x - g(m) }
}

func times(l, r num) func(m *Machine) float64 {
	a, b, f, g := l.reg, r.reg, l.f, r.f
	switch {
	case a >= 0 && b >= 0:
		return func(m *Machine) float64 { return m.regs[a] * m.regs[b] }
	case a >= 0:
		return func(m *Machine) float64 { x := m.regs[a]; return x * g(m) }
	case b >= 0:
		return func(m *Machine) float64 { x := f(m); return x * m.regs[b] }
	}
	return func(m *Machine) float64 { x := f(m); return x * g(m) }
}

func over(l, r num) func(m *Machine) float64 {
	a, b, f, g := l.reg, r.reg, l.f, r.f
	switch {
	case a >= 0 && b >= 0:
		return func(m *Machine) float64 { return divide(m.regs[a], m.regs[b]) }
	case a >= 0:
		return func(m *Machine) float64 { x := m.regs[a]; return divide(x, g(m)) }
	case b >= 0:
		return func(m *Machine) float64 { x := f(m); return divide(x, m.regs[b]) }
	}
	return func(m *Machine) float64 { x := f(m); return divide(x, g(m)) }
}

// compareOf is l op r, op a comparison. None holds where one of the two is na,
// not even !=.
//
// Numbers no more than this apart are the same one: 0.1 + 0.2 is 0.3. The
// manual says that numbers are rounded to nine digits after the point for this;
// those who measured it found this distance instead, at every magnitude.
func compareOf(op string, l, r num) func(m *Machine) bool {
	switch op {
	case "<":
		return less(l, r)
	case ">":
		return more(l, r)
	case "<=":
		return atMost(l, r)
	case ">=":
		return atLeast(l, r)
	case "==":
		return equal(l, r)
	}
	return unequal(l, r)
}

const apart = 1e-10

func under(x, y float64) bool   { return x-y < -apart }
func upTo(x, y float64) bool    { return x-y <= apart || x == y }
func sameNum(x, y float64) bool { d := x - y; return d <= apart && d >= -apart || x == y }

func otherNum(x, y float64) bool {
	d := x - y
	return d > apart || d < -apart
}

func less(l, r num) func(m *Machine) bool {
	a, b, f, g := l.reg, r.reg, l.f, r.f
	switch {
	case a >= 0 && b >= 0:
		return func(m *Machine) bool { return under(m.regs[a], m.regs[b]) }
	case a >= 0:
		return func(m *Machine) bool { x := m.regs[a]; return under(x, g(m)) }
	case b >= 0:
		return func(m *Machine) bool { x := f(m); return under(x, m.regs[b]) }
	}
	return func(m *Machine) bool { x := f(m); return under(x, g(m)) }
}

func more(l, r num) func(m *Machine) bool {
	a, b, f, g := l.reg, r.reg, l.f, r.f
	switch {
	case a >= 0 && b >= 0:
		return func(m *Machine) bool { return under(m.regs[b], m.regs[a]) }
	case a >= 0:
		return func(m *Machine) bool { x := m.regs[a]; return under(g(m), x) }
	case b >= 0:
		return func(m *Machine) bool { x := f(m); return under(m.regs[b], x) }
	}
	return func(m *Machine) bool { x := f(m); return under(g(m), x) }
}

func atMost(l, r num) func(m *Machine) bool {
	a, b, f, g := l.reg, r.reg, l.f, r.f
	switch {
	case a >= 0 && b >= 0:
		return func(m *Machine) bool { return upTo(m.regs[a], m.regs[b]) }
	case a >= 0:
		return func(m *Machine) bool { x := m.regs[a]; return upTo(x, g(m)) }
	case b >= 0:
		return func(m *Machine) bool { x := f(m); return upTo(x, m.regs[b]) }
	}
	return func(m *Machine) bool { x := f(m); return upTo(x, g(m)) }
}

func atLeast(l, r num) func(m *Machine) bool {
	a, b, f, g := l.reg, r.reg, l.f, r.f
	switch {
	case a >= 0 && b >= 0:
		return func(m *Machine) bool { return upTo(m.regs[b], m.regs[a]) }
	case a >= 0:
		return func(m *Machine) bool { x := m.regs[a]; return upTo(g(m), x) }
	case b >= 0:
		return func(m *Machine) bool { x := f(m); return upTo(m.regs[b], x) }
	}
	return func(m *Machine) bool { x := f(m); return upTo(g(m), x) }
}

func equal(l, r num) func(m *Machine) bool {
	a, b, f, g := l.reg, r.reg, l.f, r.f
	switch {
	case a >= 0 && b >= 0:
		return func(m *Machine) bool { return sameNum(m.regs[a], m.regs[b]) }
	case a >= 0:
		return func(m *Machine) bool { x := m.regs[a]; return sameNum(x, g(m)) }
	case b >= 0:
		return func(m *Machine) bool { x := f(m); return sameNum(x, m.regs[b]) }
	}
	return func(m *Machine) bool { x := f(m); return sameNum(x, g(m)) }
}

func unequal(l, r num) func(m *Machine) bool {
	a, b, f, g := l.reg, r.reg, l.f, r.f
	switch {
	case a >= 0 && b >= 0:
		return func(m *Machine) bool { return otherNum(m.regs[a], m.regs[b]) }
	case a >= 0:
		return func(m *Machine) bool { x := m.regs[a]; return otherNum(x, g(m)) }
	case b >= 0:
		return func(m *Machine) bool { x := f(m); return otherNum(x, m.regs[b]) }
	}
	return func(m *Machine) bool { x := f(m); return otherNum(x, g(m)) }
}

// both is whether all of tests hold, tried in turn up to the first that does
// not; either whether one does.
func both(tests []cond) func(m *Machine) bool {
	l, r := tests[0], tests[len(tests)-1]
	if len(tests) > 2 { // a and (b and (c …)): what comes after the first that does not hold costs nothing
		r = cond{reg: -1, f: both(tests[1:])}
	}
	a, b, f, g := l.reg, r.reg, l.f, r.f
	switch {
	case a >= 0 && b >= 0:
		return func(m *Machine) bool { return truth(m.regs[a]) && truth(m.regs[b]) }
	case a >= 0:
		return func(m *Machine) bool { return truth(m.regs[a]) && g(m) }
	case b >= 0:
		return func(m *Machine) bool { return f(m) && truth(m.regs[b]) }
	}
	return func(m *Machine) bool { return f(m) && g(m) }
}

func either(tests []cond) func(m *Machine) bool {
	l, r := tests[0], tests[len(tests)-1]
	if len(tests) > 2 {
		r = cond{reg: -1, f: either(tests[1:])}
	}
	a, b, f, g := l.reg, r.reg, l.f, r.f
	switch {
	case a >= 0 && b >= 0:
		return func(m *Machine) bool { return truth(m.regs[a]) || truth(m.regs[b]) }
	case a >= 0:
		return func(m *Machine) bool { return truth(m.regs[a]) || g(m) }
	case b >= 0:
		return func(m *Machine) bool { return f(m) || truth(m.regs[b]) }
	}
	return func(m *Machine) bool { return f(m) || g(m) }
}

// firstOf is the place of the first of tests that holds, len(tests) when none
// does.
func firstOf(m *Machine, tests []cond) int {
	for i := range tests {
		if tests[i].holds(m) {
			return i
		}
	}
	return len(tests)
}

// choose is a where test holds, else b.
func choose(test cond, l, r num) func(m *Machine) float64 {
	a, b, f, g, on := l.reg, r.reg, l.f, r.f, test.test()
	switch {
	case a >= 0 && b >= 0:
		return func(m *Machine) float64 {
			if on(m) {
				return m.regs[a]
			}
			return m.regs[b]
		}
	case a >= 0:
		return func(m *Machine) float64 {
			if on(m) {
				return m.regs[a]
			}
			return g(m)
		}
	case b >= 0:
		return func(m *Machine) float64 {
			if on(m) {
				return f(m)
			}
			return m.regs[b]
		}
	}
	return func(m *Machine) float64 {
		if on(m) {
			return f(m)
		}
		return g(m)
	}
}
