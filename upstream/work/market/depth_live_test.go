//go:build network

package market

import (
	"context"
	"math"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

// Asks each exchange once for the book of its best known market, or for those of
// CANDLE_DEPTH ("BTCUSDT,MEXC:KASUSDT").
func TestLiveDepth(t *testing.T) {
	list := []string{"BTCUSDT", "BTCUSDT.P", "BYBIT:BTCUSDT", "BYBIT:BTCUSDT.P", "BITGET:BTCUSDT", "BITGET:BTCUSDT.P", "BITSTAMP:BTCUSD", "BITSTAMP:BTCUSD.P", "HYPERLIQUID:BTCUSDC.P", "MEXC:BTCUSDT", "MEXC:BTCUSDT.P"}
	if s := os.Getenv("CANDLE_DEPTH"); s != "" {
		list = strings.Split(s, ",")
	}
	for _, sym := range list {
		t.Run(sym, func(t *testing.T) {
			t.Parallel()
			ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
			defer cancel()
			n := 0
			err := StreamDepth(ctx, http.DefaultClient, sym, 250*time.Millisecond, func(b *DepthBook) {
				n++
				bid, ask := 0.0, math.Inf(1)
				for p := range b.Bids {
					bid = max(bid, p)
				}
				for p := range b.Asks {
					ask = min(ask, p)
				}
				if n == 1 || n%10 == 0 {
					t.Logf("%d: %d bids %d asks, best %v %v, whole from %v to %v", n, len(b.Bids), len(b.Asks), bid, ask, b.Low, b.High)
				}
				if bid >= ask || !(b.Low < bid) || !(b.High > ask) {
					t.Errorf("crossed or cut: %v %v, %v %v", bid, ask, b.Low, b.High)
				}
			})
			if n < 3 {
				t.Errorf("%d books, %v", n, err)
			}
		})
	}
}
