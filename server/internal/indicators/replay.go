package indicators

import (
	"time"

	"candle/market"
	"candle/pine"

	"chartwick/internal/provider"
)

// maxTime is the last second of the year 9999.
const maxTime = 253_402_300_799

// bounded is whether the times of r make sense together.
func (r *RunRequest) bounded() bool {
	if r.From < 0 || r.To < 0 || max(r.From, r.To, r.Until) > maxTime || r.To > 0 && r.From > r.To {
		return false
	}
	return r.Bar == nil || r.To > 0 && r.Bar.T == r.To && r.Bar.ok() && (r.Until == 0 || r.Until > r.To)
}

// withBar is list with the open bar of a replay in the place of the finished
// one the source has.
func (r *RunRequest) withBar(list []provider.Bar) []provider.Bar {
	b := r.Bar
	if b == nil {
		return list
	}
	for len(list) > 0 && list[len(list)-1].T >= b.T*1000 {
		list = list[:len(list)-1]
	}
	return append(list, provider.Bar{T: b.T * 1000, O: b.O, H: b.H, L: b.L, C: b.C, V: b.V, Buy: provider.BuyUnknown})
}

// present is the time at which list, bars of the run r, are looked at.
func (r *RunRequest) present(list []market.Bar, now time.Time) time.Time {
	if r.Bar != nil {
		return time.UnixMilli(list[len(list)-1].T)
	}
	return now
}

// end is what nothing the run asks for may go beyond, in Unix ms; bar is the
// end of its last bar.
func (r *RunRequest) end(bar int64) int64 {
	if r.Bar != nil && r.Until > 0 { // inside a bar other sizes must not run ahead
		return min(bar, r.Until*1000)
	}
	return bar
}

// clock makes timenow the end of what r knows; without To it is now.
func (r *RunRequest) clock(env *pine.Env, end int64, now func() time.Time) {
	env.Now = func() int64 { return now().UnixMilli() }
	if r.To > 0 {
		env.Now = func() int64 { return end }
	}
}

// magnified is whether r has the fills of a strategy looked up in smaller
// bars.
func (r *RunRequest) magnified(s *pine.Script) bool {
	return s.IsStrategy && r.Strategy != nil && r.Strategy.BarMagnifier != nil && *r.Strategy.BarMagnifier
}
