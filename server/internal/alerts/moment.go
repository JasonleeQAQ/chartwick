package alerts

import (
	"context"
	"math"
	"sync"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// An alert on a time waits for the clock alone: no quote and no bar sets it
// off, so that it comes on time in a closed market and needs no feed. One
// whose time passes while the server is off is told of at the next start.

const (
	// lateAfter is from how many seconds on a message says that it is late.
	lateAfter = 60
	// priceWait is how long the price for the message may take.
	priceWait = 5 * time.Second
	// pricesAtOnce is how many of them are asked for at the same time.
	pricesAtOnce = 8
)

// moment is the time a waits for, in Unix seconds.
func (a *Alert) moment() (at int64, ok bool) {
	if len(a.Conditions) != 1 || a.Conditions[0].Left.Type != SrcTime {
		return 0, false
	}
	switch r := a.Conditions[0].Right; {
	case r == nil:
	case r.Drawing != nil && len(r.Drawing.Points) > 0:
		return r.Drawing.Points[0].T, true
	default:
		return r.At, true
	}
	return 0, false
}

// due is whether a's time has come since it was switched on, before it
// expired: then it is to be told of, however late.
func (a *Alert) due(now int64) bool {
	at, ok := a.moment()
	return ok && a.Enabled && at <= now && at > a.ArmedAt && (a.ExpiresAt == 0 || at <= a.ExpiresAt)
}

// checkMoment is checkConditions for a time.
func (m *Manager) checkMoment(a, existing *Alert) error {
	at, ok := a.moment()
	if !ok {
		return nil
	}
	if a.Watchlist != "" {
		return bad("a time is not for a whole watchlist")
	}
	a.Trigger, a.CooldownSec = TriggerOnce, 0
	if a.ExpiresAt > 0 && a.ExpiresAt < at {
		return bad("the alert expires before its time")
	}
	known := false
	if existing != nil && existing.Enabled {
		was, ok := existing.moment()
		known = ok && was == at
	}
	if a.Enabled && !known && at <= m.now().Unix() {
		return bad("the time is in the past")
	}
	return nil
}

// moments tells of the alerts whose time has come. The price for the message
// may take a while, so each is on its own.
func (m *Manager) moments(judged *sync.WaitGroup) {
	now := m.now().Unix()
	m.mu.Lock()
	var due []Alert
	for _, a := range m.alerts {
		if a.due(now) && !m.timing[a.ID] {
			m.timing[a.ID] = true
			due = append(due, a.clone())
		}
	}
	m.mu.Unlock()
	for _, a := range due {
		m.wg.Add(1)
		judged.Add(1)
		go func() {
			defer m.wg.Done()
			defer judged.Done()
			bar := m.priceNow(&a)
			m.mu.Lock()
			delete(m.timing, a.ID)
			// It may have been changed or removed meanwhile, or the server stops: then the next start tells.
			i, now := m.index(a.ID), m.now()
			if i < 0 || !m.alerts[i].due(now.Unix()) || m.ctx.Err() != nil {
				m.mu.Unlock()
				return
			}
			r := &runner{a: m.alerts[i], symbol: a.Symbol, conds: []condPlan{{op: OpReaches, left: &source{Operand: &a.Conditions[0].Left}}}}
			m.finish([]firing{m.fire(r, hit{bar: bar, value: math.NaN(), level: math.NaN(), at: -1}, now)})
		}()
	}
}

func (m *Manager) noPrice() provider.Bar {
	none := math.NaN()
	return provider.Bar{T: m.now().UnixMilli(), O: none, H: none, L: none, C: none, V: none}
}

// priceNow is the newest bar of a's symbol, not a number where none comes.
func (m *Manager) priceNow(a *Alert) provider.Bar {
	out := m.noPrice()
	tf := a.TF
	if tf == "" {
		tf = "1m"
	}
	series, err := provider.ResolveAdjusted(m.mapper, a.Symbol, tf, a.Session, a.Adj)
	if err != nil || m.bars == nil {
		return out
	}
	ctx, cancel := context.WithTimeout(m.ctx, priceWait)
	defer cancel()
	var list []provider.Bar
	select {
	case m.pricing <- struct{}{}:
		res, ferr := m.bars.Fetch(ctx, bars.Query{Symbol: series.Symbol, Interval: series.Interval, Limit: 1})
		list, err = res.Bars, ferr
		<-m.pricing
	case <-ctx.Done():
	}
	if err != nil || len(list) == 0 {
		list = m.bars.Cached(series.Symbol, series.Interval, 1)
	}
	if n := len(list); n > 0 {
		out = list[n-1]
	}
	return out
}

// localTime is a time as the symbol's exchange has it.
func (m *Manager) localTime(symbol string, at int64) string {
	loc := time.UTC
	if info, err := provider.StaticInfo(symbol); err == nil {
		if l, err := zoneOf(info.Timezone); err == nil {
			loc = l
		}
	}
	return time.Unix(at, 0).In(loc).Format("2006-01-02 15:04 MST")
}
