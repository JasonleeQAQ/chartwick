package alerts

import (
	"context"
	"log"
	"slices"
	"strings"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// Prices may stop for a while: the program is started anew, a source fails, the
// line is down. A level that was touched meanwhile and left again is in the
// bars of those minutes and nowhere else. So the first prices after a gap wait
// until the alerts on their symbol have seen them, but not for long: then they
// are judged as they came, and the minutes when they are there. How an alert
// stood before the gap is kept until then, also on the disk.

const (
	priceGap    = 3 * time.Minute  // silence that is looked into
	gapPatience = 20 * time.Second // how long prices wait for the bars, and one look for an answer
	gapRetry    = 3 * time.Second
	gapAgain    = time.Minute // after a look that failed, once
	gapsAtOnce  = 4
	gapBars     = 5000 // three days of a market that never closes
)

// A gap is what an alert has not seen yet: the minutes from the last price
// before it, and of the one prices came again in what lies beyond them.
type gap struct {
	From  runState `json:"from"`  // how the alert stood before
	Until int64    `json:"until"` // the minute prices came again in, Unix ms
	First float64  `json:"first"` // of them
	Low   float64  `json:"l"`     // of that minute
	High  float64  `json:"h"`
	Shut  bool     `json:"shut,omitempty"` // it fired in that minute, which is enough of it
	Told  uint8    `json:"told,omitempty"` // of several prices: what was told of since, as bits
	More  uint32   `json:"more,omitempty"` // those of them for which that has no room

	first bool // the newest price is the first one
}

func (g *gap) told() uint32 { return uint32(g.Told) | g.More }

// gapBefore is whether price must wait: prices of key were missing before it,
// and the minutes between are being looked at. The caller holds m.mu.
func (m *Manager) gapBefore(key string, p waited) bool {
	w := m.filling[key]
	if w != nil && w.held {
		w.add(p)
		m.dirtyStates = true
		return true
	}
	if m.filling == nil || m.bars == nil || m.ctx.Err() != nil {
		return false
	}
	now := p.at.Unix()
	since, owed := now, false
	for _, r := range m.quotes[key] {
		if r.a.on(now) && r.st.At > 0 && !r.st.Done {
			since, owed = min(since, r.st.At), owed || len(r.st.Gaps) > 0
		}
	}
	leap := m.jumped(key, p)
	missing := now-since >= int64(priceGap/time.Second) && p.at.Sub(m.filled[key]) >= priceGap || leap
	if missing {
		m.filled[key] = p.at
	}
	if w != nil && leap {
		w.held = true
		w.add(p)
		m.dirtyStates = true
		select {
		case w.wake <- struct{}{}:
		default:
		}
		return true
	}
	if w != nil { // those of an earlier gap are still looked for: no price waits twice for that
		if missing {
			m.openGap(key, p.at)
		}
		return false
	}
	if !missing && !owed {
		return false
	}
	w = newWaiting(missing)
	if missing {
		w.add(p)
		m.dirtyStates = true
	}
	m.filling[key] = w
	m.wg.Go(func() { m.fillGap(key) })
	return missing
}

// openGap notes for the alerts of key that they have not seen the minutes
// before now. The caller holds m.mu.
func (m *Manager) openGap(key string, now time.Time) {
	for _, r := range m.quotes[key] {
		if r.a.on(now.Unix()) && r.st.At > 0 && !r.st.Done && now.Unix()-r.st.At >= int64(priceGap/time.Second) {
			r.st.Gaps = append(r.st.Gaps, &gap{From: r.st.clone(), Until: now.Unix() / 60 * 60_000})
		}
	}
	m.dirtyStates = true
}

// fillGap has the alerts of key look at the minutes they have not seen, twice
// if need be, until none is left.
func (m *Manager) fillGap(key string) {
	symbol := strings.TrimSuffix(key, allDay)
	for failed, looked := false, false; ; {
		m.divide(key)
		m.mu.Lock()
		w := m.filling[key]
		looked = looked && !w.held // prices that wait do not wait for the next look as well
		since, asked, left := m.unseen(key)
		if !left {
			delete(m.filling, key)
			m.mu.Unlock()
			return
		}
		m.mu.Unlock()
		if looked { // it failed, or the clock was set back and is before the end of a gap
			looked = false
			select {
			case <-time.After(m.gapAgain):
				continue
			case <-w.wake:
				continue
			case <-m.ctx.Done():
				return
			}
		}
		looked = true
		list, err := m.minutesInTime(key, since)
		if m.ctx.Err() != nil {
			return // looked into after the next start
		}
		if err == nil {
			m.seeMinutes(key, list, asked)
			failed = false
			continue
		}
		m.release(key)
		then := "looked at once more"
		if failed {
			then = "given up"
		}
		log.Printf("warn alerts: what %s did since %s is not known, %s: %v", symbol, time.Unix(since, 0).UTC().Format(time.RFC3339), then, err)
		if failed {
			m.giveUp(key, asked)
		}
		failed = !failed
	}
}

// unseen is from when on (Unix seconds) alerts of key have minutes to look at,
// as of now, and whether they have any. The caller holds m.mu.
func (m *Manager) unseen(key string) (since int64, now time.Time, left bool) {
	now = m.now()
	since, left = now.Unix(), m.filling[key].held
	for _, r := range m.quotes[key] {
		if left && r.st.At > 0 && !r.st.Done {
			since = min(since, r.st.At)
		}
	}
	for _, r := range m.quotes[key] {
		for _, g := range r.st.Gaps {
			since, left = min(since, g.From.At), true
		}
	}
	return since, now, left
}

// minutesInTime is minutesSince, and lets the prices that wait go when it takes
// too long, if only for the others that are asked for before.
func (m *Manager) minutesInTime(key string, since int64) (list []provider.Bar, err error) {
	done := make(chan struct{})
	m.wg.Go(func() {
		defer close(done)
		symbol := strings.TrimSuffix(key, allDay)
		list, err = m.minutesSince(symbol, symbol != key, since)
	})
	patience := time.NewTimer(m.gapPatience)
	defer patience.Stop()
	select {
	case <-done:
		return list, err
	case <-m.ctx.Done():
	case <-patience.C:
		m.release(key)
	}
	<-done
	return list, err
}

// release has the prices that wait judged without the minutes before them.
func (m *Manager) release(key string) {
	m.mu.Lock()
	w := m.filling[key]
	if !w.held || m.ctx.Err() != nil || m.jumped(key, w.prices[0]) { // that is asked about first
		m.mu.Unlock()
		return
	}
	m.openGap(key, w.prices[0].at)
	m.finish(m.letGo(key, w))
}

// seeMinutes judges the alerts of key on list, the minutes as they were asked
// for at a time, and on the prices that wait for them.
func (m *Manager) seeMinutes(key string, list []provider.Bar, asked time.Time) {
	m.mu.Lock()
	if w := m.filling[key]; w.held && m.jumped(key, w.prices[0]) {
		m.mu.Unlock() // it came while the minutes did: that is asked about first
		return
	}
	now := m.now()
	var fired []firing
	tell := func(r *runner, hits []hit) {
		for _, h := range hits {
			if at := h.bar.T/1000 + 60; now.Unix()-at > lateAfter {
				h.due = h.bar.T / 1000
			}
			fired = append(fired, m.fire(r, h, now))
		}
	}
	if w := m.filling[key]; w.held {
		until := w.prices[0].at.Unix() / 60 * 60_000
		for _, r := range m.quotes[key] {
			if !r.a.on(now.Unix()) || r.st.At == 0 || r.st.Done {
				continue
			}
			hits := r.missed(before(list, until), now.Unix())
			tell(r, hits)
			if len(hits) == 0 || r.conds[0].plan != nil { // else that tells of the gap
				g := &gap{From: r.st.clone(), Until: until}
				g.From.At = max(g.From.At, until/1000)
				r.st.Gaps = append(r.st.Gaps, g)
			}
		}
		fired = append(fired, m.letGo(key, w)...)
	}
	for _, r := range m.quotes[key] {
		if r.a.on(now.Unix()) {
			tell(r, r.late(list, asked.Unix(), now.Unix()))
		}
	}
	m.closeGaps(key, asked)
	m.finish(fired)
}

// giveUp is the end of looking for the minutes missing at a time.
func (m *Manager) giveUp(key string, asked time.Time) {
	m.mu.Lock()
	m.closeGaps(key, asked)
	m.mu.Unlock()
}

// closeGaps drops the gaps of key that were there at a time. The caller holds m.mu.
func (m *Manager) closeGaps(key string, asked time.Time) {
	for _, r := range m.quotes[key] {
		r.st.Gaps = slices.DeleteFunc(r.st.Gaps, func(g *gap) bool { return r.st.Done || g.Until <= asked.UnixMilli() })
	}
	m.dirtyStates = true
}

// before is the minutes of list that open before until.
func before(list []provider.Bar, until int64) []provider.Bar {
	n := slices.IndexFunc(list, func(b provider.Bar) bool { return b.T >= until })
	if n < 0 {
		return list
	}
	return list[:n]
}

// minutesSince are the minutes of a symbol from the one a time lies in on. The
// time for it begins when it is its turn.
func (m *Manager) minutesSince(symbol string, allDay bool, since int64) ([]provider.Bar, error) {
	session := ""
	if allDay {
		session = provider.SessionETH
	}
	series, err := provider.ResolveSeries(m.mapper, symbol, "1m", session)
	if err != nil {
		return nil, err
	}
	select {
	case m.gaps <- struct{}{}:
		defer func() { <-m.gaps }()
	case <-m.ctx.Done():
		return nil, m.ctx.Err()
	}
	ctx, cancel := context.WithTimeout(m.ctx, m.gapPatience)
	defer cancel()
	for { // after a start the network may take a moment
		res, err := m.bars.Fetch(ctx, bars.Query{Symbol: series.Symbol, Interval: series.Interval, From: since / 60 * 60_000, Limit: gapBars})
		if err == nil {
			return res.Bars, nil
		}
		select {
		case <-time.After(gapRetry):
		case <-ctx.Done():
			return nil, err
		}
	}
}

// missed judges r on the minutes of list that it saw no price of. Of the one in
// which the prices stopped only what goes beyond them is news, and none of it
// if the alert has fired in it or was switched on in it.
func (r *runner) missed(list []provider.Bar, now int64) (out []hit) {
	st := r.st
	v := &view{bars: list, size: 60_000}
	for i, b := range list {
		if st.Done || b.T+60_000 <= st.At*1000 || b.T < r.a.ArmedAt*1000 || b.T <= st.FiredAt*1000 && st.FiredAt*1000 < b.T+60_000 {
			continue
		}
		went := span{min(b.L, b.O, b.C), max(b.H, b.O, b.C)}
		if b.T <= st.At*1000 {
			went = span{b.C, b.C}
			if b.H > st.High {
				went.hi = max(b.H, b.C)
			}
			if b.L < st.Low {
				went.lo = min(b.L, b.C)
			}
		}
		holds := r.step(v, i, went)
		if r.lets(holds, barOpen(r.symbol, r.series.Interval, b.T), now) {
			out = r.add(out, r.hit(v, i))
		}
		st.Seen, st.Last = true, b.C
	}
	return out
}

// late judges r on its gaps that were there when list was asked for, each from
// where r stood before it: the prices since then were judged already.
func (r *runner) late(list []provider.Bar, asked, now int64) (out []hit) {
	for _, g := range r.st.Gaps {
		if g.Until > asked*1000 || r.st.Done {
			continue
		}
		old := *r
		old.st = &g.From
		old.st.rest(r.st)
		hits := old.missed(before(list, g.Until), now)
		i := slices.IndexFunc(list, func(b provider.Bar) bool { return b.T == g.Until })
		if i >= 0 && g.First > 0 && !g.Shut && (len(hits) == 0 || r.conds[0].plan != nil) {
			b := list[i]
			b.C = g.First // where it began to be seen
			old.st.At, old.st.Low, old.st.High = g.Until/1000, g.Low, g.High
			hits = append(hits, old.missed([]provider.Bar{b}, now)...)
		}
		if plan := r.conds[0].plan; plan != nil { // what was told of since is left out
			for i := range hits {
				h := &hits[i]
				if h.parts = slices.DeleteFunc(h.parts, func(k int) bool { return g.told()&(1<<k) != 0 }); len(h.parts) > 0 {
					h.level = plan[h.parts[len(h.parts)-1]].P
				}
			}
			hits = slices.DeleteFunc(hits, func(h hit) bool { return len(h.parts) == 0 })
		}
		if len(hits) == 0 {
			continue
		}
		r.st.rest(old.st)
		r.st.Done = old.st.Done
		if r.conds[0].plan != nil {
			r.st.Conds[0].Told = old.st.Conds[0].Told | g.Told
		}
		out = append(out, hits...)
	}
	return out
}

// clone is a copy of st that shares nothing with it, without its gaps.
func (st *runState) clone() runState {
	c := *st
	c.Gaps, c.Conds = nil, slices.Clone(st.Conds)
	for i := range c.Conds {
		c.Conds[i].Each = slices.Clone(c.Conds[i].Each)
	}
	return c
}

// rest has st keep still for as long as o does after it fired.
func (st *runState) rest(o *runState) {
	st.FiredAt, st.FiredBar = max(st.FiredAt, o.FiredAt), max(st.FiredBar, o.FiredBar)
	st.Unheard, st.Hooked = st.Unheard || o.Unheard, st.Hooked || o.Hooked
	for i := range min(len(st.Conds), len(o.Conds)) {
		each, other := st.Conds[i].Each, o.Conds[i].Each
		for k := range min(len(each), len(other)) {
			each[k].At, each[k].Bar = max(each[k].At, other[k].At), max(each[k].Bar, other[k].Bar)
		}
	}
}

// meet notes a price of a minute for the gaps it ended.
func (st *runState) meet(price float64, minute int64) {
	for _, g := range st.Gaps {
		if g.first = g.First == 0; g.first {
			g.First, g.Low, g.High = price, price, price
		} else if g.Until == minute {
			g.Low, g.High = min(g.Low, price), max(g.High, price)
		}
	}
}

// told notes that r fired on a price of a minute. The first one after a gap
// tells of what became of it.
func (r *runner) told(minute int64) {
	plan := r.conds[0].plan != nil
	r.st.Gaps = slices.DeleteFunc(r.st.Gaps, func(g *gap) bool {
		g.Shut = g.Shut || g.Until == minute
		if plan && (g.first || r.a.Trigger == TriggerOnce) {
			now := r.st.Conds[0].now
			g.Told, g.More = g.Told|uint8(now), g.More|now&^0xff
		}
		return !plan && g.first
	})
}
