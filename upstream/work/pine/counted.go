package pine

// What the script does not come to on every bar has a past of its own. In an
// if, a loop or behind ? :, x[1] of a variable declared there, of a parameter of
// a function called there, or of an expression, is not of the bar before but of
// the last one on which the script came by. The functions that look back go by
// the same rule. A condition known before the first bar, as one of the settings,
// is no such place: what it leads to runs on every bar or on none.

// countedBuffer is the lookback of a slot whose past goes by a count of its own.
const countedBuffer = -3

// countedReg is such a slot, and the register that counts the bars it was given
// a value on.
type countedReg struct{ slot, times int }

// fork is called where what comes next may be passed over on some bars, and what
// it gives where that ends.
func (c *compiler) fork(may bool) func() {
	if !may {
		return func() {}
	}
	c.forks++
	return func() { c.forks-- }
}

// literal is whether all that a switch compares with is written out.
func literal(cases []switchCase) bool {
	for _, cs := range cases {
		switch cs.match.(type) {
		case nil, *numLit, *boolLit, *strLit:
		default:
			return false
		}
	}
	return true
}

// counts is whether a variable declared here has a past of its own that the
// script asks for.
func (c *compiler) counts(name string) bool { return c.forks > 0 && c.mod.indexed(name) }

func (c *compiler) countedSlot() (slot, times int) {
	slot, times = c.slot(countedBuffer, false), c.slot(1, true)
	c.s.layout.counted = append(c.s.layout.counted, countedReg{slot, times})
	if c.counted == nil {
		c.counted = map[int]int{}
	}
	c.counted[slot] = times
	return slot, times
}

// count gives v a past of its own, and is the register to be raised when it is
// given its value.
func (c *compiler) count(v *variable) int {
	slot, times := c.countedSlot()
	if v.k == kStr {
		c.strHist[v.slot] = slot
	} else {
		v.slot = slot
	}
	return times
}

// times is how many bars reg has counted, this one among them once it was.
func (m *Machine) times(reg int) int { return int(nzOr(m.regs[reg], 0)) }

// came counts the bar in reg, once however often it is called on it, and gives
// how many there were before.
func (m *Machine) came(reg int) int {
	n := 0
	if m.i > 0 {
		n = int(nzOr(m.history(reg, 1), 0))
	}
	m.regs[reg] = float64(n + 1)
	return n
}

func (m *Machine) cameAll(regs []int) {
	for _, reg := range regs {
		m.came(reg)
	}
}

// countedHist is the history of a slot with a count of its own.
func countedHist(slot, times int) func(m *Machine, k int) float64 {
	return func(m *Machine, k int) float64 {
		if k == 0 {
			return m.regs[slot]
		}
		n := m.times(times)
		if k >= n {
			return nan
		}
		return m.buf[slot][n-1-k]
	}
}

// track is what a value was each time it was worked out: on every bar, or, where
// the script does not come by on each, on those on which it did.
type track struct{ b, times int } // the buffer, and the register that counts, -1 where the bars do

func (c *compiler) track() track {
	t := track{c.slot(seriesBuffer, false), -1}
	if c.forks > 0 {
		t.times = c.slot(1, true)
	}
	return t
}

func (t track) put(m *Machine, v float64) {
	at := m.i
	if t.times >= 0 {
		at = m.came(t.times)
	}
	m.buf[t.b][at] = v
}

// at is the place of the newest value.
func (t track) at(m *Machine) int {
	if t.times >= 0 {
		return m.times(t.times) - 1
	}
	return m.i
}

// win is the last n values, nil while there are fewer.
func (t track) win(m *Machine, n int) []float64 {
	at := t.at(m)
	if n < 1 || at < n-1 {
		return nil
	}
	return m.buf[t.b][at-n+1 : at+1]
}

// past is the value n places before the newest.
func (t track) past(m *Machine, n int) float64 {
	if at := t.at(m) - n; n >= 0 && at >= 0 {
		return m.buf[t.b][at]
	}
	return nan
}

// record keeps v's values in a track.
func (c *compiler) record(v cx) (func(m *Machine) float64, track) {
	x, t := c.operand(v), c.track()
	return func(m *Machine) float64 {
		v := x.get(m)
		t.put(m, v)
		return v
	}, t
}
