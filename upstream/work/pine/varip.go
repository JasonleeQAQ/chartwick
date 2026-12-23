package pine

import "candle/market"

// varip variables keep, when the newest bar runs again with something new
// on it, what the last run left in them, where a var goes back to what it
// was as the bar began. What a varip array or object holds goes back all
// the same.
type varipState struct {
	live  bool // the bar at runs again: it starts with nums and strs
	at    int  // the bar that was the newest
	bar   market.Bar
	nums  []float64
	strs  []string
	begun []float64 // what the last run on it began with
	texts []string
}

// keepVarips takes down what the last run on the newest bar left, before a
// run from the bar from on.
func (m *Machine) keepVarips(bars []market.Bar, from int) {
	v, s := &m.savedVarip, m.s
	m.again, v.live = -1, false
	some := len(s.varips) > 0 || len(s.varipStrs) > 0
	if from == 0 || from >= len(bars) || from != m.n-1 { // m.n is still the last run's
		return
	}
	if len(bars) == m.n || some {
		m.again = from
	}
	if !some || v.at != from || v.bar.T != bars[from].T {
		return
	}
	v.live = true
	v.nums, v.strs = v.nums[:0], v.strs[:0]
	if bars[from] == v.bar { // nothing new on it: the same run over
		v.nums, v.strs = append(v.nums, v.begun...), append(v.strs, v.texts...)
		return
	}
	for _, slot := range s.varips {
		v.nums = append(v.nums, m.regs[slot])
	}
	for _, slot := range s.varipStrs {
		v.strs = append(v.strs, m.str[slot])
	}
}

// beginVarips gives them what they start the bar with.
func (m *Machine) beginVarips() {
	v, s := &m.savedVarip, m.s
	if v.live && m.i == v.at {
		for i, slot := range s.varips {
			m.regs[slot] = v.nums[i]
		}
		for i, slot := range s.varipStrs {
			m.str[slot] = v.strs[i]
		}
		v.live = false
	}
	if m.i < m.n-1 {
		return
	}
	v.at, v.bar = m.i, m.bars[m.i]
	v.begun, v.texts = v.begun[:0], v.texts[:0]
	for _, slot := range s.varips {
		v.begun = append(v.begun, m.regs[slot])
	}
	for _, slot := range s.varipStrs {
		v.texts = append(v.texts, m.str[slot])
	}
}
