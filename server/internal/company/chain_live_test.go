//go:build network

package company

import (
	"context"
	"testing"
	"time"
)

// go test -tags network -run ChainLive -v ./internal/company
func TestChainLive(t *testing.T) {
	w := NewWeb()
	for _, code := range []string{"BTC", "SOL", "AAVE"} {
		at := time.Now()
		c, err := w.Chain(context.Background(), code)
		t.Logf("%s in %v from %v err %v", code, time.Since(at).Round(time.Millisecond), c.Sources, err)
		for _, f := range c.network().Figures {
			d := c.Series[f.ID]
			t.Logf("   %-12s %s %g, %d days since %s", f.ID, f.Date, f.Value, len(d.V), time.Unix(d.First*86_400, 0).UTC().Format(time.DateOnly))
		}
	}
}
