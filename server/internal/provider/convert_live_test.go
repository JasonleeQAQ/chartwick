//go:build network

package provider

import (
	"context"
	"testing"
	"time"
)

// TestConvertedLive is a look at how much of a market is left once its prices
// are in another currency: bars that the pair has none for fall out.
// go test -tags network -run ConvertedLive -v ./internal/provider
func TestConvertedLive(t *testing.T) {
	p := Spreads{NewUpstream("")}
	ctx, cancel := context.WithTimeout(context.Background(), 80*time.Second)
	defer cancel()
	for _, c := range [][2]string{
		{"US:AAPL", "US:AAPL*FX:USDJPY"}, {"CME:GC", "CME:GC*FX:USDCNH/31.1034768"}, {"HKEX:00700", "HKEX:00700/FX:USDHKD*FX:USDCNY"}, {"US:SPY", "US:SPY/FX:EURUSD"},
	} {
		for _, tf := range []string{"1d", "1h", "5m", "1m"} {
			plain, err := p.Klines(ctx, c[0], tf, 0, 300)
			if err != nil || len(plain) == 0 {
				t.Errorf("%s %s: %d bars, %v", c[0], tf, len(plain), err)
				continue
			}
			got, err := p.Klines(ctx, c[1], tf, 0, 300)
			if err != nil || len(got) == 0 {
				t.Errorf("%s %s: %d bars, %v", c[1], tf, len(got), err)
				continue
			}
			from, n := got[0].T, 0
			for _, b := range plain {
				if b.T >= from {
					n++
				}
			}
			a, b := plain[len(plain)-1], got[len(got)-1]
			t.Logf("%-30s %-3s %d of %d bars, the last %s after the market's; %.4g → %.4g", c[1], tf, len(got), n, time.Duration(b.T-a.T)*time.Millisecond, a.C, b.C)
		}
	}
}
