//go:build network

package markets

import (
	"context"
	"testing"
	"time"
)

// One whole round at its real pace, 18 requests in about four minutes:
// go test -tags network -v -run TestPoolsLive ./internal/markets
func TestPoolsLive(t *testing.T) {
	table := OpenPools(PoolConfig{Source: NewWeb(t.TempDir()), Dir: t.TempDir()})
	defer table.Close()
	began := time.Now()
	table.look()
	table.wg.Wait()
	out := table.List(context.Background(), Query{Limit: LimitMost})
	if out.State != "ok" || out.Count < 200 {
		t.Fatalf("%s with %d", out.State, out.Count)
	}
	by, bare := map[string]int{}, 0
	for i, r := range out.Rows {
		by[r.Sector]++
		if r.Liquidity == nil {
			bare++
		}
		if i < 15 {
			t.Logf("%-60s %-28s %-16s %.4g", r.Symbol, r.Code, r.Name, *r.Liquidity)
		}
	}
	t.Logf("%d pools in %s, %d without liquidity, %v", out.Count, time.Since(began).Round(time.Second), bare, by)
}
