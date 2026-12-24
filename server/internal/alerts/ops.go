package alerts

import "math"

// A sample is what the two sides of a condition are at one moment. For a
// price, lo and hi are how far it went since the sample before: a wick
// crosses a level as well as a close. A channel's bounds are r and r2, the
// lower first.
type sample struct {
	c, lo, hi float64
	r, r2     float64
	base      float64 // moving: the furthest it was the other way within the bars
	top       float64 // moving either way: the highest within them, base being the lowest
}

func (s sample) ok(op string) bool {
	if !finite(s.c) || !finite(s.r) {
		return false
	}
	return !isChannel(op) || finite(s.r2)
}

func finite(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }

// condState is what a condition remembers of the last sample it saw.
type condState struct {
	Init bool    `json:"i,omitempty"`
	L    float64 `json:"l,omitempty"`
	R    float64 `json:"r,omitempty"`
	R2   float64 `json:"r2,omitempty"`
	// Bar is the bar an event happened on, for conditions that wait for
	// others on it.
	Bar int64 `json:"b,omitempty"`

	// Of a position or the levels of a drawing: each of the prices, with when it
	// was last told of; which of a position were told of at all, and which are
	// crossed now, as bits.
	Each []condState `json:"e,omitempty"`
	At   int64       `json:"at,omitempty"` // Unix seconds
	Told uint8       `json:"told,omitempty"`
	now  uint32
}

// holds judges op on s against the sample before, which s then becomes. The
// first sample is only something to compare with: no event can come of it.
func (st *condState) holds(op string, s sample) bool {
	if !s.ok(op) {
		return false
	}
	prev := *st
	if !prev.Init {
		s.lo, s.hi = s.c, s.c
	}
	st.Init, st.L, st.R, st.R2 = true, s.c, s.r, s.r2

	up := prev.Init && prev.L < prev.R && s.hi >= s.r
	down := prev.Init && prev.L > prev.R && s.lo <= s.r
	switch op {
	case OpCrossing:
		return up || down
	case OpCrossingUp:
		return up
	case OpCrossingDown:
		return down
	case OpGreater:
		return s.hi > s.r
	case OpLess:
		return s.lo < s.r
	case OpInside:
		in := func(v float64) bool { return v >= s.r && v <= s.r2 }
		return in(s.c) || in(s.lo) || in(s.hi)
	case OpOutside:
		return s.lo < s.r || s.hi > s.r2
	case OpMovingUp:
		return finite(s.base) && s.hi-s.base >= s.r
	case OpMovingDown:
		return finite(s.base) && s.base-s.lo >= s.r
	case OpMovingUpPct:
		return finite(s.base) && s.base > 0 && (s.hi/s.base-1)*100 >= s.r
	case OpMovingDownPct:
		return finite(s.base) && s.base > 0 && (1-s.lo/s.base)*100 >= s.r
	case OpMovingPct:
		return finite(s.base) && s.base > 0 && ((s.hi/s.base-1)*100 >= s.r || (1-s.lo/s.top)*100 >= s.r)
	}
	if !prev.Init {
		return false
	}
	wasIn := prev.L >= prev.R && prev.L <= prev.R2
	// From outside, the way it came may lie through the whole channel.
	entered := !wasIn && min(prev.L, s.lo) <= s.r2 && max(prev.L, s.hi) >= s.r
	switch op {
	case OpEntering:
		return entered
	case OpExiting:
		return wasIn && (s.lo < s.r || s.hi > s.r2) || entered && (s.c < s.r || s.c > s.r2)
	}
	return false
}
