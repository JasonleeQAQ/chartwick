//go:build network

package provider_test

import (
	"context"
	"testing"
	"time"

	"candle/market"

	"chartwick/internal/markets"
	"chartwick/internal/provider"
)

// One look at every list: go test -tags network -v -run TestPairsLive ./internal/provider
func TestPairsLive(t *testing.T) {
	table := markets.OpenPairs(provider.NewUpstream(""), nil)
	defer table.Close()
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	var out markets.Reply
	for out = table.List(ctx, markets.Query{Limit: 15}); out.State == "reading" && ctx.Err() == nil; out = table.List(ctx, markets.Query{Limit: 15}) {
		time.Sleep(200 * time.Millisecond)
	}
	if out.State != "ok" || len(out.Without) > 0 || len(out.Sources) != len(market.Exchanges) || out.Count < 3000 {
		t.Fatalf("%s: %d of %v without %v", out.State, out.Count, out.Sources, out.Without)
	}
	for _, r := range out.Rows {
		t.Logf("%-28s %-12s price %g turnover %.4g", r.Symbol, r.Venue, *r.Price, *r.Turnover)
	}
	odd, worthless := []string{}, 0
	for offset := 0; offset < out.Count; offset += markets.LimitMost {
		for _, r := range table.List(ctx, markets.Query{Offset: offset, Limit: markets.LimitMost}).Rows {
			if r.Quote == "" {
				odd = append(odd, r.Symbol)
			} else if r.Turnover == nil {
				worthless++
			}
			if r.Price == nil {
				t.Errorf("%s has no price", r.Symbol)
			}
		}
	}
	if len(odd) > 20 {
		t.Errorf("%d pairs whose quote is not known", len(odd))
	}
	t.Logf("%d pairs, %d with a known quote but no turnover, no quote: %v", out.Count, worthless, odd)
}
