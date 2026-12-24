package alerts

import (
	"fmt"
	"math"
	"slices"

	"chartwick/internal/indicators"
	"chartwick/internal/provider"
)

// A view is what the runners of a group are judged on.
type view struct {
	bars   []provider.Bar
	closed bool  // the newest bar is complete
	last   int   // the newest one that has its last prices, -1 for none
	due    int64 // when the next one will have them, Unix ms
	axis   axis
	runs   map[string]*indicators.RunResult
	errs   map[string]*Problem // of the runs that failed
	levels map[string]*levelRun
	prints map[string]*printRun
	whole  bool // there are no bars before these
	vwaps  map[vwapKey]*vwapRun
	again  int64 // when to look anew, though no bar has come: Unix ms
	size   int64 // of the bars, ms
}

// quoteView is a price as a bar.
func quoteView(price float64, bar int64) *view {
	return &view{bars: []provider.Bar{{T: bar, O: price, H: price, L: price, C: price}}}
}

// span is how far the price went since it was last looked at.
type span struct{ lo, hi float64 }

// A hit is one firing.
type hit struct {
	bar          provider.Bar
	value, level float64
	order        *indicators.OrderFill
	parts        []int   // of a position: which of its prices
	text         *string // what the script says itself
	plots        []indicators.PlotResult
	at           int
	event        *Happening
	due          int64 // when it was, Unix seconds, if it is told of late
	figure       *toldFigure
}

// secondsAt is the last of times at or before t (Unix ms), -1 for none.
func secondsAt(times []int64, t int64) int {
	i, found := slices.BinarySearch(times, t/1000)
	if !found {
		i--
	}
	return i
}

func findPlot(res *indicators.RunResult, o *Operand) *indicators.PlotResult {
	var byTitle, byIndex *indicators.PlotResult
	for i := range res.Plots {
		p := &res.Plots[i]
		if p.Index == o.Plot {
			byIndex = p
		}
		if p.Title == o.PlotTitle && (byTitle == nil || p.Index == o.Plot) {
			byTitle = p
		}
	}
	if o.PlotTitle != "" && byTitle != nil {
		return byTitle
	}
	return byIndex
}

func findCond(res *indicators.RunResult, o *Operand) int {
	titles := make([]string, len(res.AlertConditions))
	for i, c := range res.AlertConditions {
		titles[i] = c.Title
	}
	return pick(titles, o.Plot, o.PlotTitle)
}

// at is what s is on bar i of v: the lower and the upper bound of a drawing
// with two sides, the same twice for everything else.
func (s *source) at(v *view, i int) (lo, hi float64) {
	one := math.NaN()
	switch s.Type {
	case SrcValue:
		one = *s.Value
	case SrcPrice:
		b := v.bars[i]
		switch s.Field {
		case "open":
			one = b.O
		case "high":
			one = b.H
		case "low":
			one = b.L
		default:
			one = b.C
		}
	case SrcLevel:
		one = s.level(v, i)
	case SrcFootprint:
		one = s.printAt(v, i)
	case SrcDrawing:
		if s.Drawing.Shape == ShapeVWAP {
			return v.vwapAt(s.Drawing, i)
		}
		return s.Drawing.bounds(v.axis, v.bars[i].T)
	case SrcPlot:
		res := v.runs[s.run]
		if res == nil {
			break
		}
		if p := findPlot(res, s.Operand); p != nil {
			if j := secondsAt(res.T, v.bars[i].T); j >= 0 && j < len(p.Values) {
				one = p.Values[j]
			}
		}
	}
	return one, one
}

func (c *condPlan) sample(v *view, i int, went span) sample {
	x, _ := c.left.at(v, i)
	s := sample{c: x, lo: x, hi: x, base: math.NaN(), top: math.NaN()}
	if c.left.Type == SrcPrice && c.left.Field == "" {
		s.lo, s.hi = min(went.lo, x), max(went.hi, x)
	}
	s.r, s.r2 = c.right.at(v, i)
	if c.right2 != nil {
		s.r2, _ = c.right2.at(v, i)
		if s.r2 < s.r {
			s.r, s.r2 = s.r2, s.r
		}
	}
	if c.bars > 0 {
		for k := max(i-c.bars, 0); k < i; k++ {
			w, _ := c.left.at(v, k)
			switch {
			case !finite(w):
			case !finite(s.base):
				s.base, s.top = w, w
			case c.op == OpMovingUp || c.op == OpMovingUpPct || c.op == OpMovingPct:
				s.base, s.top = min(s.base, w), max(s.top, w)
			default:
				s.base = max(s.base, w)
			}
		}
	}
	return s
}

// step judges all conditions on bar i and is whether they hold together. Of
// several, a moment such as a crossing counts for the rest of its bar.
func (r *runner) step(v *view, i int, went span) bool {
	bar := v.bars[i].T
	all := true
	for k := range r.conds {
		c, st := &r.conds[k], &r.st.Conds[k]
		holds := false
		if c.plan != nil {
			holds = st.cross(c.sample(v, i, went), c.plan)
		} else if c.left.Type == SrcFootprint && c.op == OpFires {
			n, _ := c.left.at(v, i)
			holds = st.more(n, bar)
		} else if c.op == OpFires {
			if res := v.runs[c.left.run]; res != nil && res.Alerts != nil {
				if n := findCond(res, c.left.Operand); n >= 0 {
					j, on := secondsAt(res.T, bar), res.Alerts.Conds[n]
					holds = j >= 0 && j < len(on) && on[j] == 1
				}
			}
		} else {
			s := c.sample(v, i, went)
			if c.follows() {
				st.follow(c, v, i, &s)
			}
			holds = st.holds(c.op, s)
		}
		if c.event && len(r.conds) > 1 {
			if holds {
				st.Bar = bar
			}
			holds = st.Bar != 0 && sameBar(st.Bar, bar, r.size)
		}
		all = all && holds
	}
	return all
}

// lets is whether the trigger lets the alert fire on a bar when its
// conditions hold, at now (Unix seconds). A state that goes on fires "every
// time" only when it begins, and again after each cooldown.
func (r *runner) lets(holds bool, bar, now int64) bool {
	st := r.st
	was := st.Was
	st.Was = holds && !r.events
	if !holds || st.Done {
		return false
	}
	if r.tooSoon(now) {
		st.Was = false
		return false
	}
	if r.conds[0].plan != nil {
		return r.letsPlan(bar, now)
	}
	unheard := r.unheard()
	if unheard && st.Unheard {
		return false
	}
	switch r.a.Trigger {
	case TriggerPerBar:
		if st.FiredBar != 0 && sameBar(st.FiredBar, bar, r.size) {
			return false
		}
	case TriggerPerMinute:
		if now-st.FiredAt < 60 {
			return false
		}
	case TriggerEvery:
		if cool := int64(r.a.CooldownSec); cool > 0 && now-st.FiredAt < cool || cool == 0 && was {
			return false
		}
	}
	st.FiredAt, st.FiredBar = now, bar
	st.Done, st.Unheard = r.a.Trigger == TriggerOnce && !unheard, unheard
	for k := range st.Conds {
		st.Conds[k].Bar = 0
	}
	return true
}

func (r *runner) hit(v *view, i int) hit {
	c := &r.conds[0]
	h := hit{bar: v.bars[i], value: math.NaN(), level: math.NaN(), at: -1}
	if c.plan != nil {
		h.value, _ = c.left.at(v, i)
		for k, p := range c.plan {
			if r.st.Conds[0].now&(1<<k) != 0 {
				h.level, h.parts = p.P, append(h.parts, k)
			}
		}
	} else if c.op != OpFires {
		h.value, _ = c.left.at(v, i)
		lo, hi := c.right.at(v, i)
		if c.right2 != nil {
			hi, _ = c.right2.at(v, i)
		}
		if c.follows() {
			lo, hi = r.st.Conds[0].R, r.st.Conds[0].R2
		}
		// Of a channel, the bound it is nearer to.
		if h.level = lo; math.Abs(h.value-hi) < math.Abs(h.value-lo) {
			h.level = hi
		}
	}
	r.addPlots(&h, v)
	return h
}

// addPlots gives h the plots of the alert's first script, for placeholders.
func (r *runner) addPlots(h *hit, v *view) {
	for _, c := range r.conds {
		for _, s := range []*source{c.left, c.right, c.right2} {
			if s == nil || v.runs[s.run] == nil {
				continue
			}
			res := v.runs[s.run]
			h.plots, h.at = res.Plots, secondsAt(res.T, h.bar.T)
			if s.Type == SrcCondition && r.a.Message == "" {
				if n := findCond(res, s.Operand); n >= 0 && res.AlertConditions[n].Message != "" {
					h.text = &res.AlertConditions[n].Message
				}
			}
			return
		}
	}
}

// quote judges a price. The same one again says nothing new: sources repeat
// it all night.
func (r *runner) quote(price float64, bar, now int64) (hit, bool) {
	st := r.st
	st.fed, st.At = true, now
	minute := now / 60 * 60_000
	st.meet(price, minute)
	if st.Bar != minute {
		st.Bar, st.High, st.Low = minute, price, price
	} else {
		st.High, st.Low = max(st.High, price), min(st.Low, price)
	}
	if st.Done || st.Seen && st.Last == price {
		return hit{}, false
	}
	v := quoteView(price, bar)
	holds := r.step(v, 0, span{price, price})
	st.Seen, st.Last = true, price
	if !r.lets(holds, bar, now) {
		return hit{}, false
	}
	r.told(minute)
	return r.hit(v, 0), true
}

// judge takes the runner over the bars that are new since the last time.
// After a gap it may find several reasons to fire; one firing tells of them.
func (r *runner) judge(v *view, now int64) []hit {
	st, n := r.st, len(v.bars)
	st.fed, st.problem = true, r.trouble(v)
	r.where(v)
	if n == 0 || st.Done || st.problem != nil && st.problem.Code != ErrDrawingEnded {
		return nil
	}
	switch r.conds[0].left.Type {
	case SrcAlert:
		return r.calls(v, now)
	case SrcOrder:
		return r.orders(v)
	}

	if r.a.Trigger == TriggerBarClose {
		last := v.last
		for last >= 0 && r.awaits(v, last, now*1000) {
			last--
			v.again = now*1000 + printAgain.Milliseconds()
		}
		if last < 0 {
			return nil
		}
		first := last // what is over when the alert begins is only to compare with
		if st.Closed != 0 {
			first = r.after(v.bars, st.Closed)
		}
		var out []hit
		for i := max(first, last-catchUp); i <= last; i++ {
			b := v.bars[i]
			holds := r.step(v, i, span{b.C, b.C})
			if st.Closed != 0 && !r.early(b) && r.lets(holds, b.T, now) {
				out = r.add(out, r.hit(v, i))
			}
			st.Closed, st.Seen, st.Last = b.T, true, b.C
		}
		return out
	}

	first, newest := n-1, v.bars[n-1]
	if st.Seen {
		if newest.T < st.Bar && !sameBar(newest.T, st.Bar, r.size) {
			return nil // older than what is known
		}
		if sameBar(newest.T, st.Bar, r.size) && newest.H == st.High && newest.L == st.Low && newest.C == st.Last && newest.V == st.Vol {
			return nil
		}
		first = max(min(r.after(v.bars, st.Bar)-1, n-1), n-catchUp, 0)
	}
	var out []hit
	for i := first; i < n && !st.Done; i++ {
		b := v.bars[i]
		went := span{min(b.L, b.O, b.C), max(b.H, b.O, b.C)}
		if st.Seen && sameBar(b.T, st.Bar, r.size) {
			// Only highs and lows made since then are news.
			went = span{b.C, b.C}
			if b.H > st.High {
				went.hi = max(b.H, b.C)
			}
			if b.L < st.Low {
				went.lo = min(b.L, b.C)
			}
		}
		holds := r.step(v, i, went)
		st.Seen, st.Bar, st.High, st.Low, st.Last, st.Vol = true, b.T, b.H, b.L, b.C, b.V
		if !r.early(b) && r.lets(holds, b.T, now) {
			out = r.add(out, r.hit(v, i))
		}
	}
	return out
}

// add is out with h: of a position the last maxEvents are told, of others the
// last.
func (r *runner) add(out []hit, h hit) []hit {
	if r.conds[0].plan != nil {
		out = append(out, h)
		return out[max(len(out)-maxEvents, 0):]
	}
	return []hit{h}
}

// early is whether b was over before the alert was switched on.
func (r *runner) early(b provider.Bar) bool { return b.T+r.size <= r.a.ArmedAt*1000 }

// after is the index of the first bar that is later than the one opening at t.
func (r *runner) after(bars []provider.Bar, t int64) int {
	i := lastAt(bars, t) + 1
	for i < len(bars) && sameBar(bars[i].T, t, r.size) {
		i++
	}
	return i
}

// trouble is what keeps r from being judged on v.
func (r *runner) trouble(v *view) *Problem {
	if len(v.bars) == 0 {
		return nil
	}
	newest := v.bars[len(v.bars)-1].T
	for _, c := range r.conds {
		for _, s := range []*source{c.left, c.right, c.right2} {
			if s == nil {
				continue
			}
			if p := s.levelTrouble(v); p != nil {
				return p
			}
			if p := s.printTrouble(v); p != nil {
				return p
			}
			if s.Type == SrcLevel || s.Type == SrcFootprint {
				continue
			}
			if p := v.errs[s.run]; p != nil && s.run != "" {
				return p
			}
			if s.Drawing != nil && s.Drawing.Shape == ShapeVWAP {
				if p := v.vwapTrouble(s.Drawing); p != nil {
					return p
				}
				continue
			}
			if s.Drawing != nil && s.Drawing.over(newest) {
				return &Problem{Code: ErrDrawingEnded, Message: "the drawing ends before now: extend it to the right or move its end", Zh: "画线在现在之前就结束了：请向右延长，或移动它的终点"}
			}
			res := v.runs[s.run]
			if s.run == "" {
				continue
			}
			if res == nil {
				return &Problem{Code: ErrNoData, Message: "no bars", Zh: "没有 K 线"}
			}
			if s.Type == SrcPlot && findPlot(res, s.Operand) == nil || s.Type == SrcCondition && findCond(res, s.Operand) < 0 {
				return &Problem{Code: ErrNoPlot, Message: fmt.Sprintf("the script has no %q any more", s.PlotTitle)}
			}
		}
	}
	return nil
}

// maxEvents is how many calls, orders or prices of a position are passed on at
// once: more come only from a script gone wild or after a long gap.
const maxEvents = 10

// alwaysGap is the least time between two firings of alert.freq_all on a bar.
const alwaysGap = 12

// calls passes on the alert() calls made since the last time: of each call in
// the script one a bar, and with alert.freq_all again as the price changes.
func (r *runner) calls(v *view, now int64) []hit {
	st, n := r.st, len(v.bars)
	newest := v.bars[n-1]
	res := v.runs[r.conds[0].left.run]
	var list []indicators.AlertCall
	if res.Alerts != nil {
		list = res.Alerts.Calls
	}
	first := !st.Seen
	if first {
		st.Seen, st.SaidT = true, newest.T
	}
	again := !first && now-st.FiredAt >= alwaysGap &&
		!(newest.T == st.Bar && newest.H == st.High && newest.L == st.Low && newest.C == st.Last)
	st.Bar, st.High, st.Low, st.Last = newest.T, newest.H, newest.L, newest.C
	var out []hit
	count := map[said]int{}
	for i := range list {
		c := &list[i]
		if c.T < st.SaidT {
			continue
		}
		k := said{T: c.T, Key: fmt.Sprintf("line %d", c.Line)}
		count[k]++
		k.Key += fmt.Sprintf("|%d", count[k])
		at := lastAt(v.bars, c.T)
		before := first && (at < n-1 || v.closed) || at >= 0 && r.early(v.bars[at])
		if slices.Contains(st.Said, k) {
			if !c.Always || at < n-1 || !again {
				continue
			}
		} else if !before && at > v.last && (c.CloseOnly || at < n-1) {
			continue // the bar may still change its mind
		} else {
			st.Said = append(st.Said, k)
		}
		if at < 0 || before {
			continue // the bar was over when the alert began
		}
		h := hit{bar: v.bars[at], value: math.NaN(), level: math.NaN(), text: &c.Message}
		r.addPlots(&h, v)
		out = append(out, h)
	}
	r.forget(v)
	if len(out) > 0 {
		st.FiredAt = now
	}
	return out[max(len(out)-maxEvents, 0):]
}

// forget lets go of what was said on bars that are over. The one before the
// newest may still get its last word.
func (r *runner) forget(v *view) {
	st := r.st
	if n := len(v.bars); n > 1 {
		st.SaidT = max(st.SaidT, v.bars[n-2].T)
	}
	st.Said = slices.DeleteFunc(st.Said, func(k said) bool { return k.T < st.SaidT })
}

// orders passes on the orders filled since the last time. On the newest bar
// they may come and go with the price: each is told of once.
func (r *runner) orders(v *view) []hit {
	st, n := r.st, len(v.bars)
	res := v.runs[r.conds[0].left.run]
	var list []indicators.OrderFill
	if res.Alerts != nil {
		list = res.Alerts.Fills
	}
	first := !st.Seen
	if first {
		st.Seen, st.SaidT = true, v.bars[n-1].T
	}
	var out []hit
	count := map[string]int{}
	for i := range list {
		f := &list[i]
		if f.T < st.SaidT {
			continue
		}
		key := f.Action + "|" + f.ID
		same := fmt.Sprintf("%d|%s", f.T, key)
		count[same]++
		k := said{T: f.T, Key: fmt.Sprintf("%s|%d", key, count[same])}
		at := lastAt(v.bars, f.T)
		if slices.Contains(st.Said, k) || !first && v.last < n-2 && at > v.last {
			continue // told already, or ordered at a close that may still change
		}
		st.Said = append(st.Said, k)
		if first || at < 0 {
			continue
		}
		h := hit{bar: v.bars[at], value: f.Contracts, level: f.Price, order: f}
		if res.Alerts.OrderMessage != "" {
			h.text = &res.Alerts.OrderMessage
		}
		r.addPlots(&h, v)
		out = append(out, h)
	}
	r.forget(v)
	return out[max(len(out)-maxEvents, 0):]
}
