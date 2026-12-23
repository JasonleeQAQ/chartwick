package hub

import (
	"context"
	"errors"
	"math"
	"net/http"
	"testing"
	"time"

	"candle/market"

	"chartwick/internal/provider"
)

func followed(h *Hub) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.depths)
}

func TestLeafingThroughSymbols(t *testing.T) {
	h, prov, join := depthHub(t)
	h.reconnectBase = 400 * time.Millisecond
	c := join()
	for i := range 10 {
		h.handleMessage(c, ClientMsg{Type: "sub_depth", Symbol: "C" + string(rune('A'+i)) + "USDT", Step: 1})
	}
	eventually(t, "not asked", func() bool { return prov.asked.Load() > 0 })
	time.Sleep(100 * time.Millisecond)
	if n := prov.asked.Load(); n != 1 || followed(h) != 1 {
		t.Errorf("%d connections, %d followed", n, followed(h))
	}
}

func TestOneExchangeHasNotAllBooks(t *testing.T) {
	h, _, join := depthHub(t)
	var last *client
	for i := range maxDepthOfOne + 1 {
		last = join()
		h.handleMessage(last, ClientMsg{Type: "sub_depth", Symbol: "C" + string(rune('A'+i)) + "USDT", Step: 1})
	}
	if m := next(t, last); m.State != depthFull || followed(h) != maxDepthOfOne {
		t.Errorf("%+v, %d followed", m, followed(h))
	}
}

type hangsUp struct{ *books }

func (b hangsUp) Depth(_ context.Context, _ string, fn func(*provider.DepthBook)) error {
	b.asked.Add(1)
	fn(book)
	return errors.New("closed")
}

// An exchange that sends a book and closes the connection is asked less and less.
func TestABookAndAHangUp(t *testing.T) {
	h, prov, join := depthHub(t)
	h.depth, h.reconnectBase = hangsUp{prov}, 10*time.Millisecond
	h.handleMessage(join(), ClientMsg{Type: "sub_depth", Symbol: "BTCUSDT", Step: 1})
	time.Sleep(700 * time.Millisecond)
	if n := prov.asked.Load(); n < 2 || n > 8 {
		t.Errorf("asked %d times", n)
	}
}

func TestARefusalSaysForHowLong(t *testing.T) {
	h, prov, join := depthHub(t)
	c := join()
	h.handleMessage(c, ClientMsg{Type: "sub_depth", Symbol: "BTCUSDT", Step: 1})
	next(t, c)
	c.queued.Store(2 * depthBehind) // also a page that is behind is told that its book is no more
	prov.fail <- &market.StatusError{Code: http.StatusTeapot, RetryAfter: 2 * time.Hour}
	if m := next(t, c); m.State != depthRefused {
		t.Errorf("%+v", m)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if d := time.Until(h.depthRests["Test"]); d < 119*time.Minute {
		t.Errorf("left alone for %v", d)
	}
}

func TestAStepThatIsNone(t *testing.T) {
	h, _, join := depthHub(t)
	for _, step := range []float64{0, -1, 5e-324, 1e-16, math.Inf(1), math.NaN()} {
		h.handleMessage(join(), ClientMsg{Type: "sub_depth", Symbol: "BTCUSDT", Step: step})
		if followed(h) != 0 {
			t.Fatalf("took %v", step)
		}
	}
}
