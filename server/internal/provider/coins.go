package provider

import (
	"context"

	"candle/market"
)

// CoinPairs are the pairs of the exchanges the search knows, with a price that
// is a day old at most; none before they are read the first time, which this
// begins.
func (p *Upstream) CoinPairs() []market.Ticker {
	return p.search.cryptoFor(context.Background(), SearchQuery{})
}

// FourHours are the changes in percent of up to market.WindowBatch of Binance's
// spot pairs in the last four hours. Asked with the client of the charts, so
// that the host rests for both when it refuses one.
func (p *Upstream) FourHours(ctx context.Context, pairs []string) (map[string]float64, error) {
	return market.Binance{HTTP: p.HTTP}.Changes(ctx, "4h", pairs)
}
