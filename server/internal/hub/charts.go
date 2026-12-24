package hub

import (
	"candle/market"
	"context"
	"encoding/json"
	"errors"
	"log"
	"reflect"
	"regexp"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"chartwick/internal/alerts"
	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// clientChart is one chart of a client's page. Its indicators may be named
// before its series is.
type clientChart struct {
	series provider.Series // zero while it follows none
	subs   []*indicatorSub
	size   weight // of the message with the indicators
}

type indicatorSub struct {
	IndicatorSub        // Rev is the result the client has now
	failed       string // the error it was told last
}

// A chartFeed is the live bars of a series, shared by every chart showing it.
type chartFeed struct {
	series     provider.Series
	cancel     context.CancelFunc
	clients    map[*client]map[string]struct{} // the ids of its charts
	alertPin   atomic.Bool
	fresh      atomic.Bool // the store has its newest bars
	loadedAt   time.Time   // the indicator worker's own
	indWake    chan struct{}
	alertWake  chan struct{}
	lastBarMu  sync.Mutex
	lastBar    provider.Bar
	lastClosed bool
	live       bool // the stream that brought lastBar is still open
}

var chartIDRe = regexp.MustCompile(`^[A-Za-z0-9_.:~|-]{0,64}$`)

func (c *client) fail(chart, message string) {
	c.enqueueJSON(ErrorMsg{Type: "error", Chart: chart, Message: message})
}

func (h *Hub) handleMessage(c *client, msg ClientMsg) {
	if !chartIDRe.MatchString(msg.Chart) {
		c.fail("", "invalid chart id")
		return
	}
	switch msg.Type {
	case "ping":
		c.enqueueJSON(map[string]string{"type": "pong"})
	case "sub_chart":
		series, err := provider.ResolveAdjusted(h.mapper, msg.Symbol, msg.TF, msg.Session, msg.Adj)
		if err != nil {
			h.follow(c, msg.Chart, provider.Series{}) // it no longer shows the old one
			c.fail(msg.Chart, err.Error())
			return
		}
		h.follow(c, msg.Chart, series)
	case "unsub_chart":
		h.mu.Lock()
		c.mu.Lock()
		ch := c.charts[msg.Chart]
		delete(c.charts, msg.Chart)
		c.mu.Unlock()
		if ch != nil {
			h.detachLocked(c, msg.Chart, ch)
		}
		h.mu.Unlock()
	case "sub_indicators":
		h.subIndicators(c, msg.Chart, msg.Indicators, msg.size)
	case "sub_quotes":
		h.subQuotes(c, h.normalized(msg.Symbols, maxQuoteSymbols))
	case "sub_tops":
		h.subTops(c, h.normalized(msg.Symbols, maxTops))
	case "sub_depth":
		sym, ok := "", true
		if msg.Symbol != "" {
			sym, ok = h.mapper.Normalize(msg.Symbol)
		}
		if !ok {
			c.fail("", "invalid symbol")
			return
		}
		h.subDepth(c, sym, msg.Step)
	default:
		c.fail("", "unknown message type")
	}
}

// normalized are the symbols there are among those asked for, each once.
func (h *Hub) normalized(symbols []string, most int) []string {
	var out []string
	seen := map[string]bool{}
	for _, raw := range symbols {
		if len(out) >= most {
			break
		}
		if sym, ok := h.mapper.Normalize(raw); ok && !seen[sym] {
			seen[sym] = true
			out = append(out, sym)
		}
	}
	return out
}

// follow makes chart id show series, or none for the zero one, and leaves
// its indicators as they are.
func (h *Hub) follow(c *client, id string, series provider.Series) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, alive := h.clients[c]; !alive {
		return
	}
	c.mu.Lock()
	ch := c.charts[id]
	following := 0
	for other, o := range c.charts {
		if other != id && o.series.Symbol != "" {
			following++
		}
	}
	none := series.Symbol == ""
	if none && ch == nil || ch != nil && ch.series == series {
		c.mu.Unlock()
		return
	}
	if !none && following >= maxClientCharts || ch == nil && len(c.charts) >= maxClientChartIDs {
		c.mu.Unlock()
		c.fail(id, "too many charts")
		return
	}
	if ch == nil {
		ch = &clientChart{}
		c.charts[id] = ch
	}
	before := ch.series
	c.mu.Unlock()

	h.detachLocked(c, id, ch)
	if none {
		return
	}
	cf, ok := h.charts[series]
	if !ok {
		_, pinned := h.alertCharts[series]
		if !pinned && len(h.charts) >= h.maxChartFeeds {
			c.fail(id, "chart feed limit reached")
			return
		}
		cf = h.startChartFeedLocked(series, pinned)
	}
	if cf.clients[c] == nil {
		cf.clients[c] = map[string]struct{}{}
	}
	cf.clients[c][id] = struct{}{}
	// The page may have read its bars before this one, and the next change may be hours away.
	cf.lastBarMu.Lock()
	last, closed, live := cf.lastBar, cf.lastClosed, cf.live
	cf.lastBarMu.Unlock()
	if last.T > 0 && h.isNewest(series, last, live) {
		c.enqueueJSON(barMsg(series, last, closed))
	}
	c.mu.Lock()
	ch.series = series
	if before.Symbol != "" { // the page's results are of that one
		for _, s := range ch.subs {
			s.Rev = 0
		}
	}
	if len(ch.subs) > 0 {
		cf.wake()
	}
	c.mu.Unlock()
}

// isNewest is whether the store has nothing later than the last bar of a
// stream. The store has had that bar too, so once the stream has ended what
// differs there came later, from asking: not every market has a volume to
// tell it by.
func (h *Hub) isNewest(k provider.Series, last provider.Bar, live bool) bool {
	var newest provider.Bar
	known := false
	if h.bars != nil {
		newest, known = h.bars.Newest(k.Symbol, k.Interval)
	}
	if !live {
		return known && last == newest
	}
	return !known || last.T > newest.T || last.T == newest.T && last.V >= newest.V
}

// detachLocked takes c's chart id off its feed, which ends with the last
// chart on it unless an alert needs it.
func (h *Hub) detachLocked(c *client, id string, ch *clientChart) {
	c.mu.Lock()
	series := ch.series
	ch.series = provider.Series{}
	c.mu.Unlock()
	cf, ok := h.charts[series]
	if !ok {
		return
	}
	delete(cf.clients[c], id)
	if len(cf.clients[c]) == 0 {
		delete(cf.clients, c)
	}
	if len(cf.clients) == 0 && !cf.alertPin.Load() {
		cf.cancel()
		delete(h.charts, series)
	}
}

// subIndicators replaces the indicators of c's chart id. Those the page has no
// current result of get one at once, not with the next live bar.
func (h *Hub) subIndicators(c *client, id string, subs []IndicatorSub, size weight) {
	series := setIndicators(c, id, subs, size)
	h.mu.Lock()
	defer h.mu.Unlock()
	if cf := h.charts[series]; cf != nil {
		cf.wake()
	}
}

func (cf *chartFeed) wake() {
	for _, c := range []chan struct{}{cf.indWake, cf.alertWake} {
		select {
		case c <- struct{}{}:
		default:
		}
	}
}

// setIndicators returns the series the chart shows.
func setIndicators(c *client, id string, subs []IndicatorSub, size weight) (series provider.Series) {
	tooMany := len(subs) > maxChartIndicators
	if tooMany {
		subs = subs[:maxChartIndicators]
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	ch := c.charts[id]
	if len(subs) == 0 {
		size = weight{}
	}
	all := size
	for other, o := range c.charts {
		if other != id {
			all.text, all.parts = all.text+o.size.text, all.parts+o.size.parts
		}
	}
	if all.text > maxClientText || all.parts > maxClientParts { // those it had stay
		c.fail(id, "the indicators of this page are too large together")
		if ch != nil {
			series = ch.series
		}
		return series
	}
	if ch == nil {
		if len(subs) == 0 || c.charts == nil {
			return series
		}
		if len(c.charts) >= maxClientChartIDs {
			c.fail(id, "too many charts")
			return series
		}
		ch = &clientChart{}
		c.charts[id] = ch
	}
	had := map[string]*indicatorSub{}
	for _, s := range ch.subs {
		had[s.Key] = s
	}
	ch.subs, ch.size = nil, size
	for _, s := range subs {
		if s.Key == "" || s.ID == "" && s.Source == "" {
			continue
		}
		next := &indicatorSub{IndicatorSub: s}
		if old := had[s.Key]; old != nil && s.Rev == 0 {
			next.Rev = old.Rev
			if reflect.DeepEqual(next.IndicatorSub, old.IndicatorSub) {
				next = old
			} else {
				next.Rev = 0
			}
		}
		ch.subs = append(ch.subs, next)
	}
	if tooMany {
		c.fail(id, "too many indicators")
	}
	return ch.series
}

// SyncAlertFeeds pins or unpins upstream quote and chart feeds required by
// currently enabled server-side alerts, sharing feeds with any open browsers.
func (h *Hub) SyncAlertFeeds() {
	if h.alerts == nil {
		return
	}
	qSyms, cFeeds := h.alerts.RequiredFeeds()

	h.mu.Lock()
	if h.ctx.Err() != nil {
		h.mu.Unlock()
		return
	}
	// New alerts begin from the price now, not from the next change of it.
	known, allDay := map[string]float64{}, map[string]float64{}
	now, at := h.now(), time.Now()
	for _, qf := range h.quoteFeeds {
		for _, sym := range qf.symbols {
			if q, ok := h.lastQuotes[sym]; ok && slices.Contains(qSyms, sym) {
				t := provider.Ticker{Symbol: sym, Last: q.Last, At: h.knownAt[sym], Ext: market.ExtQuote{Price: q.Ext.Price, At: q.Ext.At * 1000}}
				if p, ok := provider.PriceAllDay(t, now); ok {
					allDay[sym] = p
				}
				if !provider.Outdated(sym, t.At, now) { // that of a day before is shown, and nothing happens at it
					known[sym] = q.Last
				}
			}
		}
	}
	defer func() {
		h.mu.Unlock()
		for sym, p := range known {
			h.alerts.OnKnownQuote(sym, p, at)
		}
		for sym, p := range allDay {
			h.alerts.OnKnownAllDayQuote(sym, p, at)
		}
	}()

	nextQ := make(map[string]struct{}, len(qSyms))
	for _, s := range qSyms {
		nextQ[s] = struct{}{}
	}
	h.alertQuotes = nextQ
	h.reconcileQuoteFeedsLocked()

	nextC := make(map[provider.Series]struct{}, len(cFeeds))
	for _, series := range cFeeds {
		nextC[series] = struct{}{}
	}
	h.alertCharts = nextC

	for k, cf := range h.charts {
		_, need := nextC[k]
		cf.alertPin.Store(need)
		if !need && len(cf.clients) == 0 {
			cf.cancel()
			delete(h.charts, k)
		}
	}
	for k := range nextC {
		if cf, ok := h.charts[k]; ok {
			cf.wake()
		} else {
			h.startChartFeedLocked(k, true)
		}
	}
}

func (h *Hub) startChartFeedLocked(series provider.Series, alertPin bool) *chartFeed {
	fctx, cancel := context.WithCancel(h.ctx)
	cf := &chartFeed{
		series:  series,
		cancel:  cancel,
		clients: map[*client]map[string]struct{}{},
		indWake: make(chan struct{}, 1), alertWake: make(chan struct{}, 1),
	}
	cf.alertPin.Store(alertPin)
	h.charts[series] = cf
	go h.runChartFeed(fctx, cf)
	if h.ind != nil {
		go h.runIndicatorWorker(fctx, cf)
	}
	if h.alerts != nil {
		go h.runAlertWorker(fctx, cf)
	}
	return cf
}

// usual is whether series is one of the symbol's own session: only those
// move its quote and its alerts.
func usual(series provider.Series) bool {
	_, session := provider.SplitInterval(series.Interval)
	return session == ""
}

func (h *Hub) runChartFeed(ctx context.Context, cf *chartFeed) {
	k := cf.series
	// For an alert no page has loaded the bars. What happened since the last
	// time it was judged is in them.
	if cf.alertPin.Load() && h.bars != nil {
		if _, _, err := h.bars.Get(ctx, k.Symbol, k.Interval, 0, bars.DefaultLimit); err == nil {
			cf.fresh.Store(true)
			cf.wake()
		}
	}
	pause := h.reconnectBase
	var gate priceGate
	for {
		heard := false
		var newest int64
		if h.bars != nil {
			if last := h.bars.Cached(k.Symbol, k.Interval, 1); len(last) > 0 {
				newest = last[0].T
			}
		}
		gate.reconnect(newest)
		err := h.prov.Stream(ctx, k.Symbol, k.Interval, func(bar provider.Bar, closed bool, _ int64) {
			heard = true
			now := time.Now()
			price := usual(k) && gate.current(k, bar, now) && h.isNow(k, bar, h.now())
			if h.bars != nil && !h.bars.MergeLive(k.Symbol, k.Interval, bar) {
				_, _, _ = h.bars.Get(ctx, k.Symbol, k.Interval, 0, bars.DefaultLimit)
			}
			cf.lastBarMu.Lock()
			cf.lastBar = bar
			cf.lastClosed = closed
			cf.live = true
			cf.lastBarMu.Unlock()
			cf.fresh.Store(true)

			h.broadcastBar(cf, bar, closed, price)
			if h.alerts != nil && price {
				h.alerts.OnChartPrice(k.Symbol, bar.C)
			}
			if h.alerts != nil && k.Session == provider.SessionETH && gate.current(k, bar, now) {
				if p, ok := allDayPrice(k, bar, h.now()); ok {
					h.alerts.OnAllDayChartPrice(k.Symbol, p)
				}
			}
			if h.ind != nil || h.alerts != nil {
				cf.wake()
			}
		})
		if ctx.Err() != nil {
			return
		}
		cf.lastBarMu.Lock()
		cf.live = false
		cf.lastBarMu.Unlock()
		if err != nil {
			if errors.Is(err, provider.ErrNoTimeframe) || errors.Is(err, provider.ErrUnsupported) {
				return // asking again changes nothing
			}
			log.Printf("ws chart stream %s %s: %v", k.Symbol, k.Interval, err)
		}
		if heard {
			pause = h.reconnectBase
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(pause):
		}
		pause = min(pause*2, maxReconnectDelay)
	}
}

// allDayPrice is what a bar that has the hours before and after the regular
// ones in says of now.
func allDayPrice(k provider.Series, bar provider.Bar, now time.Time) (float64, bool) {
	at := min(alerts.BarEnd(k.Symbol, k.Interval, bar.T), now.UnixMilli())
	return provider.PriceAllDay(provider.Ticker{Symbol: k.Symbol, Last: bar.C, At: at, Ext: market.ExtQuote{Price: bar.C, At: at}}, now)
}

// isNow is whether the close of bar is as new as the quote known of its symbol:
// the bars of a source that lags end at a price the market has left, and so does
// the bar of the day before, which comes once more as a day begins.
func (h *Hub) isNow(series provider.Series, bar provider.Bar, now time.Time) bool {
	till := min(alerts.BarEnd(series.Symbol, series.Interval, bar.T), now.UnixMilli())
	h.mu.Lock()
	quoted := max(h.quoteAt[series.Symbol], h.heardAt[series.Symbol])
	h.mu.Unlock()
	return till >= quoted && !provider.Outdated(series.Symbol, till, now)
}

func barMsg(k provider.Series, bar provider.Bar, closed bool) BarMsg {
	var bought *float64
	if provider.TellsBought(k.Symbol) && bar.Buy >= 0 {
		bought = &bar.Buy
	}
	return BarMsg{
		Type:    "bar",
		Symbol:  k.Symbol,
		TF:      k.TF,
		Session: k.Session,
		Adj:     k.Adj,
		T:       bar.T / 1000,
		O:       bar.O,
		H:       bar.H,
		L:       bar.L,
		C:       bar.C,
		V:       bar.V,
		B:       bought,
		Closed:  closed,
	}
}

// broadcastBar sends a bar to the charts; with price its close is the price of now.
func (h *Hub) broadcastBar(cf *chartFeed, bar provider.Bar, closed, price bool) {
	k := cf.series
	payload, err := json.Marshal(barMsg(k, bar, closed))
	if err != nil {
		return
	}

	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range cf.clients {
		c.enqueue(payload)
	}
	// Also freshen cached quote's last price if we already have an open for it.
	if q, ok := h.lastQuotes[k.Symbol]; ok && price {
		q.Last = bar.C
		if q.Open > 0 {
			q.Chg = q.Last/q.Open - 1
		}
		h.lastQuotes[k.Symbol] = q
		h.knownAt[k.Symbol] = min(alerts.BarEnd(k.Symbol, k.Interval, bar.T), h.now().UnixMilli())
		h.queueQuoteLocked(q)
	}
}
