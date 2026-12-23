package alerts

// One alert on the three prices of a position: whichever is crossed is told
// of, and the trigger counts for each price by itself.

// planParts are the points of a position's drawing, in their order.
var planParts = []string{"entry", "target", "stop"}

func partNames(list []int) []string {
	var out []string
	for _, k := range list {
		out = append(out, planParts[k])
	}
	return out
}

// plan is the prices of the position c watches, nil for everything else.
func (c *Condition) plan() []Anchor {
	if c.Right == nil || c.Right.Drawing == nil || c.Right.Drawing.Shape != ShapePlan || len(c.Right.Drawing.Points) < len(planParts) {
		return nil
	}
	return c.Right.Drawing.Points[:len(planParts)]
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
// position were moved.
func (st *condState) keep(old []condState, plan []Anchor) {
	if len(old) != 1 || len(old[0].Each) != len(plan) {
		return
	}
	st.Each = make([]condState, len(plan))
	for i, p := range plan {
		if was := old[0].Each[i]; was.Init && was.R == p.P {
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

// letsPlan is lets for a position. "Once" is once for each price, and all of
// them count anew from the entry on: the target or the stop after it is the
// end of the alert.
func (r *runner) letsPlan(bar, now int64) bool {
	const entry = 1
	st, c := r.st, &r.st.Conds[0]
	told, began := uint8(0), c.Told&entry != 0
	for i := range c.Each {
		e, bit := &c.Each[i], uint8(1)<<i
		if c.now&bit == 0 {
			continue
		}
		switch r.a.Trigger {
		case TriggerOnce:
			if c.Told&bit != 0 {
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
	c.Told |= told
	st.FiredAt, st.FiredBar = now, bar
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
