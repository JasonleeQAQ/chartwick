package hub

import (
	"encoding/json"
	"errors"
	"testing"
	"time"

	"chartwick/internal/provider"
)

func nextTop(t *testing.T, c *client) TopMsg {
	t.Helper()
	select {
	case data := <-c.send:
		var m TopMsg
		if err := json.Unmarshal(data, &m); err != nil || m.Type != "top" {
			t.Fatalf("%s: %v", data, err)
		}
		return m
	case <-time.After(5 * time.Second):
		t.Fatal("nothing came")
		return TopMsg{}
	}
}

func TestBestPricesShareTheBook(t *testing.T) {
	h, prov, join := depthHub(t)
	line, ladder := join(), join()
	h.handleMessage(line, ClientMsg{Type: "sub_tops", Symbols: []string{"BTCUSDT", "BTCUSDT", "US:AAPL"}})
	if m := nextTop(t, line); m != (TopMsg{Type: "top", Symbol: "BTCUSDT", State: depthWait}) {
		t.Fatal(m)
	}
	if m := nextTop(t, line); m != (TopMsg{Type: "top", Symbol: "US:AAPL", State: depthNone}) {
		t.Fatal(m)
	}
	h.handleMessage(ladder, ClientMsg{Type: "sub_depth", Symbol: "BTCUSDT", Step: 1})
	next(t, ladder)
	prov.send <- book
	if m := nextTop(t, line); m != (TopMsg{Type: "top", Symbol: "BTCUSDT", Bid: 99.9, Ask: 100.1}) {
		t.Fatal(m)
	}
	next(t, ladder)
	// Something changed further down: that is for the ladder alone.
	prov.send <- &provider.DepthBook{Bids: map[float64]float64{99.9: 5}, Asks: map[float64]float64{100.1: 7}, Low: 97}
	next(t, ladder)
	if len(line.send) != 0 {
		t.Fatal("the best prices are the same")
	}
	if n := prov.asked.Load(); n != 1 {
		t.Fatalf("%d connections", n)
	}
	// The ladder closes, the lines stay; then they go too.
	h.handleMessage(ladder, ClientMsg{Type: "sub_depth"})
	prov.send <- &provider.DepthBook{Bids: map[float64]float64{98: 1}, Asks: map[float64]float64{101: 1}, Low: 97}
	if m := nextTop(t, line); m.Bid != 98 || m.Ask != 101 {
		t.Fatal(m)
	}
	h.handleMessage(line, ClientMsg{Type: "sub_tops"})
	eventually(t, "nobody follows it, the connection is open", func() bool { return prov.open.Load() == 0 })
}

func TestBestPricesAreNotKeptWhenTheBookIsGone(t *testing.T) {
	h, prov, join := depthHub(t)
	c := join()
	h.handleMessage(c, ClientMsg{Type: "sub_tops", Symbols: []string{"BTCUSDT"}})
	nextTop(t, c)
	prov.send <- book
	nextTop(t, c)
	prov.fail <- errors.New("the connection broke")
	if m := nextTop(t, c); m.State != depthWait || m.Bid != 0 || m.Ask != 0 {
		t.Fatal(m)
	}
	h.removeClient(c)
	eventually(t, "the page has gone, the connection has not", func() bool { return prov.open.Load() == 0 })
}
