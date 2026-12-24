package alerts

// An alert that fires "once" is over with that, also when it was in a quiet time
// and nobody heard of it. With Notify.Again it stays on then: what else happens in
// quiet times is left out, and the next time its conditions hold when it may be
// heard is told as well and ends it.

// HintAgain says that an alert has fired in a quiet time and waits for the next time.
const HintAgain = "again"

// staysOn is whether Again means something for a.
func (a *Alert) staysOn() bool {
	if a.Trigger != TriggerOnce || a.event() != nil {
		return false
	}
	if _, ok := a.moment(); ok {
		return false
	}
	c := &a.Conditions[0]
	return c.Left.Type != SrcReport && (c.plan() == nil || c.ratios() != nil) // each price of a position has a "once" of its own
}

// unheard is whether a would fire now without anybody hearing it, and is to be
// told again. The caller holds m.mu.
func (m *Manager) unheard(a *Alert) bool {
	if !a.Notify.Again || !a.staysOn() {
		return false
	}
	_, quiet := m.hush(a.Notify, m.now())
	return quiet
}

// hooked is whether the webhook of a firing went out already, when it was in a
// quiet time and nobody heard of it: what listens to webhooks does not sleep,
// and must not place an order twice. It notes that for the next firing.
func (r *runner) hooked(quiet bool) bool {
	if r.st == nil {
		return false
	}
	before := r.st.Hooked
	r.st.Hooked = quiet && r.a.Notify.Again && r.a.staysOn()
	return before
}

// againHint tells that a has fired unheard. The caller holds m.mu.
func (m *Manager) againHint(a *Alert) *Problem {
	if !a.Enabled || !a.Notify.Again || a.Watchlist != "" || !a.staysOn() {
		return nil
	}
	key := stateKey(a.ID, a.Symbol)
	st, figure := m.states[key], m.figures[key]
	if (st == nil || !st.Unheard) && (figure == nil || !figure.Unheard || figure.Armed != a.ArmedAt) {
		return nil
	}
	return &Problem{Code: HintAgain, Message: "Fired in the quiet time. It tells once more when its condition holds after that", Zh: "已在安静时段触发过。安静时段结束后，条件再次成立时会再提醒一次"}
}
