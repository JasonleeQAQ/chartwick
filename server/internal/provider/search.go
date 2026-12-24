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
// stocks), the large stocks of Hong Kong, China, Tokyo and Seoul, Nasdaq's
// full list of US stocks and ETFs (downloaded once a week),
// the crypto exchanges' pairs (Binance and Bitstamp, others when only theirs
// are asked for, refreshed daily) and
// Yahoo's search for names.
type searcher struct {
	p        *Upstream
	cacheDir string

	mu        sync.Mutex
	local     []market.Instrument
	us        []market.Instrument
	usEntries []entry // of us, made by the first search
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
			s.us, s.usEntries, s.venues = list, nil, venues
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
	q := plain(query.Text)
	if q == "" {
		return []SearchResult{}, nil
	}
	s.loadUS()
	// Yahoo's search runs meanwhile, for names the lists do not hold, and for an ISIN or a CUSIP. It
	// has stocks and funds only, and refuses Chinese.
	yc := make(chan []market.Instrument, 1)
	if query.stocks() && !market.HasHan(q) {
		go func() { yc <- s.yahooSearch(ctx, q) }()
	} else {
		yc <- nil
	}
	crypto := s.cryptoFor(ctx, query)

	s.mu.Lock()
	if len(s.usEntries) != len(s.us) {
		s.usEntries = entriesOf(s.us)
	}
	us, venues := s.usEntries, s.venues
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
	meant := abroadOf(q)
	is := func(id string) bool {
		return slices.ContainsFunc(meant, func(m market.Instrument) bool { return m.ID == id })
	}
	ask := askedOf(q)
	for i, list := range [][]entry{localEntries(), us, abroadEntries()} {
		for n := range list {
			in, r := &list[n].in, list[n].rank(ask)
			pop := in.Rank
			switch {
			case is(in.ID):
				r = 0
			case r < 0:
				continue
			}
			switch {
			case i == 2 && n < 31: // as well known as the popular ones of the US; the code of the last is an index's too
				pop = 20 + n
			case i == 2:
				pop = abroadRank + n
			case r > 1 && (in.Index || in.Future): // by its name the thing itself comes before the funds on it
				pop = 1
			}
			add(hit{r: resultOf(*in), rank: r, pop: pop})
		}
	}
	for _, e := range entriesOf(spots) {
		if r := e.rank(ask); r >= 0 {
			add(hit{r: resultOf(e.in), rank: r, pop: 1000}) // after the futures of an exchange
		}
	}
	coins := map[string]int{}
	for base, n := range coinEntries() {
		if r := n.rank(ask); r >= 0 {
			coins[base] = r
		}
	}
	for _, t := range crypto {
		code := market.Code(t.Symbol)
		base, _ := pairOf(code)
		r := rankPair(t.Symbol, ask.code)
		if r >= 0 { // a stock's code comes before the same one of a pair
			r++
		} else if len(coins) > 0 {
			if named, ok := coins[base]; ok {
				r = named
			}
		}
		if r >= 0 {
			add(hit{r: pairResult(t.Symbol, code), rank: r, pop: metals[base], vol: dollars(code, t.QuoteVolume)})
		}
	}
	select {
	case got := <-yc:
		for i, in := range got {
			r := entriesOf(got[i : i+1])[0].rank(ask)
			if r < 0 {
				r = 5
			}
			add(hit{r: resultOf(in), rank: r, pop: abroadRank + i})
		}
	case <-ctx.Done():
	}
	// A code that no list has may still be one.
	for _, in := range meant {
		add(hit{r: resultOf(in), rank: 2, pop: 2 * abroadRank})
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

// abroadRank is after all US stocks: 0 counts as 999.
const abroadRank = 1000

// pairResult names a pair of coins: Bitcoin / USDT.
func pairResult(sym, code string) SearchResult {
	base, quote := pairOf(code)
	r := SearchResult{Symbol: sym, Code: code, Name: exchangeName(sym), Kind: "crypto"}
	if base != "" {
		r.Name = cmp.Or(coinNames[base], base) + " / " + quote
		if zh := market.ZhNames[base].Zh; zh != "" {
			r.NameZh = zh + " / " + quote
		}
	}
	if market.IsPerp(sym) {
		r.Code += ".P"
		if base != "" {
			r.Name += " perpetual"
		}
	}
	return r
}

// plain turns the letters and signs of a Chinese keyboard into those of codes.
func plain(q string) string {
	return strings.Join(strings.Fields(strings.Map(func(r rune) rune {
		switch {
		case r >= 0xff01 && r <= 0xff5e:
			return r - 0xff01 + '!'
		case r == '。':
			return '.'
		case r == '、', r == '÷':
			return '/'
		case r == '×':
			return '*'
		}
		return r
	}, q)), " ")
}

func resultOf(in market.Instrument) SearchResult {
	kind := "stock"
	switch {
	case in.Fund:
		kind = "fund"
	case in.Future:
		kind = "future"
	case in.Index:
		kind = "index"
	case in.FX:
		kind = "fx"
	}
	en, zh := namesOf(in)
	return SearchResult{Symbol: in.ID, Code: in.Code, Name: cmp.Or(en, zh), NameZh: zh, Kind: kind}
}

var norm = strings.NewReplacer("/", "", "-", "", " ", "", ".", "")

// rankCode: 0 exact, 1 prefix, 2 contains, -1 no match; both in upper case and without signs.
func rankCode(code, q string) int {
	switch {
	case q == "":
		return -1
	case code == q:
		return 0
	case strings.HasPrefix(code, q):
		return 1
	case len(q) >= 2 && strings.Contains(code, q):
		return 2
	}
	return -1
}

// rankPair also takes a perpetual with its ending (BTCUSDT.P) and a pair with
// its exchange (BITGET:BTC).
func rankPair(symbol, q string) int {
	code := market.Code(symbol)
	if strings.Contains(q, ":") {
		return rankCode(norm.Replace(symbol), q)
	}
	if r := rankCode(code, q); r >= 0 || !market.IsPerp(symbol) {
		return r
	}
	return rankCode(code+"P", q)
}

// known is sym in the lists already loaded.
func (s *searcher) known(sym string) (market.Instrument, bool) {
	s.loadUS()
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, list := range [][]market.Instrument{s.local, s.us, abroadStocks()} {
		if i := slices.IndexFunc(list, func(in market.Instrument) bool { return in.ID == sym }); i >= 0 && list[i].Name+list[i].Alias != "" {
			return list[i], true
		}
	}
	return market.Instrument{}, false
}
