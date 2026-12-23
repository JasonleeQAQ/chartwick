package hub

import (
	"context"
	"encoding/json"
	"log"
	"strconv"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/indicators"
)

// restAfterRuns is how many times as long as its last round took a feed's
// indicators rest: a page full of heavy scripts gets fewer updates instead of
// all of the processor.
const restAfterRuns = 4

// coldRetry is the least time between two loads of bars for indicators.
const coldRetry = 30 * time.Second

func (h *Hub) runIndicatorWorker(ctx context.Context, cf *chartFeed) {
	h.runWorker(ctx, cf.indWake, func() { h.recomputeIndicators(ctx, cf) })
}

// runAlertWorker judges the feed's alerts, whatever the scripts of the pages
// take meanwhile.
func (h *Hub) runAlertWorker(ctx context.Context, cf *chartFeed) {
	h.runWorker(ctx, cf.alertWake, func() {
		if !cf.fresh.Load() {
			return
		}
		var closed int64
		cf.lastBarMu.Lock()
		if cf.lastClosed {
			closed = cf.lastBar.T
		}
		cf.lastBarMu.Unlock()
		h.alerts.OnBars(ctx, cf.series, closed)
	})
}

// runWorker calls work after each wake, with a rest in between.
func (h *Hub) runWorker(ctx context.Context, wake <-chan struct{}, work func()) {
	var lastRun time.Time
	var took time.Duration
	for {
		select {
		case <-ctx.Done():
			return
		case <-wake:
		}
		// Coalesce rapid live ticks.
		if wait := max(h.indThrottle, restAfterRuns*took) - time.Since(lastRun); wait > 0 {
			timer := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
			// Drain any wake that arrived while waiting.
			select {
			case <-wake:
			default:
			}
		}
		start := time.Now()
		work()
		lastRun, took = time.Now(), time.Since(start)
	}
}

// A target is an indicator of a chart of a client.
type target struct {
	c     *client
	chart string
	sub   *indicatorSub
}

// recomputeIndicators runs each distinct indicator of the feed's charts once
// on the newest bars and sends every chart what it lacks.
func (h *Hub) recomputeIndicators(ctx context.Context, cf *chartFeed) {
	type job struct {
		req     indicators.RunRequest
		targets []target
	}
	jobs := map[string]*job{}
	var order []*job
	most := 0
	add := func(t target) {
		s := t.sub
		req := indicators.RunRequest{
			ID: s.ID, Source: s.Source, Inputs: s.Inputs, Limit: s.Limit, From: s.From, Theme: s.Theme, Strategy: s.Strategy,
			Sources: s.Sources, CalcTF: s.CalcTF, WaitClose: s.WaitClose, VisibleFrom: s.VisibleFrom, VisibleTo: s.VisibleTo,
		}
		spec, _ := json.Marshal(req)
		j := jobs[string(spec)]
		if j == nil {
			j = &job{req: req}
			jobs[string(spec)] = j
			order = append(order, j)
			most = max(most, h.ind.LiveBars(req))
		}
		j.targets = append(j.targets, t)
	}
	h.mu.Lock()
	for c, ids := range cf.clients {
		c.mu.Lock()
		for id := range ids {
			if ch := c.charts[id]; ch != nil {
				for _, s := range ch.subs {
					add(target{c, id, s})
				}
			}
		}
		c.mu.Unlock()
	}
	h.mu.Unlock()
	if len(order) == 0 || h.bars == nil {
		return
	}

	barList := h.bars.Cached(cf.series.Symbol, cf.series.Interval, most)
	if len(barList) == 0 && time.Since(cf.loadedAt) > coldRetry {
		// The page did not load the bars, or they had to leave the cache.
		cf.loadedAt = time.Now()
		if _, _, err := h.bars.Get(ctx, cf.series.Symbol, cf.series.Interval, 0, min(most, bars.DefaultLimit)); err != nil && ctx.Err() == nil {
			log.Printf("ws indicator bars %s %s: %v", cf.series.Symbol, cf.series.Interval, err)
		}
		barList = h.bars.Cached(cf.series.Symbol, cf.series.Interval, most)
	}
	for _, j := range order {
		if ctx.Err() != nil {
			return
		}
		list := barList[max(len(barList)-h.ind.LiveBars(j.req), 0):]
		if j.req.From > 0 {
			for len(list) > 0 && list[0].T < j.req.From*1000 {
				list = list[1:]
			}
		}
		res, prev, serr, err := h.ind.RunLive(ctx, cf.series, list, j.req)
		switch {
		case serr != nil:
			for _, t := range j.targets {
				t.fail(serr)
			}
		case err == nil && res != nil:
			send(j.targets, prev, res)
		case err != nil && ctx.Err() == nil:
			log.Printf("ws indicator %s %s: %v", cf.series.Symbol, cf.series.Interval, err)
		}
	}
}

func (t target) fail(serr *indicators.ScriptError) {
	t.c.mu.Lock()
	told := t.sub.failed == serr.Message
	t.sub.failed, t.sub.Rev = serr.Message, 0
	t.c.mu.Unlock()
	if !told {
		t.c.enqueueJSON(IndicatorErrorMsg{Type: "indicator_error", Chart: t.chart, Key: t.sub.Key, ScriptError: serr})
	}
}

// send brings the targets to res: those that have prev by what changed since,
// the others by all of it. The big part of the messages is written once.
func send(targets []target, prev, res *indicators.RunResult) {
	var bodies [2][]byte // whole, delta
	for _, t := range targets {
		t.c.mu.Lock()
		has := t.sub.Rev
		t.c.mu.Unlock()
		if has == res.Rev {
			continue
		}
		which, base := 0, (*indicators.RunResult)(nil)
		if prev != nil && has == prev.Rev {
			which, base = 1, prev
		}
		if bodies[which] == nil {
			b, err := json.Marshal(indicators.BuildLiveUpdate("", base, res))
			if err != nil {
				log.Printf("ws indicator update: %v", err)
				return
			}
			bodies[which] = b
		}
		head := `{"type":"indicator_update","chart":` + strconv.Quote(t.chart) + `,"key":`
		key, _ := json.Marshal(t.sub.Key)
		msg := make([]byte, 0, len(head)+len(key)+len(bodies[which])+1)
		msg = append(append(append(msg, head...), key...), ',')
		msg = append(msg, bodies[which][1:]...)
		if t.c.enqueue(msg) {
			t.c.mu.Lock()
			t.sub.Rev, t.sub.failed = res.Rev, ""
			t.c.mu.Unlock()
		}
	}
}
