package hub

import (
	"context"
	"encoding/json"
	"log"
	"math"
	"slices"
	"strings"
	"time"

	"candle/market"

	"chartwick/internal/provider"
)

type quoteFeed struct {
	group   string
	symbols []string
	cancel  context.CancelFunc
}

func (h *Hub) subQuotes(c *client, symbols []string) {
	h.mu.Lock()
	if _, alive := h.clients[c]; !alive {
		h.mu.Unlock()
		return
	}

	newSet := make(map[string]struct{}, len(symbols))
	sorted := slices.Clone(symbols)
	slices.Sort(sorted)
	var snapshot []QuoteItem
	for _, s := range sorted {
		newSet[s] = struct{}{}
		if q, ok := h.lastQuotes[s]; ok {
			snapshot = append(snapshot, q)
		}
	}
	c.mu.Lock()
	c.quoteSymbols = newSet
	c.quoteKey = strings.Join(sorted, ",")
	c.mu.Unlock()

	h.reconcileQuoteFeedsLocked()
	// Before the lock is given back: a newer price must not get there first.
	if len(snapshot) > 0 {
		c.enqueueJSON(QuotesMsg{Type: "quotes", Quotes: snapshot})
	}
	h.mu.Unlock()
}

func (h *Hub) reconcileQuoteFeedsLocked() {
	// Union all watched symbols across active clients and server-side alerts,
	// grouped by upstream source (one shared feed per group/symbol). Alert
	// symbols are prioritized first; total distinct symbols are globally capped.
	wanted := map[string][]string{}
	seen := map[string]bool{}
	for sym := range h.alertQuotes {
		if !seen[sym] {
			seen[sym] = true
			g := h.prov.Group(sym)
			wanted[g] = append(wanted[g], sym)
		}
	}
	for _, sym := range slices.Concat(h.listener.symbols, h.followed) {
		if !seen[sym] {
			seen[sym] = true
			g := h.prov.Group(sym)
			wanted[g] = append(wanted[g], sym)
		}
	}
	for c := range h.clients {
		c.mu.Lock()
		for sym := range c.quoteSymbols {
			if !seen[sym] {
				if h.maxQuoteSymbolsTotal > 0 && len(seen) >= h.maxQuoteSymbolsTotal {
					break
				}
				seen[sym] = true
				g := h.prov.Group(sym)
				wanted[g] = append(wanted[g], sym)
			}
		}
		c.mu.Unlock()
	}
	for g := range wanted {
		slices.Sort(wanted[g])
	}

	// Stop feeds no longer needed or whose symbol set changed.
	for g, qf := range h.quoteFeeds {
		syms, ok := wanted[g]
		if !ok || !slices.Equal(qf.symbols, syms) {
			qf.cancel()
			delete(h.quoteFeeds, g)
		}
	}

	// Start new/updated feeds.
	for g, syms := range wanted {
		if _, exists := h.quoteFeeds[g]; exists {
			continue
		}
		fctx, cancel := context.WithCancel(h.ctx)
		qf := &quoteFeed{group: g, symbols: syms, cancel: cancel}
		h.quoteFeeds[g] = qf
		go h.runQuoteFeed(fctx, g, syms)
	}
}

func (h *Hub) runQuoteFeed(ctx context.Context, group string, symbols []string) {
	pause := h.reconnectBase
	for {
		heard, since := false, time.Now()
		err := h.prov.Watch(ctx, symbols, func(t provider.Ticker) {
			heard = true
			item := QuoteItem{
				Symbol: t.Symbol,
				Last:   t.Last,
				Open:   t.Open,
				Chg:    t.Change(),
			}
			vol := t.Volume
			if vol <= 0 && t.Last > 0 {
				vol = t.QuoteVolume / t.Last
			}
			if vol > 0 && !math.IsInf(vol, 0) {
				item.Vol = vol
			}
			now := h.now()
			item.Ext = extItem(t, now)
			h.mu.Lock()
			if !h.newerLocked(t.Symbol, t.At, now) {
				h.mu.Unlock()
				return
			}
			h.lastQuotes[t.Symbol] = item
			h.queueQuoteLocked(item)
			onQuote := h.listener.fn
			h.mu.Unlock()
			if p, ok := provider.PriceAllDay(t, now); ok && h.alerts != nil {
				h.alerts.OnAllDayQuote(t.Symbol, p)
			}
			if provider.Outdated(t.Symbol, t.At, now) {
				if h.alerts != nil {
					h.alerts.OnOutdatedQuote(t.Symbol)
				}
				return // to be shown, but nothing happens at the price of a day before
			}
			if h.alerts != nil && t.Last > 0 {
				h.alerts.OnQuote(t.Symbol, t.Last)
			}
			// What a source says first may be from before: no order fills by it.
			if onQuote != nil && t.Last > 0 && time.Since(since) >= settle {
				onQuote(t.Symbol, t.Last)
			}
		})
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			log.Printf("ws quote watch %s (%d syms): %v", group, len(symbols), err)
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

func extItem(t provider.Ticker, now time.Time) ExtItem {
	s, from, to, ok := market.USExtended(now.UnixMilli())
	if !ok || !(t.Ext.Price > 0) || !(t.Ext.Base > 0) || t.Ext.At < from {
		return ExtItem{}
	}
	name := "pre"
	if s == market.SessionPost {
		name = "post"
	}
	chg := t.Ext.Change()
	if math.IsInf(t.Ext.Price, 0) || math.IsInf(chg, 0) {
		return ExtItem{}
	}
	return ExtItem{Session: name, Price: t.Ext.Price, Chg: chg, At: t.Ext.At / 1000, Until: to / 1000}
}

// newerLocked is whether a price traded at (Unix ms, 0 for unknown) comes after
// the one known of symbol. Two sources take turns when one fails, and what the
// slower says is not a price that came back.
func (h *Hub) newerLocked(symbol string, at int64, now time.Time) bool {
	if at <= 0 || at > now.Add(2*time.Minute).UnixMilli() {
		h.heardAt[symbol], h.knownAt[symbol] = now.UnixMilli(), 0
		return true // the source does not say, or its clock is wrong
	}
	if at < h.quoteAt[symbol] {
		return false
	}
	h.quoteAt[symbol], h.knownAt[symbol] = at, at
	return true
}

// queueQuoteLocked stages q for every client watching q.Symbol, flushing on a
// single shared hub timer (<= 2/s per symbol, batched) and deduplicating JSON
// marshaling across clients with identical quote batches.
func (h *Hub) queueQuoteLocked(q QuoteItem) {
	staged := false
	for c := range h.clients {
		c.mu.Lock()
		_, watching := c.quoteSymbols[q.Symbol]
		if watching {
			c.pendingQ[q.Symbol] = q
			staged = true
		}
		c.mu.Unlock()
	}
	if staged && !h.quoteFlushPend && h.ctx.Err() == nil {
		h.quoteFlushPend = true
		h.quoteFlushTmr = time.AfterFunc(h.quoteFlush, h.flushAllQuotes)
	}
}

func (h *Hub) flushAllQuotes() {
	h.mu.Lock()
	h.quoteFlushPend = false
	h.quoteFlushTmr = nil
	if h.ctx.Err() != nil {
		h.mu.Unlock()
		return
	}
	clients := make([]*client, 0, len(h.clients))
	for c := range h.clients {
		clients = append(clients, c)
	}
	h.mu.Unlock()

	// Marshal once per unique (quoteKey, pending-count) batch when clients watch
	// identical symbol lists (e.g. multiple tabs on the same watchlist).
	type pendingClient struct {
		c        *client
		quoteKey string
		pending  map[string]QuoteItem
	}
	var ready []pendingClient
	for _, c := range clients {
		c.mu.Lock()
		if len(c.pendingQ) > 0 {
			ready = append(ready, pendingClient{
				c:        c,
				quoteKey: c.quoteKey,
				pending:  c.pendingQ,
			})
			c.pendingQ = map[string]QuoteItem{}
		}
		c.mu.Unlock()
	}
	if len(ready) == 0 {
		return
	}

	type batchKey struct {
		quoteKey string
		count    int
	}
	sharedPayloads := make(map[batchKey][]byte, 2)
	sharedMaps := make(map[batchKey]map[string]QuoteItem, 2)

	for _, pc := range ready {
		bk := batchKey{quoteKey: pc.quoteKey, count: len(pc.pending)}
		if prevMap, ok := sharedMaps[bk]; ok && sameQuoteBatch(prevMap, pc.pending) {
			pc.c.enqueue(sharedPayloads[bk])
			continue
		}
		items := make([]QuoteItem, 0, len(pc.pending))
		for _, q := range pc.pending {
			items = append(items, q)
		}
		payload, err := json.Marshal(QuotesMsg{Type: "quotes", Quotes: items})
		if err != nil {
			continue
		}
		if _, exists := sharedPayloads[bk]; !exists {
			sharedPayloads[bk] = payload
			sharedMaps[bk] = pc.pending
		}
		pc.c.enqueue(payload)
	}
}

func sameQuoteBatch(a, b map[string]QuoteItem) bool {
	if len(a) != len(b) {
		return false
	}
	for k, va := range a {
		if vb, ok := b[k]; !ok || vb != va {
			return false
		}
	}
	return true
}
