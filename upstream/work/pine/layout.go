package pine

import (
	"math"
	"slices"
)

// The registers. Machine.regs has one for each slot of numbers: what a
// variable holds on the bar being run, a constant, or a value of that bar.
// As a bar begins most are na again, a var has what it had, and the bar's own
// values are written.

// layout is what the registers begin a bar with.
type layout struct {
	blank   []float64  // the constants in their registers, na in the others
	inputs  []inputReg // the settings, as constant as those once a run begins
	fixed   []int      // the registers of both
	carry   []int      // those of vars
	series  []int      // the slots kept in Machine.buf alone: na until written
	bar     []barReg
	counted []countedReg
}

// inputReg is a register with the value of the setting whose place is input.
type inputReg struct{ reg, input int }

// barReg is a register with a value of the bar: close, bar_index …
type barReg struct {
	reg int
	of  barValue
}

// barValue is a value every bar has.
type barValue uint8

const (
	barIndex barValue = iota
	barOpen
	barHigh
	barLow
	barClose
	barVolume
	barHL2
	barHLC3
	barOHLC4
	barHLCC4
	barTime
)

// barValues are the prices of a bar, and volume and time.
var barValues = map[string]barValue{
	"open": barOpen, "high": barHigh, "low": barLow, "close": barClose, "volume": barVolume,
	"hl2": barHL2, "hlc3": barHLC3, "ohlc4": barOHLC4, "hlcc4": barHLCC4, "time": barTime,
}

// at is v of bar i.
func (v barValue) at(m *Machine, i int) float64 {
	b := &m.bars[i]
	switch v {
	case barOpen:
		return b.O
	case barHigh:
		return b.H
	case barLow:
		return b.L
	case barClose:
		return b.C
	case barVolume:
		return b.V
	case barHL2:
		return (b.H + b.L) / 2
	case barHLC3:
		return (b.H + b.L + b.C) / 3
	case barOHLC4:
		return (b.O + b.H + b.L + b.C) / 4
	case barHLCC4:
		return (b.H + b.L + 2*b.C) / 4
	case barTime:
		return float64(b.T)
	}
	return float64(i)
}

// constant is the register that holds v.
func (c *compiler) constant(v float64) int {
	key := math.Float64bits(v)
	reg, ok := c.constants[key]
	if !ok {
		if reg = c.newLocal(false); c.constants == nil {
			c.constants = map[uint64]int{}
		}
		c.constants[key] = reg
	}
	return reg
}

// barReg is the register with the value name, one of barValues or
// "bar_index", of the bar.
func (c *compiler) barReg(name string) int {
	reg, ok := c.barRegs[name]
	if !ok {
		if reg = c.newLocal(false); c.barRegs == nil {
			c.barRegs = map[string]int{}
		}
		c.barRegs[name] = reg
		c.s.layout.bar = append(c.s.layout.bar, barReg{reg, barValues[name]})
	}
	return reg
}

// inputReg is a register with the value of the setting whose place is j.
func (c *compiler) inputReg(j int) int {
	reg := c.newLocal(false)
	c.s.layout.inputs = append(c.s.layout.inputs, inputReg{reg, j})
	return reg
}

// lay works out the layout, once all of the script is compiled.
func (c *compiler) lay() {
	l := &c.s.layout
	l.blank = slices.Repeat([]float64{nan}, len(c.s.slots))
	for bits, reg := range c.constants {
		l.blank[reg] = math.Float64frombits(bits)
		l.fixed = append(l.fixed, reg)
	}
	for _, in := range l.inputs {
		l.fixed = append(l.fixed, in.reg)
	}
	for j, slot := range c.s.slots {
		switch {
		case slot.lookback == seriesBuffer:
			l.series = append(l.series, j)
		case slot.carry:
			l.carry = append(l.carry, j)
		}
	}
}

// ready works out what the registers begin each bar of a run with, and puts
// what is known before the first bar into them.
func (m *Machine) ready() {
	l := &m.s.layout
	m.blank = append(m.blank[:0], l.blank...)
	for _, in := range l.inputs {
		m.blank[in.reg] = m.inputs[in.input]
	}
	for _, j := range l.fixed {
		m.regs[j] = m.blank[j]
	}
}

// begin puts into the registers what they begin the bar m is on with.
func (m *Machine) begin() {
	l, i := &m.s.layout, m.i
	copy(m.regs, m.blank)
	if i > 0 {
		for _, j := range l.carry {
			m.regs[j] = m.buf[j][(i-1)&m.masks[j]]
		}
	}
	for _, r := range l.counted {
		if n := m.times(r.times); n > 0 {
			m.regs[r.slot] = m.buf[r.slot][n-1]
		}
	}
	for _, j := range l.series {
		m.buf[j][i] = nan
	}
	m.readBar()
}

// readBar writes the bar's own values.
func (m *Machine) readBar() {
	for _, r := range m.s.layout.bar {
		m.regs[r.reg] = r.of.at(m, m.i)
	}
}
