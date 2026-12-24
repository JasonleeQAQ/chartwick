package provider

import (
	"cmp"
	"context"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"

	"candle/market"
)

// A SearchQuery asks for symbols by code or name; what else is set limits
// the answer, before Limit cuts it.
type SearchQuery struct {
	Text     string
	Limit    int
	Kind     string // as in SearchResult
	Exchange string // as Places names them
	Source   string
}

func (q SearchQuery) fits(kind, exchange, source string) bool {
	return (q.Kind == "" || q.Kind == kind) && (q.Exchange == "" || q.Exchange == exchange) && (q.Source == "" || q.Source == source)
}

// stocks is whether stocks or funds of the lists and of Yahoo's search are among what q asks for.
func (q SearchQuery) stocks() bool {
	listed := slices.Contains(slices.Collect(maps.Values(usVenueNames)), q.Exchange) || slices.Contains(abroadVenues(), q.Exchange)
	return (q.Kind == "" || q.Kind == "stock" || q.Kind == "fund") && (q.Exchange == "" || listed) && (q.Source == "" || q.Source == "Yahoo Finance" || q.Source == "Eastmoney")
}

// abroadVenues are the exchanges outside the US whose stocks there are.
func abroadVenues() []string {
	var out []string
	for _, prefix := range []string{"HKEX", "SSE", "SZSE", "TSE", "KRX", "NSE", "BMFBOVESPA"} {
		out = append(out, venues[prefix].exchange)
	}
	return out
}

// Limited is whether q asks for some markets only.
func (q SearchQuery) Limited() bool { return q.Kind != "" || q.Exchange != "" || q.Source != "" }

// Filter keeps what q asks for and says of each where it is traded.
func (q SearchQuery) Filter(list []SearchResult) []SearchResult {
	out := []SearchResult{}
	for _, r := range list {
		exchange, source := placeOf(r.Symbol)
		r.Exchange = cmp.Or(r.Exchange, exchange)
		if q.fits(r.Kind, r.Exchange, source) {
			out = append(out, r)
		}
	}
	return out
}

// A Place is an exchange or a source whose symbols the search has.
type Place struct {
	Name string `json:"name"`
	Kind string `json:"kind"` // of its symbols, "" for several
}

// Places are the exchanges and the sources of prices a search can be limited
// to. A source that is an exchange itself is among those only.
func Places() (exchanges, sources []Place) {
	put := func(list []Place, name, kind string) []Place {
		i := slices.IndexFunc(list, func(p Place) bool { return p.Name == name })
		if i < 0 {
			return append(list, Place{name, kind})
		}
		if list[i].Kind != kind {
			list[i].Kind = ""
		}
		return list
	}
	for _, code := range []string{"Q", "N", "A", "P", "Z", "V"} {
		exchanges = put(exchanges, usVenueNames[code], "stock")
	}
	for _, name := range abroadVenues() {
		exchanges = put(exchanges, name, "stock")
	}
	sources = put(sources, "Yahoo Finance", "stock")
	for _, in := range localInstruments() {
		exchange, source := placeOf(in.ID)
		kind := resultOf(in).Kind
		if !market.IsUSStock(in.ID) { // where those are listed is said above
			exchanges = put(exchanges, exchange, kind)
		}
		sources = put(sources, source, kind)
	}
	exchanges = put(exchanges, "biquote", "fx")
	for _, ex := range market.Exchanges {
		exchanges = put(exchanges, ex.Name, "crypto")
	}
	return exchanges, slices.DeleteFunc(sources, func(s Place) bool {
		return slices.ContainsFunc(exchanges, func(e Place) bool { return e.Name == s.Name })
	})
}

// placeOf is the exchange of a symbol, as far as its name tells, and the
// source of its prices.
func placeOf(sym string) (exchange, source string) {
	if IsExpr(sym) {
		return "", ""
	}
	if market.IsBiquote(sym) {
		return "biquote", "biquote"
	}
	if !market.IsListed(sym) {
		ex, _ := market.ExchangeOf(sym)
		return ex.Name, ex.Name
	}
	v, ok := indexVenues[sym]
	prefix, _, _ := strings.Cut(sym, ":")
	if !ok {
		v = venues[prefix]
	}
	return cmp.Or(v.exchange, prefix), sourceOf(sym)
}

// sourceOf is where the prices of a listed market come from.
func sourceOf(sym string) string {
	switch {
	case market.IsNextFuture(sym):
		return "Sina"
	case market.IsEastmoney(sym):
		return "Eastmoney"
	case market.IsCnFuture(sym):
		return "TqSdk"
	}
	return "Yahoo Finance"
}

// localInstruments are the markets known without a list from anywhere.
var localInstruments = sync.OnceValue(func() []market.Instrument {
	return slices.Concat(market.Futures, market.NextFutures, market.Indices, market.Forex, market.PopularOnly())
})

// pairList is what one exchange trades, spot pairs or perpetuals.
type pairList struct {
	list  []market.Ticker
	tried time.Time
	ready chan struct{} // closed when the request under way is done
}

const (
	pairsAge   = 24 * time.Hour
	pairsRetry = 5 * time.Minute
	pairsWait  = 5 * time.Second
)

// pairs is the list of one exchange. One that is not there yet is fetched,
// and waited for if wait is set.
func (s *searcher) pairs(ctx context.Context, ex market.Exchange, perp, wait bool) []market.Ticker {
	feed := ex.Spot
	key := ex.Name
	if perp {
		feed, key = ex.Perp, ex.Name+".P"
	}
	if feed == nil {
		return nil
	}
	s.mu.Lock()
	l := s.crypto[key]
	if l == nil {
		l = &pairList{}
		s.crypto[key] = l
	}
	age := time.Since(l.tried)
	if l.ready == nil && (age >= pairsAge || l.list == nil && age >= pairsRetry) {
		l.ready, l.tried = make(chan struct{}), time.Now()
		go s.fetchPairs(l, feed(s.p.HTTP))
	}
	list, ready := l.list, l.ready
	s.mu.Unlock()
	if list != nil || ready == nil || !wait {
		return list
	}
	timer := time.NewTimer(pairsWait)
	defer timer.Stop()
	select {
	case <-ready:
	case <-timer.C:
	case <-ctx.Done():
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return l.list
}

func (s *searcher) fetchPairs(l *pairList, feed market.Crypto) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	got, err := feed.Tickers(ctx)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err == nil && len(got) > 0 {
		l.list = got
	}
	close(l.ready)
	l.ready = nil
}

// cryptoFor are the pairs to look through: those of Binance, Bitstamp and Bitget, and
// of a single exchange all it has.
func (s *searcher) cryptoFor(ctx context.Context, q SearchQuery) []market.Ticker {
	if q.Kind != "" && q.Kind != "crypto" {
		return nil
	}
	var out []market.Ticker
	if name := cmp.Or(q.Exchange, q.Source); name != "" {
		i := slices.IndexFunc(market.Exchanges, func(ex market.Exchange) bool { return ex.Name == name })
		if i < 0 || !q.fits(q.Kind, name, name) {
			return nil
		}
		var perps []market.Ticker
		var wg sync.WaitGroup
		wg.Go(func() { perps = s.pairs(ctx, market.Exchanges[i], true, true) })
		out = s.pairs(ctx, market.Exchanges[i], false, true)
		wg.Wait()
		return slices.Concat(out, perps)
	}
	// Only who asks for coins alone waits for lists that are not there yet: a
	// share is found without them, and an exchange may not answer at all.
	wait := q.Kind == "crypto"
	type ask struct {
		ex   market.Exchange
		perp bool
	}
	var asks []ask
	var wg sync.WaitGroup
	for _, ex := range market.Exchanges {
		if ex.Name != "Binance" && ex.Name != "Bitstamp" && ex.Name != "Bitget" {
			continue
		}
		for _, perp := range []bool{false, true} {
			if perp && ex.Name != "Bitget" {
				continue
			}
			asks = append(asks, ask{ex, perp})
		}
	}
	lists := make([][]market.Ticker, len(asks))
	for i, a := range asks {
		wg.Go(func() { lists[i] = s.pairs(ctx, a.ex, a.perp, wait) })
	}
	wg.Wait()
	for _, l := range lists {
		out = append(out, l...)
	}
	return out
}
