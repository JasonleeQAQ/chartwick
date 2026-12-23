package main

import (
	"fmt"
	"math/rand/v2"
	"strings"
)

// maker writes scripts at random, the same ones for the same seed: each kind
// of operand on each side of each operator, in conditions, blocks, loops and
// functions, which no hand-written scripts cover.
type maker struct {
	r       *rand.Rand
	out     strings.Builder
	version int
	nums    []string // the variables in sight, by type
	bools   []string
	texts   []string
	arrays  []string
	fixed   map[string]bool // loop counters and constants, not to be assigned
	names   int
	inFunc  bool
	loops   int
}

func made(n int) []script {
	out := make([]script, n)
	for i := range out {
		m := &maker{r: rand.New(rand.NewPCG(uint64(i), 99)), version: 5 + i%2, fixed: map[string]bool{}}
		out[i] = script{fmt.Sprintf("made%04d", i), m.script(), 100_000} // many go round for as long as they may
	}
	return out
}

func (m *maker) script() string {
	fmt.Fprintf(&m.out, "//@version=%d\nindicator(\"made\", overlay = true, max_labels_count = 20)\n", m.version)
	m.line(0, "len = input.int(5, \"Length\", minval = 1, maxval = 30)")
	m.line(0, "mult = input.float(1.5, \"Factor\")")
	m.line(0, "on = input.bool(true, \"On\")")
	m.line(0, "src = input.source(close, \"Source\")")
	m.line(0, "K = 3")
	m.nums, m.bools, m.texts = []string{"len", "mult", "src", "K"}, []string{"on"}, []string{"syminfo.ticker"}
	for _, n := range []string{"len", "mult", "src", "K", "on", "syminfo.ticker"} {
		m.fixed[n] = true
	}
	for i := range 1 + m.r.IntN(2) {
		m.function(i)
	}
	m.line(0, "var a0 = array.new_float(0)")
	m.line(0, "a1 = array.from(open, high, low, close, "+m.num(1)+")")
	m.arrays = []string{"a0", "a1"}
	for range 9 + m.r.IntN(8) {
		m.stmt(0)
	}
	for i, v := range m.nums {
		m.line(0, fmt.Sprintf("plot(%s, \"n%d\", color = %s ? color.red : color.blue)", v, i, m.cond(1)))
	}
	for i, v := range m.bools {
		m.line(0, fmt.Sprintf("plotshape(%s, \"b%d\")", v, i))
	}
	m.line(0, "plot(array.size(a0) > 0 ? array.get(a0, array.size(a0) - 1) : na)")
	m.line(0, "bgcolor("+m.cond(2)+" ? color.new(color.green, "+m.num(0)+") : na)")
	m.line(0, "if "+m.cond(2)+"\n    label.new(bar_index, "+m.num(1)+", "+m.text(2)+")")
	m.line(0, "alertcondition("+m.cond(2)+", \"made\")")
	return m.out.String()
}

func (m *maker) line(depth int, s string) {
	m.out.WriteString(strings.Repeat("    ", depth) + s + "\n")
}

func (m *maker) name(kind string) string { m.names++; return fmt.Sprintf("%s%d", kind, m.names) }

func (m *maker) pick(of ...string) string { return of[m.r.IntN(len(of))] }

// block writes statements a level deeper, whose variables end with it.
func (m *maker) block(depth int, more func()) {
	nums, bools, texts := len(m.nums), len(m.bools), len(m.texts)
	before := m.out.Len()
	for range 1 + m.r.IntN(3) {
		m.stmt(depth)
	}
	if more != nil {
		more()
	}
	if m.out.Len() == before {
		m.line(depth, m.num(1))
	}
	m.nums, m.bools, m.texts = m.nums[:nums], m.bools[:bools], m.texts[:texts]
}

func (m *maker) function(i int) {
	nums, bools, texts, arrays := m.nums, m.bools, m.texts, m.arrays
	m.nums, m.bools, m.texts, m.arrays, m.inFunc = []string{"x", "n"}, nil, []string{"\"f\""}, nil, true
	m.fixed["x"], m.fixed["n"] = true, true
	m.line(0, fmt.Sprintf("f%d(x, n) =>", i))
	for range m.r.IntN(4) {
		m.stmt(1)
	}
	m.line(1, m.num(2))
	m.nums, m.bools, m.texts, m.arrays, m.inFunc = nums, bools, texts, arrays, false
}

func (m *maker) stmt(depth int) {
	k := m.r.IntN(20)
	if depth > 3 {
		k = m.r.IntN(10)
	}
	switch {
	case k < 3:
		v := m.name("v")
		m.line(depth, m.pick("", "", "var ", "float ", "var float ")+v+" = "+m.num(3))
		m.nums = append(m.nums, v)
	case k < 5:
		v := m.name("b")
		m.line(depth, v+" = "+m.cond(3))
		m.bools = append(m.bools, v)
	case k < 8:
		if v := m.assignable(m.nums); v != "" {
			m.line(depth, v+" "+m.pick(":=", ":=", "+=", "-=", "*=", "/=")+" "+m.num(3))
		}
	case k == 8:
		if v := m.assignable(m.bools); v != "" {
			m.line(depth, v+" := "+m.cond(3))
		}
	case k == 9:
		if v := m.assignable(m.texts); v != "" && m.r.IntN(2) == 0 {
			m.line(depth, v+" "+m.pick(":=", "+=")+" "+m.text(2))
		} else {
			v := m.name("s")
			m.line(depth, v+" = "+m.text(2))
			m.texts = append(m.texts, v)
		}
	case k < 13:
		m.line(depth, "if "+m.cond(3))
		m.block(depth+1, nil)
		for m.r.IntN(3) == 0 {
			m.line(depth, "else if "+m.cond(2))
			m.block(depth+1, nil)
		}
		if m.r.IntN(2) == 0 {
			m.line(depth, "else")
			m.block(depth+1, nil)
		}
	case k == 13:
		v := m.name("v")
		m.line(depth, v+" = if "+m.cond(2))
		m.block(depth+1, func() { m.line(depth+1, m.num(2)) })
		m.line(depth, "else")
		m.block(depth+1, func() { m.line(depth+1, m.num(2)) })
		m.nums = append(m.nums, v)
	case k == 14:
		v := m.name("v")
		subject, match := "", func() string { return m.cond(2) }
		if m.r.IntN(2) == 0 {
			subject, match = " "+m.pick("bar_index % 4", "K", "len", "math.round("+m.num(1)+")"), func() string { return fmt.Sprint(m.r.IntN(5)) }
		}
		m.line(depth, v+" = switch"+subject)
		for range 1 + m.r.IntN(3) {
			m.line(depth+1, match()+" => "+m.num(1))
		}
		m.line(depth+1, "=> "+m.num(1))
		m.nums = append(m.nums, v)
	case k < 18 && m.loops < 2:
		m.loop(depth)
	case len(m.arrays) > 0:
		m.array(depth)
	}
}

func (m *maker) assignable(of []string) string {
	for range 6 {
		if len(of) == 0 {
			break
		}
		// A function cannot assign what is outside of it, and sees none of it here.
		if v := of[m.r.IntN(len(of))]; !m.fixed[v] && !strings.ContainsAny(v, "\".") {
			return v
		}
	}
	return ""
}

func (m *maker) loop(depth int) {
	m.loops++
	i := m.name("i")
	m.fixed[i] = true
	inner := func() {
		if m.r.IntN(3) == 0 {
			m.line(depth+1, "if "+m.cond(1)+"\n"+strings.Repeat("    ", depth+2)+m.pick("break", "continue"))
		}
	}
	switch k := m.r.IntN(5); {
	case k < 3:
		m.nums = append(m.nums, i)
		by := m.pick("", "", " by 2", " by "+m.pick("K", "0.5"))
		m.line(depth, fmt.Sprintf("for %s = %s to %s%s", i, m.pick("0", "1", "len", "K", "bar_index % 3"), m.pick("4", "len", "len - 1", "K + 1", "0", "math.min(bar_index, 6)"), by))
		m.block(depth+1, inner)
		m.nums = m.nums[:len(m.nums)-1]
	case k == 3 && len(m.arrays) > 0:
		m.nums = append(m.nums, i)
		m.line(depth, "for "+i+" in "+m.pick(m.arrays...))
		m.fixed["a0"] = true // it must not grow while it is gone through
		m.block(depth+1, inner)
		delete(m.fixed, "a0")
		m.nums = m.nums[:len(m.nums)-1]
	default:
		m.line(depth, i+" = 0")
		m.line(depth, "while "+i+" < "+m.pick("3", "K", "len")+" and "+m.cond(1))
		m.line(depth+1, i+" += 1")
		m.block(depth+1, nil)
	}
	m.loops--
}

func (m *maker) array(depth int) {
	a := m.pick(m.arrays...)
	at := "math.min(" + m.pick("0", "1", "K", "len") + ", array.size(" + a + ") - 1)"
	some := "if array.size(" + a + ") > 1\n" + strings.Repeat("    ", depth+1)
	if !m.fixed["a0"] && m.r.IntN(2) == 0 {
		m.line(depth, "array.push(a0, "+m.num(2)+")")
		m.line(depth, "if array.size(a0) > "+m.pick("4", "len + 2", "12")+"\n"+strings.Repeat("    ", depth+1)+m.pick("array.shift(a0)", "array.pop(a0)", "array.remove(a0, 1)", "array.clear(a0)"))
		return
	}
	switch m.r.IntN(6) {
	case 0:
		m.line(depth, some+"array.set("+a+", "+at+", "+m.num(2)+")")
	case 1:
		m.line(depth, some+"array.sort("+a+", "+m.pick("order.ascending", "order.descending")+")")
	case 2:
		m.line(depth, some+"array.reverse("+a+")")
	case 3:
		v := m.name("v")
		m.line(depth, v+" = array.binary_search"+m.pick("", "_leftmost", "_rightmost")+"("+a+", "+m.num(1)+")")
		m.nums = append(m.nums, v)
	case 4:
		if !m.fixed["a0"] {
			m.line(depth, "array.insert("+a+", "+m.pick("0", "array.size("+a+")")+", "+m.num(1)+")")
		}
	default:
		v := m.name("v")
		m.line(depth, v+" = array."+m.pick("sum", "avg", "min", "max", "median", "stdev", "range", "size", "variance", "mode")+"("+a+")")
		m.nums = append(m.nums, v)
	}
}

func (m *maker) num(depth int) string {
	if depth <= 0 || m.r.IntN(6) == 0 {
		return m.leaf()
	}
	a := func() string { return m.num(depth - 1) }
	switch k := m.r.IntN(24); {
	case k < 11:
		return "(" + a() + " " + m.pick("+", "-", "*", "/", "+", "-", "*", "/", "%") + " " + a() + ")"
	case k == 11:
		return "-" + m.leaf()
	case k < 14:
		return "(" + m.cond(depth-1) + " ? " + a() + " : " + a() + ")"
	case k == 14:
		return m.pick("nz("+a()+")", "nz("+a()+", "+a()+")", "fixnan("+a()+")")
	case k == 15:
		return m.pick("math.max(", "math.min(", "math.avg(") + a() + ", " + a() + m.pick("", "", ", "+m.leaf()) + ")"
	case k == 16:
		return "math." + m.pick("abs", "sign", "round", "floor", "ceil", "sqrt", "log", "exp") + "(" + a() + ")"
	case k == 17:
		return "math.pow(" + a() + ", " + m.pick("2", "0.5", a()) + ")"
	case k < 20:
		n := m.pick("1", "4", "len", "K", "10")
		f := m.pick("sma", "ema", "rma", "wma", "highest", "lowest", "stdev", "change", "rsi", "linreg", "median", "cci", "variance", "dev", "highestbars", "lowestbars", "percentrank", "mom", "roc", "vwma", "hma", "range")
		if f == "linreg" {
			n += ", 0"
		}
		return "ta." + f + "(" + a() + ", " + n + ")"
	case k == 20:
		return m.pick("ta.atr("+m.pick("5", "len")+")", "ta.tr(true)", "math.sum("+a()+", 5)", "ta.barssince("+m.cond(1)+")", "ta.valuewhen("+m.cond(1)+", "+a()+", 1)", "ta.cum("+a()+")", "ta.pivothigh(3, 2)", "ta.swma("+a()+")")
	case k == 21 && !m.inFunc:
		return "f0(" + a() + ", " + m.pick("2", "len", "K") + ")"
	case k == 22:
		return m.pick("array.get(array.from("+m.leaf()+", "+a()+"), "+m.pick("0", "1", "-1")+")", "array.sum(array.from("+a()+", "+a()+"))")
	}
	return m.series() + "[" + m.pick("0", "1", "2", "len", "K", "math.max("+a()+", 0) % 7", "1.7") + "]"
}

func (m *maker) series() string {
	if len(m.nums) > 0 && m.r.IntN(2) == 0 {
		if v := m.pick(m.nums...); v != "K" {
			return v
		}
	}
	return m.pick("close", "open", "high", "low", "volume", "hl2", "hlc3", "ohlc4", "hlcc4", "bar_index", "time")
}

func (m *maker) leaf() string {
	switch k := m.r.IntN(12); {
	case k < 4 && len(m.nums) > 0:
		return m.pick(m.nums...)
	case k < 7:
		return m.pick("0", "1", "2", "0.5", "-1", "-0.0", "100", "1e-9", "3.7", "1e300")
	case k == 7:
		return m.pick("float(na)", "bar_index", "math.pi", "ta.tr", "syminfo.mintick", "last_bar_index")
	}
	return m.pick("close", "open", "high", "low", "volume", "hl2", "hlc3", "close[1]", "high[2]")
}

func (m *maker) cond(depth int) string {
	if depth <= 0 {
		if len(m.bools) > 0 && m.r.IntN(2) == 0 {
			return m.pick(m.bools...)
		}
		return m.pick("close > open", "true", "false", "barstate.isconfirmed", "bar_index % 3 == 0", "close < close[1]")
	}
	b := func() string { return m.cond(depth - 1) }
	switch k := m.r.IntN(16); {
	case k < 6:
		return "(" + m.num(depth-1) + " " + m.pick("<", ">", "<=", ">=", "==", "!=") + " " + m.num(depth-1) + ")"
	case k < 11:
		parts := []string{b(), b()}
		for m.r.IntN(2) == 0 {
			parts = append(parts, b())
		}
		return "(" + strings.Join(parts, " "+m.pick("and", "or")+" ") + ")"
	case k == 11:
		return "not " + b()
	case k == 12:
		return "na(" + m.num(depth-1) + ")"
	case k == 13:
		return "ta.cross" + m.pick("", "over", "under") + "(" + m.num(depth-1) + ", " + m.num(depth-1) + ")"
	case k == 14 && len(m.bools) > 0:
		return m.pick(m.bools...) + "[" + m.pick("0", "1", "3") + "]"
	}
	return "(" + b() + " ? " + b() + " : " + b() + ")"
}

func (m *maker) text(depth int) string {
	if depth <= 0 {
		if len(m.texts) > 0 && m.r.IntN(2) == 0 {
			return m.pick(m.texts...)
		}
		return m.pick("\"a\"", "\"\"", "\"long text\"")
	}
	switch m.r.IntN(5) {
	case 0:
		return "(" + m.text(depth-1) + " + " + m.text(depth-1) + ")"
	case 1:
		return "str.tostring(" + m.num(depth-1) + ")"
	case 2:
		return "(" + m.cond(depth-1) + " ? " + m.text(depth-1) + " : " + m.text(depth-1) + ")"
	case 3:
		return "(" + m.text(depth-1) + " == " + m.text(depth-1) + " ? \"same\" : \"other\")"
	}
	return m.text(0)
}
