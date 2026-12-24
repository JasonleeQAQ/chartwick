package alerts

import "slices"

// One alert on the three prices of a position, or on the levels of a Fibonacci
// drawing: whichever is crossed is told of, and the trigger counts for each
// price by itself.

// planParts are the points of a position's drawing, in their order.
var planParts = []string{"entry", "target", "stop"}

// partNames says which of the prices r waits at list is of: the points of a
// position, or the ratios of levels.
func (r *runner) partNames(list []int) []string {
	var out []string
	for _, k := range list {
		if ratios := r.conds[0].ratios; ratios != nil {
			out = append(out, formatNumber(ratios[k]))
		} else {
			out = append(out, planParts[k])
		}
	}
	return out
}

// prices are those of d an alert waits at, each by itself; nil for a drawing
// that is one line or area.
func (d *Drawing) prices() []Anchor {
	switch {
	case d.Shape == ShapePlan && len(d.Points) >= len(planParts):
		return d.Points[:len(planParts)]
	case d.Shape == ShapeLevels && len(d.Levels) > 0 && len(d.Points) >= d.needPoints():
		out := make([]Anchor, len(d.Levels))
		for i, v := range d.Levels {
			out[i].P = d.levelPrice(v)
		}
		return out
	}
	return nil
}

// plan is the prices of the position or the levels c watches, nil for
// everything else.
func (c *Condition) plan() []Anchor {
	if c.Right == nil || c.Right.Drawing == nil {
		return nil
	}
	return c.Right.Drawing.prices()
}

// ratios are those of the levels plan is the prices of, nil for a position.
func (c *Condition) ratios() []float64 {
	if c.plan() == nil || c.Right.Drawing.Shape != ShapeLevels {
		return nil
	}
	return c.Right.Drawing.Levels
}

// cross judges each price by itself and is whether any was crossed.
func (st *condState) cross(s sample, plan []Anchor) bool {
	if len(st.Each) != len(plan) {
		st.Each = make([]condState, len(plan))
	}
	st.now = 0
	for i, p := range plan {
		s.r, s.r2 = p.P, p.P
		if st.Each[i].holds(OpCrossing, s) {
			st.now |= 1 << i
		}
	}
	return st.now != 0
}

// keep takes over what is known of the prices that stayed when others of the
// position were moved, or other levels are shown.
func (st *condState) keep(old []condState, c *condPlan) {
	if len(old) != 1 || c.ratios == nil && len(old[0].Each) != len(c.plan) {
		return
	}
	st.Each = make([]condState, len(c.plan))
	for i, p := range c.plan {
		k := i
		if c.ratios != nil {
			k = slices.IndexFunc(old[0].Each, func(was condState) bool { return was.R == p.P })
		}
		if k < 0 {
			continue
		}
		if was := old[0].Each[k]; was.Init && was.R == p.P {
			st.Each[i] = was
			st.Told |= old[0].Told & (1 << i)
		}
	}
}

// beyond is whether price is at the target or the stop, or past it as seen
// from the entry.
func beyond(plan []Anchor, price float64) bool {
	for _, p := range plan[1:] {
		if way := p.P - plan[0].P; way != 0 && (price-p.P)*way >= 0 {
			return true
		}
	}
	return false
}

// letsPlan is lets for several prices. Of a position "once" is once for each, and all of
// them count anew from the entry on: the target or the stop after it is the
// end of the alert. Of levels "once" is over with the first one.
func (r *runner) letsPlan(bar, now int64) bool {
	const entry = 1
	st, c := r.st, &r.st.Conds[0]
	told, began, levels := uint32(0), c.Told&entry != 0, r.conds[0].ratios != nil
	unheard := r.unheard()
	if unheard && st.Unheard {
		c.now = 0
		return false
	}
	for i := range c.Each {
		e, bit := &c.Each[i], uint32(1)<<i
		if c.now&bit == 0 {
			continue
		}
		switch r.a.Trigger {
		case TriggerOnce:
			if !levels && uint32(c.Told)&bit != 0 {
				continue
			}
		case TriggerPerBar:
			if e.Bar != 0 && sameBar(e.Bar, bar, r.size) {
				continue
			}
		case TriggerPerMinute:
			if now-e.At < 60 {
				continue
			}
		case TriggerEvery:
			if now-e.At < int64(r.a.CooldownSec) {
				continue
			}
		}
		e.Bar, e.At = bar, now
		told |= bit
	}
	c.now = told
	if told == 0 {
		return false
	}
	st.FiredAt, st.FiredBar = now, bar
	if levels {
		st.Done, st.Unheard = r.a.Trigger == TriggerOnce && !unheard, unheard
		return true
	}
	c.Told |= uint8(told)
	if r.a.Trigger != TriggerOnce {
		return true
	}
	if told&entry != 0 {
		c.Told = entry
		st.Done = beyond(r.conds[0].plan, c.Each[0].L) // all of it in one move
	} else {
		st.Done = began
	}
	return true
}
