package market

import (
	"math"
	"testing"
)

func TestDepthExchange(t *testing.T) {
	for sym, want := range map[string]string{
		"BTCUSDT": "Binance", "BTCUSDT.P": "Binance", "BYBIT:BTCUSDT": "Bybit", "BITSTAMP:BTCUSD": "Bitstamp", "HYPERLIQUID:BTCUSDC.P": "Hyperliquid",
		"US:AAPL": "", "TVC:SPX": "", "CME:NQ": "", "FX:EURUSD": "", "HKEX:00700": "", "": "", "BYBIT:": "",
	} {
		if got, _ := DepthExchange(sym); got != want {
			t.Errorf("%q: %q, want %q", sym, got, want)
		}
	}
}

func TestDepthMessages(t *testing.T) {
	// Of each side fewer levels than a message can hold: that is the whole book.
	b, err := parseBitstampBook([]byte(`{"event":"data","channel":"order_book_btcusd","data":{"microtimestamp":"1","bids":[["100.5","2"],["100","0.5"]],"asks":[["101","1"]]}}`))
	if err != nil || b.Bids[100.5] != 2 || b.Asks[101] != 1 || b.Low != 0 || !math.IsInf(b.High, 1) {
		t.Fatal(b, err)
	}
	if b, err := parseBitstampBook([]byte(`{"event":"bts:subscription_succeeded","channel":"x","data":{}}`)); b != nil || err != nil {
		t.Fatal(b, err)
	}
	if _, err := parseBitstampBook([]byte(`{"event":"bts:request_reconnect","channel":"","data":""}`)); err == nil {
		t.Fatal("asked to connect again")
	}
	b, err = parseHyperliquidBook([]byte(`{"coin":"BTC","levels":[[{"px":"10","sz":"3","n":1}],[{"px":"11","sz":"4","n":2}]]}`))
	if err != nil || b.Bids[10] != 3 || b.Asks[11] != 4 {
		t.Fatal(b, err)
	}
	b = mexcPerpDepth{Bids: [][]float64{{10, 5000, 1}}, Asks: [][]float64{{11, 100, 1}, {12, 0, 0}, {13}}}.book(0.001)
	if b.Bids[10] != 5 || b.Asks[11] != 0.1 || len(b.Asks) != 1 {
		t.Fatal(b)
	}
}

func TestDepthWindow(t *testing.T) {
	k := &depthKeeper{}
	if err := k.push(false, [][2]string{{"1", "1"}}, nil, 2); err != nil || k.book != nil {
		t.Fatal("a change before the snapshot is of nothing", err)
	}
	if err := k.push(true, [][2]string{{"10", "1"}, {"9", "1"}}, [][2]string{{"11", "1"}, {"12", "1"}}, 2); err != nil {
		t.Fatal(err)
	}
	if k.book.Low != 9 || k.book.High != 12 {
		t.Fatal(k.book)
	}
	// The price fell: one level went, one below came into the window.
	if err := k.push(false, [][2]string{{"10", "0"}, {"8", "4"}}, [][2]string{{"10", "2"}, {"12", "0"}}, 2); err != nil {
		t.Fatal(err)
	}
	if k.book.Low != 8 || k.book.High != 11 || k.book.Bids[8] != 4 || k.book.Asks[10] != 2 || len(k.book.Bids) != 2 {
		t.Fatal(k.book)
	}
	if err := k.push(false, [][2]string{{"9", "0"}}, nil, 2); err != nil || k.book.Low != 8 {
		t.Fatal("a window with a level less is not the whole book", k.book, err)
	}
	if k.push(false, [][2]string{{"x", "0"}}, nil, 2) == nil {
		t.Fatal("no price")
	}
}

func TestNearEdge(t *testing.T) {
	for bid, want := range map[float64]bool{150: false, 125: false, 110: true, 190: true} {
		b := &Book{Bids: map[float64]float64{bid: 1, 101: 1}, Low: 100, High: 200}
		if b.nearEdge() != want {
			t.Error(bid, !want)
		}
	}
	if (&Book{Bids: map[float64]float64{1: 1}, High: math.Inf(1)}).nearEdge() {
		t.Error("a whole book has no edge")
	}
}
