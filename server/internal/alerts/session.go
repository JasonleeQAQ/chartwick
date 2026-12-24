package alerts

import (
	"time"

	"candle/market"

	"chartwick/internal/provider"
)

// HintSession says that an alert has had no price yet, as the last one known is of
// another session: it is as it should be, and begins with the next one.
const HintSession = "session"

// OnOutdatedQuote is told that all that is known of symbol is a price of a session
// before: nothing happens at it, but the source knows the symbol.
func (m *Manager) OnOutdatedQuote(symbol string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.outdated[symbol] = true
}

// nextSession is whether a price of symbol is not to be expected before a session
// begins, or right after that. The caller holds m.mu.
func (m *Manager) nextSession(symbol string, now time.Time) bool {
	if !m.outdated[symbol] {
		return false
	}
	open, closes, ok := market.USSessionOf(now.UnixMilli())
	if !ok || now.UnixMilli() < open || now.UnixMilli() >= closes {
		return true
	}
	return !provider.Outdated(symbol, open-1, now.Add(-patience))
}

// sessionHint tells of a new alert why it stands nowhere yet. The caller holds m.mu.
func (m *Manager) sessionHint(a *Alert) *Problem {
	if !a.Enabled || a.Watchlist != "" || a.Symbol == "" || a.event() != nil || a.company() != nil {
		return nil
	}
	st := m.states[stateKey(a.ID, a.Symbol)]
	if st == nil || st.fed || st.At > 0 || st.Seen || st.problem != nil || !m.nextSession(a.Symbol, m.now()) {
		return nil
	}
	return &Problem{Code: HintSession, Message: "Waits for the next session: it begins with the first price of that", Zh: "等待下一个交易时段：从该时段的第一个价格开始判断"}
}
