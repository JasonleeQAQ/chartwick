package alerts

import (
	"cmp"
	"context"
	"slices"
	"time"

	"candle/market"

	"chartwick/internal/provider"
)

// Alerts that are judged on bars see a split in one of two ways. Most sources
// give all bars in the new shares from then on: the bar an alert saw last has
// another price than it had. Or the bars of before still have the old prices, and
// the first one after them is as far away as by a split; for a moment that is so
// everywhere, until the bars are read anew. Either is asked about as a price is,
// see split.go, before the bars are judged.

// turnedFor is how long after a split bars may still come at the prices before it.
const turnedFor = 2 * splitDays * 86_400

// far is whether from one price to the next is as far as by a split.
func far(a, b float64) bool { return a > 0 && b > 0 && max(a/b, b/a) >= leastSplit }

// stood is the last price r has judged and the open of its bar, 0 for none.
func (r *runner) stood() (price float64, bar int64) {
	st := r.st
	price, bar = st.Last, st.Bar
	if r.a.Trigger == TriggerBarClose {
		bar = st.Closed
	}
	for i := 0; price == 0 && i < len(st.Conds); i++ { // written by a version that did not keep it for these
		if c := &st.Conds[i]; c.Init && r.conds[i].left.Type == SrcPrice {
			price = c.L
		}
	}
	if !st.Seen || bar == 0 {
		return 0, 0
	}
	return price, bar
}

// leapt is where v has a price as far from the last one as after a split, among
// what the alerts of g have not seen, and since when (Unix seconds) that may be.
// The caller holds m.mu.
func (m *Manager) leaptBars(g *group, v *view, now time.Time) (from, to float64, since int64) {
	since = now.AddDate(0, 0, -splitDays).Unix()
	for _, r := range g.runners {
		was, at := r.stood()
		if was <= 0 || r.st.Done || !r.a.on(now.Unix()) || m.behind(r, v, now.Unix()) || !slices.ContainsFunc(r.conds, func(c condPlan) bool { return c.left.Type == SrcPrice }) {
			continue
		}
		i := lastAt(v.bars, at)
		if i < 0 {
			continue
		}
		since := min(since, at/1000)
		if sameBar(v.bars[i].T, at, r.size) {
			if c := v.bars[i].C; far(was, c) {
				return was, c, since
			} else {
				was = c
			}
		}
		for _, b := range v.bars[max(i+1, len(v.bars)-catchUp):] {
			if o := cmp.Or(b.O, b.C); far(was, o) {
				return was, o, since
			}
			was = b.C
		}
	}
	return 0, 0, 0
}

// divideBars asks whether a leap in the bars of g is a split and carries it out.
// It is whether it did: g and v are of before then.
func (m *Manager) divideBars(g *group, v *view) bool {
	symbol := g.series.Symbol
	if m.splits == nil || !market.IsUSStock(symbol) || len(v.bars) == 0 {
		return false
	}
	now := m.now()
	m.mu.Lock()
	m.newShares(g, v, now.Unix())
	from, to, since := m.leaptBars(g, v, now)
	if from == 0 || m.groups[g.series] != g {
		m.mu.Unlock()
		return false
	}
	q := m.askedSplit[symbol]
	mine := q == nil || q.over() && now.Sub(q.at) >= splitAsk
	if mine {
		q = &splitQuestion{at: now, done: make(chan struct{})}
		m.askedSplit[symbol] = q
	}
	m.mu.Unlock()
	if mine {
		defer close(q.done)
		ctx, cancel := context.WithTimeout(m.ctx, m.gapPatience)
		q.list = m.splits(ctx, symbol, now)
		cancel()
	} else {
		select {
		case <-q.done:
		case <-m.ctx.Done():
			return false
		}
	}
	for _, x := range q.list {
		if x.At > since && x.At <= now.Unix() && x.explains(from, to) {
			m.carryOut(symbol, x, to)
			return true
		}
	}
	return false
}

// newShares puts the bars that are still at the prices before a split of the last
// days at those after it, as the alerts of g are. The caller holds m.mu.
func (m *Manager) newShares(g *group, v *view, now int64) {
	list := []Split{}
	add := func(x Split) {
		if x.At > now-turnedFor && x.At <= now && !slices.Contains(list, x) {
			list = append(list, x)
		}
	}
	add(m.turned[g.series.Symbol])
	for _, r := range g.runners {
		if r.a.Split != nil {
			add(*r.a.Split)
		}
	}
	for _, x := range list {
		v.divide(g.series, x)
	}
}

func (v *view) divide(series provider.Series, x Split) {
	n := len(v.bars)
	after := n // the first bar that is not over before the split
	for after > 0 && BarEnd(series.Symbol, series.Interval, v.bars[after-1].T) > x.At*1000 {
		after--
	}
	f := x.Old / x.New
	old := after > 0 && after < n && x.explains(v.bars[after-1].C, v.bars[after].C)
	part := after < n && v.bars[after].T < x.At*1000 // it began before and goes on after it
	if !old && !part {
		return
	}
	v.bars = slices.Clone(v.bars)
	if old {
		for i := range v.bars[:after] {
			b := &v.bars[i]
			b.O, b.H, b.L, b.C = b.O*f, b.H*f, b.L*f, b.C*f
		}
	}
	if part {
		b := &v.bars[after]
		for _, p := range []*float64{&b.O, &b.H, &b.L} {
			if x.explains(*p, b.C) {
				*p *= f
			}
		}
	}
}

// behind is whether v knows nothing of a split yet that r's prices were turned
// for: all of it is at the prices before. The next look may.
func (m *Manager) behind(r *runner, v *view, now int64) bool {
	x := m.turned[r.symbol]
	if r.a.Split != nil && r.a.Split.At > x.At {
		x = *r.a.Split
	}
	was, _ := r.stood()
	return x.At > now-turnedFor && was > 0 && len(v.bars) > 0 && x.explains(v.bars[len(v.bars)-1].C, was)
}

// beforeSplit is whether every price there is on the day of a split is one of
// before, although a line r waits at was put at the new ones: the page does so
// from midnight on, and shares do not trade as new ones before the market opens.
// The caller holds m.mu.
func (m *Manager) beforeSplit(r *runner, now int64) bool {
	if !market.IsUSStock(r.symbol) || isAllDay(r.series) {
		return false
	}
	var marked int64
	for _, c := range r.a.Conditions {
		for _, o := range c.operands() {
			if o.Drawing != nil {
				marked = max(marked, o.Drawing.Marked)
			}
		}
	}
	if marked == 0 || marked > now || marked*1000 <= market.LastUSClose(now*1000) || m.turned[r.symbol].At >= marked-sameSplit {
		return false
	}
	open, _, ok := market.USSessionOf(now * 1000)
	return !ok || now*1000 < open
}
