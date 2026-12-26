package hub

import "slices"

// quoteListener is a part of the server that follows prices without a browser.
type quoteListener struct {
	symbols []string
	fn      func(symbol string, last float64)
}

// ListenQuotes calls fn with every price of the quote feeds, those the
// browsers asked for included. PinQuotes says which symbols fn needs.
func (h *Hub) ListenQuotes(fn func(symbol string, last float64)) {
	h.mu.Lock()
	h.listener.fn = fn
	h.mu.Unlock()
}

// FollowQuotes keeps the feeds of symbols going though no one looks, in place of
// those followed before.
func (h *Hub) FollowQuotes(symbols []string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.ctx.Err() != nil || slices.Equal(h.followed, symbols) {
		return
	}
	h.followed = symbols
	h.reconcileQuoteFeedsLocked()
}

// PinQuotes keeps the feeds of symbols going, in place of those pinned before.
func (h *Hub) PinQuotes(symbols []string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.ctx.Err() != nil {
		return
	}
	h.listener.symbols = symbols
	h.reconcileQuoteFeedsLocked()
}
