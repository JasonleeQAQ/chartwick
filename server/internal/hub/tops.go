package hub

// maxTops is how many symbols a page can have the best prices of.
const maxTops = maxDepthFeeds

// TopMsg is the best bid and the best ask of a symbol: the first row of its
// order book, for the lines on a chart.
type TopMsg struct {
	Type   string  `json:"type"` // "top"
	Symbol string  `json:"symbol"`
	State  string  `json:"state,omitempty"` // as in DepthMsg: there are no prices
	Bid    float64 `json:"bid,omitempty"`
	Ask    float64 `json:"ask,omitempty"`
}

// subTops makes a client follow the best prices of these symbols and no others.
func (h *Hub) subTops(c *client, symbols []string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, alive := h.clients[c]; !alive {
		return
	}
	want := map[string]bool{}
	for _, s := range symbols {
		want[s] = true
	}
	// Those that go first: they make room for the new ones.
	for _, f := range h.depths {
		if _, had := f.tops[c]; had && !want[f.symbol] {
			delete(f.tops, c)
			h.endDepthLocked(f)
		}
	}
	for _, s := range symbols {
		f, why := h.depthFeedLocked(s)
		if f == nil {
			c.enqueueJSON(TopMsg{Type: "top", Symbol: s, State: why})
			continue
		}
		if _, had := f.tops[c]; !had {
			f.tops[c] = f.top()
			c.enqueueJSON(f.tops[c])
		}
	}
}

func (h *Hub) leaveTopsLocked(c *client) {
	for _, f := range h.depths {
		if _, had := f.tops[c]; had {
			delete(f.tops, c)
			h.endDepthLocked(f)
		}
	}
}

func (f *depthFeed) top() TopMsg {
	m := TopMsg{Type: "top", Symbol: f.symbol, State: f.state}
	if f.state == "" && len(f.bids) > 0 {
		m.Bid = f.bids[0][0]
	}
	if f.state == "" && len(f.asks) > 0 {
		m.Ask = f.asks[0][0]
	}
	return m
}

// tellTops sends the best prices to those who do not have them yet: a book
// changes far more often than its first row.
func (f *depthFeed) tellTops() {
	now := f.top()
	for c, had := range f.tops {
		if had == now || (f.state == "" && c.queued.Load() > depthBehind) {
			continue
		}
		f.tops[c] = now
		c.enqueueJSON(now)
	}
}
