package hub

import (
	"cmp"
	"context"
	"encoding/json"
	"log"
	"math"
	"slices"
	"time"

	"chartwick/internal/provider"
)

const (
	maxDepthFeeds = 12
	// maxDepthOfOne is how many of them one exchange has: Hyperliquid takes ten
	// questions a second from an address, and charts have some too.
	maxDepthOfOne = 6
	// depthSteady is how long a connection has to last to be one that works.
	depthSteady = time.Minute
	// minDepthStep is less than any price moves by.
	minDepthStep = 1e-15
	// depthRows is how many prices a side a page gets: more than it can show.
	depthRows = 150
	// depthRest is how long an exchange that refused is left alone.
	depthRest = 15 * time.Minute
	// depthBehind is how many bytes may wait for a page before it goes without
	// the next book.
	depthBehind = 1 << 20
)

// What a page is told in place of a book.
const (
	depthNone    = "none"    // there is no public one
	depthWait    = "wait"    // not here yet, or the connection broke
	depthRefused = "refused" // the exchange does not answer this server for now
	depthFull    = "full"    // too many books are followed already
)

type priceSize [2]float64

// A depthFeed is the order book of a symbol, one connection for all pages that
// show it, for as long as one does.
type depthFeed struct {
	symbol   string
	exchange string
	cancel   context.CancelFunc
	clients  map[*client]float64 // the step of its rows
	tops     map[*client]TopMsg  // who wants the best prices alone, and what it was told last
	state    string              // "" while there is a book
	bids     []priceSize         // the best first
	asks     []priceSize
	low      float64
	high     float64
}

// DepthMsg is an order book, its prices put together in steps.
type DepthMsg struct {
	Type     string  `json:"type"` // "depth"
	Symbol   string  `json:"symbol"`
	Exchange string  `json:"exchange,omitempty"`
	State    string  `json:"state,omitempty"` // "none", "wait", "refused", "full": there is no book
	Step     float64 `json:"step,omitempty"`
	Bid      float64 `json:"bid,omitempty"`
	Ask      float64 `json:"ask,omitempty"`
	// Price and size of the rows, the best first: bids from the price up to the
	// next step, asks from the step before up to the price. Rows of which the
	// exchange tells only a part are left out.
	Bids []priceSize `json:"bids,omitempty"`
	Asks []priceSize `json:"asks,omitempty"`
	// Low and High are the first and last price whose row is known; a price
	// between them without a row has no orders.
	Low  float64 `json:"low,omitempty"`
	High float64 `json:"high,omitempty"`
}

// subDepth makes a client follow the book of symbol, or of none for "".
func (h *Hub) subDepth(c *client, symbol string, step float64) {
	if symbol != "" && !(step >= minDepthStep && step < math.MaxFloat32) {
		c.fail("", "invalid step")
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, alive := h.clients[c]; !alive {
		return
	}
	if c.depth != symbol {
		h.leaveDepthLocked(c)
	}
	if symbol == "" {
		return
	}
	f, why := h.depthFeedLocked(symbol)
	if f == nil {
		c.enqueueJSON(DepthMsg{Type: "depth", Symbol: symbol, State: why})
		return
	}
	c.depth = symbol
	f.clients[c] = step
	c.enqueueJSON(f.message(step))
}

// depthFeedLocked is the feed of symbol, begun when there is none yet; nil
// with the reason when there can be none.
func (h *Hub) depthFeedLocked(symbol string) (*depthFeed, string) {
	if f := h.depths[symbol]; f != nil {
		return f, ""
	}
	source := h.depth
	if source == nil {
		return nil, depthNone
	}
	exchange, ok := source.DepthExchange(symbol)
	if !ok {
		return nil, depthNone
	}
	ofOne := 0
	for _, o := range h.depths {
		if o.exchange == exchange {
			ofOne++
		}
	}
	if len(h.depths) >= maxDepthFeeds || ofOne >= maxDepthOfOne {
		return nil, depthFull
	}
	ctx, cancel := context.WithCancel(h.ctx)
	f := &depthFeed{symbol: symbol, exchange: exchange, cancel: cancel, clients: map[*client]float64{}, tops: map[*client]TopMsg{}, state: depthWait}
	h.depths[symbol] = f
	go h.runDepth(ctx, source, f)
	return f, ""
}

func (h *Hub) leaveDepthLocked(c *client) {
	f := h.depths[c.depth]
	c.depth = ""
	if f == nil {
		return
	}
	delete(f.clients, c)
	h.endDepthLocked(f)
}

// endDepthLocked closes a feed nobody follows any more.
func (h *Hub) endDepthLocked(f *depthFeed) {
	if len(f.clients) == 0 && len(f.tops) == 0 {
		f.cancel()
		delete(h.depths, f.symbol)
	}
}

func (h *Hub) runDepth(ctx context.Context, source provider.DepthProvider, f *depthFeed) {
	pause := h.reconnectBase
	// Whoever leafs through symbols does not open a connection for each.
	select {
	case <-ctx.Done():
		return
	case <-time.After(pause / 4):
	}
	for {
		h.mu.Lock()
		rest := time.Until(h.depthRests[f.exchange])
		h.mu.Unlock()
		if rest > 0 {
			h.setDepth(ctx, f, func() { f.state = depthRefused })
			select {
			case <-ctx.Done():
				return
			case <-time.After(rest):
			}
			h.setDepth(ctx, f, func() { f.state = depthWait })
		}
		began := time.Now()
		err := source.Depth(ctx, f.symbol, func(b *provider.DepthBook) {
			bids, asks := sorted(b.Bids, true), sorted(b.Asks, false)
			h.setDepth(ctx, f, func() { f.state, f.bids, f.asks, f.low, f.high = "", bids, asks, b.Low, b.High })
		})
		if ctx.Err() != nil {
			return
		}
		log.Printf("ws depth %s: %v", f.symbol, err)
		if provider.Refused(err) {
			h.mu.Lock()
			h.depthRests[f.exchange] = time.Now().Add(max(depthRest, provider.RetryAfter(err)))
			h.mu.Unlock()
			continue
		}
		// One that sends a book and hangs up again does not work.
		if time.Since(began) > depthSteady {
			pause = h.reconnectBase
		}
		// What was there is not what is there now.
		h.setDepth(ctx, f, func() { f.state, f.bids, f.asks = depthWait, nil, nil })
		select {
		case <-ctx.Done():
			return
		case <-time.After(pause):
		}
		pause = min(pause*2, maxReconnectDelay)
	}
}

// setDepth changes a feed and tells its pages.
func (h *Hub) setDepth(ctx context.Context, f *depthFeed, change func()) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if ctx.Err() != nil {
		return
	}
	change()
	f.tellTops()
	sent := map[float64][]byte{}
	for c, step := range f.clients {
		if f.state == "" && c.queued.Load() > depthBehind {
			continue
		}
		data := sent[step]
		if data == nil {
			var err error
			if data, err = json.Marshal(f.message(step)); err != nil {
				continue
			}
			sent[step] = data
		}
		c.enqueue(data)
	}
}

func sorted(side map[float64]float64, down bool) []priceSize {
	out := make([]priceSize, 0, len(side))
	for p, q := range side {
		if p > 0 && q > 0 && !math.IsInf(p, 0) && !math.IsInf(q, 0) {
			out = append(out, priceSize{p, q})
		}
	}
	slices.SortFunc(out, func(a, b priceSize) int {
		if down {
			a, b = b, a
		}
		return cmp.Compare(a[0], b[0])
	})
	return out
}

func (f *depthFeed) message(step float64) DepthMsg {
	m := DepthMsg{Type: "depth", Symbol: f.symbol, Exchange: f.exchange, State: f.state, Step: step}
	if f.state != "" {
		return m
	}
	if len(f.bids) > 0 {
		m.Bid = f.bids[0][0]
	}
	if len(f.asks) > 0 {
		m.Ask = f.asks[0][0]
	}
	var bidEnd, askEnd float64
	m.Bids, bidEnd = rows(f.bids, step, true)
	m.Asks, askEnd = rows(f.asks, step, false)
	// The steps that are known as a whole, and of them those that are sent.
	m.Low = max(math.Ceil(f.low/step-1e-6), bidEnd) * step
	for len(m.Bids) > 0 && m.Bids[len(m.Bids)-1][0] < m.Low-step/2 {
		m.Bids = m.Bids[:len(m.Bids)-1]
	}
	if high := min(math.Floor(f.high/step+1e-6), askEnd); !math.IsInf(high, 0) {
		m.High = high * step
		for len(m.Asks) > 0 && m.Asks[len(m.Asks)-1][0] > m.High+step/2 {
			m.Asks = m.Asks[:len(m.Asks)-1]
		}
	}
	m.Low, m.High = exact(m.Low), exact(m.High)
	return m
}

// rows puts the levels of a side together, and tells the step of the last row
// when there are more: 0 and +Inf when not.
func rows(levels []priceSize, step float64, down bool) (out []priceSize, end float64) {
	last := math.NaN()
	for _, l := range levels {
		n := math.Ceil(l[0]/step - 1e-6)
		if down {
			n = math.Floor(l[0]/step + 1e-6)
		}
		if n != last {
			if len(out) == depthRows {
				return round(out), last
			}
			last = n
			out = append(out, priceSize{n * step, 0})
		}
		out[len(out)-1][1] += l[1]
	}
	if down {
		return round(out), 0
	}
	return round(out), math.Inf(1)
}

func round(list []priceSize) []priceSize {
	for i := range list {
		list[i] = priceSize{exact(list[i][0]), exact(list[i][1])}
	}
	return list
}

// exact takes away what adding up fractions leaves: 0.30000000000000004.
func exact(v float64) float64 {
	if v == 0 || math.IsInf(v, 0) || math.IsNaN(v) {
		return v
	}
	k := math.Pow(10, 11-math.Floor(math.Log10(math.Abs(v))))
	return math.Round(v*k) / k
}
