//go:build network

package market

import (
	"context"
	"testing"
	"time"
)

// One look at each: go test -tags network -run TestIndicesLive ./market
func TestIndicesLive(t *testing.T) {
	b := NewBackup(nil)
	ids := []string{"TVC:DJI", "TVC:IXIC", "TVC:UKX", "BMFBOVESPA:IBOV", "BSE:SENSEX", "TVC:DXY"}
	got, err := b.Quotes(context.Background(), ids)
	if err != nil || len(got) != len(ids) {
		t.Errorf("%d quotes, %v", len(got), err)
	}
	for _, q := range got {
		t.Logf("%s %g, before %g, at %s", q.Symbol, q.Last, q.Open, time.UnixMilli(q.At).UTC().Format(time.DateTime))
	}
	for _, id := range ids {
		for _, iv := range []string{"1d", "5m"} {
			if id == "TVC:DXY" && iv == "5m" {
				continue
			}
			time.Sleep(3 * time.Second)
			bars, err := b.Klines(context.Background(), id, iv, 0, 2000)
			if err != nil || len(bars) < 10 {
				t.Errorf("%s %s: %d bars, %v", id, iv, len(bars), err)
				continue
			}
			f, _ := b.Feed(id, iv)
			t.Logf("%s %s: %d bars, the last %+v of %s, %+v", id, iv, len(bars), bars[len(bars)-1], time.UnixMilli(bars[len(bars)-1].T).UTC().Format(time.DateTime), f)
		}
	}
}
