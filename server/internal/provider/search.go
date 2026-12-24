package provider

import (
	"cmp"
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"candle/market"
)

// searcher finds symbols the way OpenBar desktop's search does, without its
// UI: the local tables (CME futures, indices, currency pairs, popular US
// stocks), Nasdaq's full list of US stocks and ETFs (downloaded once a week),
// the crypto exchanges' pairs (Binance and Bitstamp, others when only theirs
// are asked for, refreshed daily) and
// Yahoo's search for names.
type searcher struct {
	p        *Upstream
	cacheDir string

	mu        sync.Mutex
	local     []market.Instrument
	us        []market.Instrument
	usLoading bool
	usTried   time.Time
	crypto    map[string]*pairList           // by the exchange's name, ".P" added for perpetuals
	venues    map[string]string              // by symbol, where a US security is listed
	yahoo     map[string][]market.Instrument // per query, small
}

func newSearcher(p *Upstream, cacheDir string) *searcher {
	return &searcher{
		p:        p,
		cacheDir: cacheDir,
		local:    localInstruments(),
		crypto:   map[string]*pairList{},
		yahoo:    map[string][]market.Instrument{},
	}
}

const usListAge = 7 * 24 * time.Hour

// loadUS reads Nasdaq's list from the cache dir or downloads it, in the
// background; the search uses what it has meanwhile.
func (s *searcher) loadUS() {
	s.mu.Lock()
	if s.us != nil || s.usLoading || time.Since(s.usTried) < 10*time.Minute {
		s.mu.Unlock()
		return
	}
	s.usLoading, s.usTried = true, time.Now()
	s.mu.Unlock()
	go func() {
		var list []market.Instrument
		var venues map[string]string
		file := ""
		if s.cacheDir != "" {
			file = filepath.Join(s.cacheDir, "us-symbols.txt")
		}
		fresh := false
		if file != "" {
			if fi, err := os.Stat(file); err == nil {
				if data, err := os.ReadFile(file); err == nil {
					list, _ = market.ParseUSList(data)
					venues = usVenues(data)
					fresh = list != nil && time.Since(fi.ModTime()) < usListAge
				}
			}
		}
		if !fresh {
			ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
			data, err := market.USList(ctx, s.p.HTTP)
			cancel()
			if err == nil {
				if got, err := market.ParseUSList(data); err == nil {
					list, venues = got, usVenues(data)
					if file != "" {
						_ = os.MkdirAll(filepath.Dir(file), 0o700)
						_ = writeFileAtomic(file, data)
					}
				}
			}
		}
		s.mu.Lock()
		s.usLoading = false
		if list != nil {
			s.us, s.venues = list, venues
		}
		s.mu.Unlock()
	}()
}

func (s *searcher) yahooSearch(ctx context.Context, q string) []market.Instrument {
	key := strings.ToUpper(q)
	s.mu.Lock()
	got, ok := s.yahoo[key]
	s.mu.Unlock()
	if ok {
		return got
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	got, err := s.p.yahoo.Search(ctx, q)
	if err != nil {
		return nil
	}
	s.mu.Lock()
	if len(s.yahoo) > 256 {
		clear(s.yahoo)
	}
	s.yahoo[key] = got
	s.mu.Unlock()
	return got
}

type hit struct {
	r    SearchResult
	rank int
	vol  float64
	pop  int
}

func (s *searcher) find(ctx context.Context, query SearchQuery) ([]SearchResult, error) {
	q := strings.TrimSpace(query.Text)
	if q == "" {
		return []SearchResult{}, nil
	}
	s.loadUS()
	// Yahoo's search runs meanwhile, for names the lists do not hold. It has US stocks only.
	yc := make(chan []market.Instrument, 1)
	if query.usStocks() {
		go func() { yc <- s.yahooSearch(ctx, q) }()
	} else {
		yc <- nil
	}
	crypto := s.cryptoFor(ctx, query)

	s.mu.Lock()
	local, us, venues := s.local, s.us, s.venues
	s.mu.Unlock()

	seen := map[string]int{}
	var hits []hit
	add := func(h hit) {
		exchange, source := placeOf(h.r.Symbol)
		if h.r.Exchange = cmp.Or(venues[h.r.Symbol], exchange); !query.fits(h.r.Kind, h.r.Exchange, source) {
			return
		}
		if i, ok := seen[h.r.Symbol]; ok {
			if h.rank < hits[i].rank {
				hits[i].rank = h.rank
			}
			if hits[i].r.Name == "" && h.r.Name != "" {
				hits[i].r.Name = h.r.Name
			}
			return
		}
		seen[h.r.Symbol] = len(hits)
		hits = append(hits, h)
	}
	for _, in := range local {
		if r := rankInstrument(in, q); r >= 0 {
			add(hit{r: resultOf(in), rank: r, pop: in.Rank})
		}
	}
	for _, in := range spots {
		if r := rankInstrument(in, q); r >= 0 {
			add(hit{r: SearchResult{Symbol: in.ID, Code: in.Code, Name: in.Name, Kind: "fx"}, rank: r, pop: 1})
		}
	}
	for _, in := range us {
		if r := rankInstrument(in, q); r >= 0 {
			add(hit{r: resultOf(in), rank: r, pop: in.Rank})
		}
	}
	for _, t := range crypto {
		code := market.Code(t.Symbol)
		if r := rankPair(t.Symbol, q); r >= 0 {
			if market.IsPerp(t.Symbol) {
				code += ".P"
			}
			add(hit{r: SearchResult{Symbol: t.Symbol, Code: code, Name: exchangeName(t.Symbol), Kind: "crypto"}, rank: r + 1, vol: dollars(market.Code(t.Symbol), t.QuoteVolume)})
		}
	}
	select {
	case got := <-yc:
		for i, in := range got {
			r := rankInstrument(in, q)
			if r < 0 {
				r = 5
			}
			add(hit{r: resultOf(in), rank: r, pop: 1000 + i})
		}
	case <-ctx.Done():
	}
	slices.SortStableFunc(hits, func(a, b hit) int {
		if c := cmp.Compare(a.rank, b.rank); c != 0 {
			return c
		}
		// popular first (Rank 1 is the most looked up; 0 is none)
		pa, pb := a.pop, b.pop
		if pa == 0 {
			pa = 999
		}
		if pb == 0 {
			pb = 999
		}
		if c := cmp.Compare(pa, pb); c != 0 {
			return c
		}
		if c := cmp.Compare(b.vol, a.vol); c != 0 {
			return c
		}
		return cmp.Compare(len(a.r.Code), len(b.r.Code))
	})
	limit := query.Limit
	if limit <= 0 || limit > 50 {
		limit = 30
	}
	out := make([]SearchResult, 0, min(limit, len(hits)))
	for _, h := range hits[:min(limit, len(hits))] {
		out = append(out, h.r)
	}
	return out, nil
}

// dollars is what a pair traded, if it is counted in dollars. A trillion
// rupiah would come before every other pair.
func dollars(code string, volume float64) float64 {
	for _, q := range []string{"USDT", "USDC", "USD"} {
		if strings.HasSuffix(code, q) {
			return volume
		}
	}
	return 0
}

func exchangeName(id string) string {
	ex, _ := market.ExchangeOf(id)
	if market.IsPerp(id) {
		return ex.Name + " perpetual"
	}
	return ex.Name
}

func resultOf(in market.Instrument) SearchResult {
	kind := "stock"
	switch {
	case in.Future:
		kind = "future"
	case in.Index:
		kind = "index"
	case in.FX:
		kind = "fx"
	}
	name := in.Name
	if in.Alias != "" && !market.HasHan(in.Alias) && market.HasHan(name) {
		name = in.Alias // an English name where OpenBar shows a Chinese one
	}
	return SearchResult{Symbol: in.ID, Code: in.Code, Name: name, Kind: kind}
}

var norm = strings.NewReplacer("/", "", "-", "", " ", "", ".", "")

// rankCode: 0 exact, 1 prefix, 2 contains, -1 no match.
func rankCode(code, q string) int {
	c := strings.ToUpper(norm.Replace(code))
	qq := strings.ToUpper(norm.Replace(q))
	switch {
	case qq == "":
		return -1
	case c == qq:
		return 0
	case strings.HasPrefix(c, qq):
		return 1
	case len(qq) >= 2 && strings.Contains(c, qq):
		return 2
	}
	return -1
}

// rankPair also takes a perpetual with its ending (BTCUSDT.P) and a pair with
// its exchange (BITGET:BTC).
func rankPair(symbol, q string) int {
	if strings.Contains(q, ":") {
		return rankCode(symbol, q)
	}
	code := market.Code(symbol)
	if r := rankCode(code, q); r >= 0 || !market.IsPerp(symbol) {
		return r
	}
	return rankCode(code+".P", q)
}

// rankInstrument also matches names (a word starting with the query) and
// Chinese aliases: 3 name start, 4 a later word of the name.
func rankInstrument(in market.Instrument, q string) int {
	r := rankCode(in.Code, q)
	if r == 0 || r == 1 {
		return r
	}
	uq := strings.ToUpper(strings.Join(strings.Fields(q), " "))
	for _, a := range strings.Fields(in.Alias) {
		if strings.EqualFold(a, q) {
			return 1
		}
	}
	if market.HasHan(uq) && (strings.Contains(in.Name, uq) || strings.Contains(in.Alias, uq)) {
		return 1
	}
	if r >= 0 {
		return r
	}
	if len(uq) < 2 {
		return -1
	}
	name := strings.ToUpper(in.Name + " " + in.Alias)
	for at := 0; at < len(name); {
		i := strings.Index(name[at:], uq)
		if i < 0 {
			return -1
		}
		i += at
		if i == 0 {
			return 3
		}
		if b := name[i-1]; !(b >= 'A' && b <= 'Z' || b >= '0' && b <= '9') {
			return 4
		}
		at = i + 1
	}
	return -1
}

// known is sym in the lists already loaded.
func (s *searcher) known(sym string) (market.Instrument, bool) {
	s.loadUS()
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, list := range [][]market.Instrument{s.local, s.us} {
		if i := slices.IndexFunc(list, func(in market.Instrument) bool { return in.ID == sym }); i >= 0 && list[i].Name != "" {
			return list[i], true
		}
	}
	return market.Instrument{}, false
}
