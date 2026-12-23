package provider

import "candle/market"

// CoinPairs are the pairs of the exchanges the search knows, with a price that
// is a day old at most; none before they are read the first time, which this
// begins.
func (p *Upstream) CoinPairs() []market.Ticker {
	p.search.loadCrypto()
	p.search.mu.Lock()
	defer p.search.mu.Unlock()
	return p.search.crypto
}
