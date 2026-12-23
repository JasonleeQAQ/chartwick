package provider

import (
	"context"
	"fmt"
	"slices"

	"candle/market"
)

// Pairs are all pairs, or perpetuals, of an exchange of market.Exchanges as they
// are now, in one or a few requests to it. Those no chart can show are left out.
func (p *Upstream) Pairs(ctx context.Context, exchange string, perp bool) ([]market.Ticker, error) {
	for _, ex := range market.Exchanges {
		of := ex.Spot
		if perp {
			of = ex.Perp
		}
		if ex.Name != exchange || of == nil {
			continue
		}
		got, err := of(p.HTTP).Tickers(ctx)
		if perp && exchange == "MEXC" {
			// It gives the change since midnight in UTC+8, not of 24 hours.
			for i := range got {
				got[i].Open = 0
			}
		}
		return slices.DeleteFunc(got, func(t market.Ticker) bool { return !ValidSymbol(t.Symbol) }), err
	}
	return nil, fmt.Errorf("no such pairs: %s", exchange)
}
