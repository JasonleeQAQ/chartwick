package alerts

import (
	"math"
)

// Side is where one condition stands: its left side and what that is compared
// with, as of the bar opening at T. A list shows how far there is to go.
type Side struct {
	Left   *float64 `json:"left,omitempty"`
	Right  *float64 `json:"right,omitempty"`
	Right2 *float64 `json:"right2,omitempty"`
	T      int64    `json:"t,omitempty"` // Unix seconds; 0 for what is the same at all times
}

func known(v float64) *float64 {
	if !finite(v) {
		return nil
	}
	return &v
}

// where notes how the conditions of r stand on the newest bar of v.
func (r *runner) where(v *view) {
	i := len(v.bars) - 1
	r.st.now = make([]Side, len(r.conds))
	if i < 0 {
		return
	}
	for k := range r.conds {
		c := &r.conds[k]
		if c.op == OpFires || c.plan != nil {
			continue
		}
		x, _ := c.left.at(v, i)
		lo, hi := math.NaN(), math.NaN()
		if c.right != nil {
			if lo, hi = c.right.at(v, i); lo == hi {
				hi = math.NaN()
			}
		}
		if c.right2 != nil {
			hi, _ = c.right2.at(v, i)
		}
		r.st.now[k] = Side{Left: known(x), Right: known(lo), Right2: known(hi), T: v.bars[i].T / 1000}
	}
}

// standing is how the conditions of a stand, nil where the page knows as much
// itself: the price against a number. The caller holds m.mu.
func (m *Manager) standing(a *Alert) []Side {
	if a.Watchlist != "" || a.event() != nil || a.company() != nil {
		return nil
	}
	if _, timed := a.moment(); timed {
		return nil
	}
	var judged []Side
	if st := m.states[stateKey(a.ID, a.Symbol)]; st != nil && a.Enabled && st.problem == nil {
		judged = st.now
	}
	out, any := make([]Side, len(a.Conditions)), false
	for i := range a.Conditions {
		c := &a.Conditions[i]
		if c.Left.Type == SrcPrice && (c.Right == nil || c.Right.Type == SrcValue) && (c.Right2 == nil || c.Right2.Type == SrcValue) {
			continue
		}
		if i < len(judged) {
			out[i] = judged[i]
		}
		if o := c.Right; o != nil && o.Drawing != nil && o.Drawing.fixed() && c.plan() == nil { // also while it is paused
			v, _ := o.Drawing.bounds(axis{}, 0)
			out[i].Right = known(v)
		}
		any = any || out[i].Left != nil || out[i].Right != nil
	}
	if !any {
		return nil
	}
	return out
}
