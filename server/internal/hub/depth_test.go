package hub

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"candle/market"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

type books struct {
	provider.Provider
	open, asked atomic.Int32
	send        chan *provider.DepthBook
	fail        chan error
}

func (b *books) DepthExchange(sym string) (string, bool) { return "Test", sym != "US:AAPL" }

func (b *books) Depth(ctx context.Context, _ string, fn func(*provider.DepthBook)) error {
	b.asked.Add(1)
	b.open.Add(1)
	defer b.open.Add(-1)
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-b.fail:
			return err
		case x := <-b.send:
			fn(x)
		}
	}
}

func depthHub(t *testing.T) (*Hub, *books, func() *client) {
	prov := &books{send: make(chan *provider.DepthBook), fail: make(chan error)}
	mapper, err := provider.LoadMapper("")
	if err != nil {
		t.Fatal(err)
	}
	store, err := bars.NewStore(prov, bars.Config{})
	if err != nil {
		t.Fatal(err)
	}
	h := New(prov, mapper, store, Config{Depth: prov, ReconnectBase: time.Millisecond})
	t.Cleanup(h.Close)
	return h, prov, func() *client {
		c := &client{hub: h, send: make(chan []byte, 64), closed: make(chan struct{}), charts: map[string]*clientChart{}, quoteSymbols: map[string]struct{}{}, pendingQ: map[string]QuoteItem{}}
		h.mu.Lock()
		h.clients[c] = struct{}{}
		h.mu.Unlock()
		return c
	}
}

func next(t *testing.T, c *client) DepthMsg {
	t.Helper()
	select {
	case data := <-c.send:
		var m DepthMsg
		if err := json.Unmarshal(data, &m); err != nil {
			t.Fatal(err)
		}
		return m
	case <-time.After(5 * time.Second):
		t.Fatal("nothing came")
		return DepthMsg{}
	}
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); !ok(); time.Sleep(time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal(what)
		}
	}
}

var book = &provider.DepthBook{
	Bids: map[float64]float64{99.9: 1, 99.5: 2, 98.7: 0.1, 98.2: 0.2, 97.1: 9},
	Asks: map[float64]float64{100.1: 3, 100.9: 1, 102.5: 4},
	Low:  97.1, High: math.Inf(1),
}

func TestOneBookForAllPages(t *testing.T) {
	h, prov, join := depthHub(t)
	a, b := join(), join()
	h.handleMessage(a, ClientMsg{Type: "sub_depth", Symbol: "BTCUSDT", Step: 1})
	if m := next(t, a); m.State != depthWait || m.Symbol != "BTCUSDT" {
		t.Fatal(m)
	}
	prov.send <- book
	m := next(t, a)
	if m.State != "" || m.Bid != 99.9 || m.Ask != 100.1 || m.Exchange != "Test" {
		t.Fatal(m)
	}
	// Of the row at 97 the exchange tells only the part from 97.1.
	if !slices.Equal(m.Bids, []priceSize{{99, 3}, {98, 0.3}}) || !slices.Equal(m.Asks, []priceSize{{101, 4}, {103, 4}}) || m.Low != 98 || m.High != 0 {
		t.Fatal(m)
	}
	// The second page has the book at once, in its own steps.
	h.handleMessage(b, ClientMsg{Type: "sub_depth", Symbol: "BTCUSDT", Step: 0.5})
	if m := next(t, b); !slices.Equal(m.Bids, []priceSize{{99.5, 3}, {98.5, 0.1}, {98, 0.2}}) || m.Low != 97.5 {
		t.Fatal(m)
	}
	if n := prov.asked.Load(); n != 1 {
		t.Fatalf("%d connections", n)
	}
	h.handleMessage(a, ClientMsg{Type: "sub_depth"})
	prov.send <- book
	next(t, b)
	if len(a.send) != 0 {
		t.Fatal("it does not look any more")
	}
	h.removeClient(b)
	eventually(t, "the last page has gone, the connection has not", func() bool { return prov.open.Load() == 0 })
}

func TestBookThatDoesNotCome(t *testing.T) {
	h, prov, join := depthHub(t)
	c := join()
	h.handleMessage(c, ClientMsg{Type: "sub_depth", Symbol: "US:AAPL", Step: 1})
	if m := next(t, c); m.State != depthNone || prov.asked.Load() != 0 {
		t.Fatal(m)
	}
	h.handleMessage(c, ClientMsg{Type: "sub_depth", Symbol: "BTCUSDT", Step: 1})
	next(t, c)
	prov.send <- book
	next(t, c)
	prov.fail <- errors.New("the connection broke")
	if m := next(t, c); m.State != depthWait || m.Bids != nil {
		t.Fatal("what was there is not what is there now", m)
	}
	prov.send <- book // it has connected again
	if m := next(t, c); m.State != "" {
		t.Fatal(m)
	}
	prov.fail <- &market.StatusError{Code: http.StatusTooManyRequests}
	if m := next(t, c); m.State != depthRefused || m.Bids != nil {
		t.Fatal(m)
	}
	asked := prov.asked.Load()
	h.handleMessage(c, ClientMsg{Type: "sub_depth", Symbol: "ETHUSDT", Step: 1})
	eventually(t, "not told", func() bool { return next(t, c).State == depthRefused })
	if n := prov.asked.Load(); n != asked {
		t.Fatal("asked again after a refusal")
	}
	for _, step := range []float64{0, -1, math.Inf(1)} {
		h.handleMessage(c, ClientMsg{Type: "sub_depth", Symbol: "BTCUSDT", Step: step})
	}
	if h.depths["BTCUSDT"] != nil {
		t.Fatal("rows of no height")
	}
	for i := range 2 * maxDepthFeeds {
		h.handleMessage(join(), ClientMsg{Type: "sub_depth", Symbol: "C" + string(rune('A'+i)) + "USDT", Step: 1})
	}
	if n := len(h.depths); n > maxDepthFeeds {
		t.Fatal(n)
	}
}

func TestRowsAreCut(t *testing.T) {
	b := &provider.DepthBook{Bids: map[float64]float64{}, High: math.Inf(1)}
	for i := range 2 * depthRows {
		b.Bids[1000-float64(i)*0.1] = 1
	}
	f := depthFeed{bids: sorted(b.Bids, true), high: b.High}
	m := f.message(0.1)
	if len(m.Bids) != depthRows || m.Low != m.Bids[depthRows-1][0] || m.Bids[1][0] != 999.9 {
		t.Fatal(len(m.Bids), m.Low, m.Bids[:3], m.Bids[len(m.Bids)-2:])
	}
}
