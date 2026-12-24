package alerts

import (
	"context"
	"log"
	"slices"
	"strings"
	"time"

	"candle/market"

	"chartwick/internal/bars"
	"chartwick/internal/indicators"
	"chartwick/internal/provider"
)

// OnQuote judges the alerts on a symbol's price and returns what fired.
func (m *Manager) OnQuote(symbol string, price float64) []LogEntry {
	return m.price(symbol, price, false)
}

// OnChartPrice is OnQuote for a price from a chart's feed: it counts only
// while quotes do not come.
func (m *Manager) OnChartPrice(symbol string, price float64) []LogEntry {
	return m.price(symbol, price, true)
}

// allDay is what the prices with those before and after the regular hours are
// kept under: they are another series than the regular ones, and no alert sees
// both.
const allDay = "+eth"

// OnAllDayQuote judges the alerts of a US stock that count the hours before
// and after the regular ones in.
func (m *Manager) OnAllDayQuote(symbol string, price float64) []LogEntry {
	return m.price(symbol+allDay, price, false)
}

// OnAllDayChartPrice is to OnAllDayQuote what OnChartPrice is to OnQuote.
func (m *Manager) OnAllDayChartPrice(symbol string, price float64) []LogEntry {
	return m.price(symbol+allDay, price, true)
}

func (m *Manager) price(key string, price float64, standIn bool) []LogEntry {
	if !finite(price) || price <= 0 {
		return nil
	}
	now := m.now()
	m.mu.Lock()
	last, known := m.last[key]
	if standIn {
		if len(m.quotes[key]) == 0 || known && time.Since(last.at) < quietQuotes {
			m.mu.Unlock()
			return nil
		}
	} else {
		m.last[key] = lastPrice{price, time.Now(), now}
		delete(m.outdated, key)
	}
	p := waited{price, now, time.Now()}
	if m.gapBefore(key, p) {
		m.mu.Unlock()
		return nil
	}
	return m.finish(m.judgePrice(key, p, now))
}

// OnKnownQuote has the alerts that have seen no price yet begin from the one
// that was known at a time. It is news to no other: it may be older than what
// those have seen, and would cross their levels on the way back.
func (m *Manager) OnKnownQuote(symbol string, price float64, at time.Time) []LogEntry {
	return m.begin(symbol, price, at)
}

// OnKnownAllDayQuote is to OnAllDayQuote what OnKnownQuote is to OnQuote.
func (m *Manager) OnKnownAllDayQuote(symbol string, price float64, at time.Time) []LogEntry {
	return m.begin(symbol+allDay, price, at)
}

func (m *Manager) begin(key string, price float64, at time.Time) []LogEntry {
	if !finite(price) || price <= 0 {
		return nil
	}
	now := m.now()
	m.mu.Lock()
	var fresh []*runner
	for _, r := range m.quotes[key] {
		if r.st.At == 0 && !r.st.Seen {
			fresh = append(fresh, r)
		}
	}
	return m.finish(m.judgeOn(fresh, key, waited{price, now, at}, now))
}

// judgePrice judges the alerts of key on a price that may have waited until
// now. The caller holds m.mu.
func (m *Manager) judgePrice(key string, p waited, now time.Time) []firing {
	return m.judgeOn(m.quotes[key], key, p, now)
}

func (m *Manager) judgeOn(list []*runner, key string, p waited, now time.Time) (fired []firing) {
	symbol := strings.TrimSuffix(key, allDay)
	opens := map[string]int64{}
	for _, r := range list {
		if !r.a.on(p.at.Unix()) || r.st.since.After(p.heard) { // made after it came
			continue
		}
		bar, ok := opens[r.series.Interval]
		if !ok {
			bar = barOpen(symbol, r.series.Interval, p.at.UnixMilli())
			opens[r.series.Interval] = bar
		}
		if h, ok := r.quote(p.price, bar, p.at.Unix()); ok {
			if now.Sub(p.at) > lateAfter*time.Second {
				h.due = p.at.Unix()
			}
			fired = append(fired, m.fire(r, h, now))
		}
		m.dirtyStates = true
	}
	return fired
}

// OnBars judges the alerts on the bars of series as the store has them now.
// closed is the open of the bar the feed last said was complete, Unix ms, or 0.
func (m *Manager) OnBars(ctx context.Context, series provider.Series, closed int64) []LogEntry {
	m.mu.Lock()
	needed := m.groups[series] != nil
	m.mu.Unlock()
	if !needed || m.bars == nil {
		return nil
	}
	lock := m.lockOf(series)
	lock.Lock()
	defer lock.Unlock()
	for range 4 { // again if the alerts changed meanwhile
		m.mu.Lock()
		g := m.groups[series]
		m.mu.Unlock()
		if g == nil {
			return nil
		}
		v := m.look(ctx, g, lock, closed)
		if ctx.Err() != nil {
			return nil
		}
		if m.divideBars(g, v) {
			continue
		}
		if entries, ok := m.judge(g, v); ok {
			return entries
		}
	}
	return nil
}

func (m *Manager) lockOf(series provider.Series) *seriesLock {
	m.seriesMu.Lock()
	defer m.seriesMu.Unlock()
	l := m.seriesOf[series]
	if l == nil {
		l = &seriesLock{}
		m.seriesOf[series] = l
	}
	return l
}

// look gathers the bars of g and runs its scripts on them.
func (m *Manager) look(ctx context.Context, g *group, lock *seriesLock, closed int64) *view {
	depth := g.depth
	list := m.bars.Cached(g.series.Symbol, g.series.Interval, depth)
	if g.anchor > 0 && len(list) > 0 && list[0].T > g.anchor {
		// Back to where the lines begin: they are straight in bars, not in time.
		density := provider.Density(g.series.Symbol, g.series.Interval)
		span := float64(m.now().UnixMilli() - g.anchor)
		most := maxDepth
		if g.all {
			density, most = min(density*1.3, 1), bars.MaxLimit
		}
		if want := min(int(span*density/float64(g.size()))+plainBars, most); want > depth {
			depth = want
			list = m.bars.Cached(g.series.Symbol, g.series.Interval, depth)
		}
	}
	untold := g.bought && slices.ContainsFunc(list, func(b provider.Bar) bool { return b.Buy < 0 })
	short := len(list) == 0 || untold || g.anchor > 0 && list[0].T > g.anchor && len(list) < depth
	if short && time.Since(lock.reloaded) > reloadGap {
		lock.reloaded = time.Now()
		res, err := m.bars.Fetch(ctx, bars.Query{Symbol: g.series.Symbol, Interval: g.series.Interval, Limit: depth})
		if err != nil && ctx.Err() == nil {
			log.Printf("alerts: bars %s %s: %v", g.series.Symbol, g.series.Interval, err)
		} else if len(res.Bars) > 0 {
			list, lock.whole = res.Bars, !res.More
		}
	}
	v := &view{bars: list, size: g.size(), whole: lock.whole && len(list) < depth}
	v.over(lock, g.series, closed, m.now().UnixMilli(), m.closes)
	v.axis = newAxis(list, g.size())
	if g.anchor > 0 {
		v.axis.open = lock.openingsOf(g.series.Symbol, g.series.Interval)
		v.axis.at(g.anchor) // counts the days here, and not where the lines are judged: prices wait there
	}
	if len(list) == 0 {
		return v
	}
	m.runAll(ctx, g, v)
	m.runLevels(ctx, g, v)
	m.runPrints(ctx, g, v)
	return v
}

func (g *group) size() int64 { return max(provider.IntervalMs(g.series.Interval), 1000) }

// over sets which of v's bars are complete. The newest is some time after its
// end, for its last prices are on their way: the source may change meanwhile,
// and the later of the two counts. When the next one has begun the source has
// passed on, but some go on changing the bar before for a while.
func (v *view) over(lock *seriesLock, series provider.Series, closed, now int64, bars closer) {
	n := len(v.bars)
	v.last = n - 1
	if n == 0 {
		return
	}
	newest := v.bars[n-1].T
	if lock.newest != newest {
		lock.newest, lock.end, lock.due, lock.over = newest, BarEnd(series.Symbol, series.Interval, newest), 0, false
		if lock.before = 0; n > 1 {
			lock.before = BarEnd(series.Symbol, series.Interval, v.bars[n-2].T)
		}
	}
	if !lock.over {
		size, _ := provider.SplitInterval(series.Interval)
		late := int64(5_000) // the last trades of a bar may still be on their way
		if iv, ok := market.ParseInterval(size); ok && !iv.Intraday() {
			late = 60_000
		}
		// A script asks the same: at the close it must find the bar complete.
		due, over := bars.Settled(series.Symbol, series.Interval, lock.end, now)
		lock.due = max(lock.due, lock.end+late, due)
		lock.over = closed >= newest || over && now >= lock.due
	}
	v.due, v.closed = lock.due, lock.over
	if v.closed {
		return
	}
	v.last = n - 2
	if final := bars.Final(series.Symbol, series.Interval, lock.before); n > 1 && now < final {
		v.last, v.due = n-3, min(v.due, final)
	}
}

// A closer knows when bars have their last prices: indicators.Engine.
type closer interface {
	Settled(symbol, interval string, end, now int64) (due int64, over bool)
	Final(symbol, interval string, end int64) int64
}

// onTime is a closer for whom they have them as they end.
type onTime struct{}

func (onTime) Settled(_, _ string, end, now int64) (int64, bool) { return end, now >= end }
func (onTime) Final(_, _ string, end int64) int64                { return end }

func (m *Manager) runAll(ctx context.Context, g *group, v *view) {
	if m.ind == nil {
		return
	}
	v.runs, v.errs = map[string]*indicators.RunResult{}, map[string]*Problem{}
	for key, j := range g.jobs {
		n := m.ind.LiveBars(j.req)
		list := v.bars[max(len(v.bars)-n, 0):]
		if j.series != g.series {
			list = m.bars.Cached(j.series.Symbol, j.series.Interval, n)
		}
		if len(list) == 0 {
			continue
		}
		res, _, serr, err := m.ind.RunLive(indicators.ForAlert(ctx), j.series, list, j.req)
		switch {
		case serr != nil:
			v.errs[key] = &Problem{Code: ErrScript, Message: cut(serr.Message, 500), Zh: cut(serr.Zh, 500)}
		case err != nil && ctx.Err() == nil:
			v.errs[key] = &Problem{Code: ErrNoIndicator, Message: cut(err.Error(), 500)}
		case res != nil:
			v.runs[key] = res
		}
	}
}

// judge judges g on v, unless the alerts were changed since v was made.
func (m *Manager) judge(g *group, v *view) (entries []LogEntry, ok bool) {
	now := m.now()
	m.mu.Lock()
	if m.groups[g.series] != g {
		m.mu.Unlock()
		return nil, false
	}
	var fired []firing
	for _, r := range g.runners {
		if !r.a.on(now.Unix()) || m.behind(r, v, now.Unix()) {
			continue
		}
		for _, h := range r.judge(v, now.Unix()) {
			fired = append(fired, m.fire(r, h, now))
		}
		m.failed(r, now)
	}
	g.due = 0
	if g.closes && len(v.bars) > 0 && !v.closed {
		g.due = v.due
	}
	if v.again > 0 && (g.due == 0 || v.again < g.due) {
		g.due = v.again
	}
	m.dirtyStates = true
	return m.finish(fired), true
}

// finish ends a round begun with m.mu held: it lets go of it, then tells of
// what fired.
func (m *Manager) finish(fired []firing) []LogEntry {
	stopped := false
	planned := false // what stopped is among what quotes and bars are judged for
	for i := range fired {
		stopped = stopped || !fired[i].alert.Enabled
		if _, ok := fired[i].alert.moment(); !ok && !fired[i].alert.Enabled {
			planned = true
		}
	}
	if planned {
		m.rebuild()
	}
	m.mu.Unlock()
	if len(fired) == 0 {
		return nil
	}
	m.saveSoon()
	cb := m.callbacks()
	entries := make([]LogEntry, len(fired))
	for i, f := range fired {
		entries[i] = f.entry
		if cb.OnFired != nil {
			cb.OnFired(f.entry, f.alert)
		}
	}
	for _, f := range fired {
		m.sendOut(f)
		if f.hook != nil {
			m.enqueue(*f.hook)
		}
	}
	if stopped {
		m.changed()
	}
	return entries
}
