package markets

import (
	"cmp"
	"context"
	"log"
	"math"
	"slices"
	"strings"
	"sync"
	"time"

	"candle/market"
)

const (
	pairsAge  = time.Minute
	pairsKeep = 10 * time.Minute // what an exchange said longer ago is not shown
)

// PairSource gives all pairs of an exchange of market.Exchanges, those of coins
// or its perpetuals.
type PairSource interface {
	Pairs(ctx context.Context, exchange string, perp bool) ([]market.Ticker, error)
}

// oneHost are the exchanges that give both lists at the same address: a refusal
// of one is a refusal of both.
var oneHost = map[string]bool{"Bybit": true, "Bitget": true, "Bitstamp": true}

// pairFeed is one list of an exchange.
type pairFeed struct {
	venue string
	perp  bool
	got   []market.Ticker
	at    int64 // Unix ms, when it was asked for
	down  Outage
}

// PairTable has the pairs of the exchanges, asked for while someone looks. An
// exchange that refuses takes only its own with it.
type PairTable struct {
	src PairSource
	now func() time.Time

	ctx  context.Context
	stop context.CancelFunc
	wg   sync.WaitGroup

	mu    sync.Mutex
	feeds []*pairFeed
	busy  map[string]bool // by exchange: one request at a time
	step  chan struct{}   // closed when a list was read or refused
	rows  []Row           // of all feeds, nil when one has changed
}

func OpenPairs(src PairSource, now func() time.Time) *PairTable {
	if now == nil {
		now = time.Now
	}
	ctx, stop := context.WithCancel(context.Background())
	t := &PairTable{src: src, now: now, ctx: ctx, stop: stop, busy: map[string]bool{}, step: make(chan struct{})}
	for _, ex := range market.Exchanges {
		if ex.Spot != nil {
			t.feeds = append(t.feeds, &pairFeed{venue: ex.Name})
		}
		if ex.Perp != nil {
			t.feeds = append(t.feeds, &pairFeed{venue: ex.Name, perp: true})
		}
	}
	return t
}

func (t *PairTable) Close() {
	t.stop()
	t.wg.Wait()
}

func (f *pairFeed) old(now int64) bool {
	return now-f.at >= pairsAge.Milliseconds() && now >= f.down.Until
}

// look asks the exchanges whose lists are old.
func (t *PairTable) look() {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.ctx.Err() != nil {
		return
	}
	now := t.now().UnixMilli()
	for _, f := range t.feeds {
		if f.old(now) && !t.busy[f.venue] {
			t.busy[f.venue] = true
			t.wg.Go(func() { t.read(f.venue) })
		}
	}
}

func (t *PairTable) read(venue string) {
	for _, f := range t.feeds {
		if f.venue != venue {
			continue
		}
		t.mu.Lock()
		now := t.now().UnixMilli()
		skip := !f.old(now) || t.ctx.Err() != nil
		t.mu.Unlock()
		if skip {
			continue
		}
		ctx, cancel := context.WithTimeout(t.ctx, 30*time.Second)
		got, err := t.src.Pairs(ctx, venue, f.perp)
		cancel()
		t.mu.Lock()
		switch {
		case err == nil && len(got) > 0:
			f.got, f.at, f.down = got, now, Outage{}
		case t.ctx.Err() == nil:
			wait := restAfter(f.down.Times)
			f.down = Outage{Until: t.now().Add(wait).UnixMilli(), Times: f.down.Times + 1}
			if oneHost[venue] {
				for _, other := range t.feeds {
					if other.venue == venue {
						other.down = f.down
					}
				}
			}
			log.Printf("markets pairs %s perp=%v err=%v next=%s", venue, f.perp, err, wait)
		}
		t.rows = nil
		t.told()
		t.mu.Unlock()
	}
	t.mu.Lock()
	delete(t.busy, venue)
	t.told()
	t.mu.Unlock()
}

func (t *PairTable) told() {
	close(t.step)
	t.step = make(chan struct{})
}

// quotes are what coins are priced in, the longer ones first where one ends
// with another.
var quotes = []string{
	"FDUSD", "RLUSD", "BUSD", "TUSD", "USDT", "USDC", "USDE", "USDF", "USDG", "USDS", "USD1", "USD", "EURCV", "EURC", "EURI", "EUR", "GBP", "JPY", "TRY", "BRL", "AUD",
	"MXN", "PLN", "RON", "CZK", "ARS", "ZAR", "UAH", "IDR", "COP", "THB", "AED", "KZT", "VND", "BTC", "ETH", "BNB", "SOL", "XRP", "U",
}

// quoteOf is what the pair is priced in, "" when that cannot be told.
func quoteOf(code string) string {
	for _, q := range quotes {
		if base, ok := strings.CutSuffix(code, q); ok && base != "" {
			return q
		}
	}
	return ""
}

func isDollar(quote string) bool {
	return strings.Contains(quote, "USD") || quote == "U"
}

// worths are the prices in dollars of what pairs are priced in, by the pairs
// themselves: BTCUSDT, or USDTTRY turned round; of several the one traded most.
func worths(all []market.Ticker) map[string]float64 {
	out, by := map[string]float64{}, map[string]float64{}
	for _, q := range quotes {
		if isDollar(q) {
			out[q] = 1
		}
	}
	for _, x := range all {
		if market.IsPerp(x.Symbol) || !(x.Last > 0) || math.IsInf(x.Last, 0) {
			continue
		}
		code := market.Code(x.Symbol)
		quote := quoteOf(code)
		base := strings.TrimSuffix(code, quote)
		coin, worth, dollars := base, x.Last, x.QuoteVolume
		if !isDollar(quote) {
			coin, worth, dollars = quote, 1/x.Last, x.QuoteVolume/x.Last
			if base != "USDT" && base != "USDC" {
				continue
			}
		}
		if !isDollar(coin) && slices.Contains(quotes, coin) && dollars > by[coin] {
			out[coin], by[coin] = worth, dollars
		}
	}
	return out
}

func pairRow(x market.Ticker, venue string, at int64, worth map[string]float64) Row {
	code := market.Code(x.Symbol)
	quote := quoteOf(code)
	r := Row{Symbol: x.Symbol, Name: venue, Venue: venue, Sector: "spot", Industry: quote, Quote: quote,
		Price: num(x.Last), Pct: percent(x.Last, x.Open), High: num(x.High), Low: num(x.Low), Turnover: num(x.QuoteVolume * worth[quote]), At: at / 1000,
		CoinNumbers: &CoinNumbers{Code: code}}
	if market.IsPerp(x.Symbol) {
		r.Sector = "perp"
	}
	if x.Low > 0 && x.High >= x.Low {
		r.Range = known(round2((x.High - x.Low) / x.Low * 100))
	}
	return r
}

// table is every row of the lists that are not too old, and when the oldest of
// those was read. The caller holds t.mu.
func (t *PairTable) table(now int64) (rows []Row, asOf int64, sources, without []string) {
	var all []market.Ticker
	changed := t.rows == nil
	for _, f := range t.feeds {
		if f.at > 0 && now-f.at >= pairsKeep.Milliseconds() {
			f.got, f.at, changed = nil, 0, true
		}
		if f.at == 0 {
			if !slices.Contains(without, f.venue) {
				without = append(without, f.venue)
			}
			continue
		}
		if asOf == 0 || f.at < asOf {
			asOf = f.at
		}
		if !slices.Contains(sources, f.venue) {
			sources = append(sources, f.venue)
		}
		all = append(all, f.got...)
	}
	if changed {
		worth := worths(all)
		t.rows = make([]Row, 0, len(all))
		for _, f := range t.feeds {
			for _, x := range f.got {
				t.rows = append(t.rows, pairRow(x, f.venue, f.at, worth))
			}
		}
	}
	return slices.Clone(t.rows), asOf, sources, without
}

// List answers q from the table, as Store.Stocks does.
func (t *PairTable) List(ctx context.Context, q Query) Reply {
	t.look()
	late := time.After(firstWait)
	t.mu.Lock()
	for over := false; !over && len(t.busy) > 0 && !slices.ContainsFunc(t.feeds, func(f *pairFeed) bool { return f.at > 0 }); {
		step := t.step
		t.mu.Unlock()
		select {
		case <-step:
		case <-ctx.Done():
			over = true
		case <-late:
			over = true
		}
		t.mu.Lock()
	}
	now := t.now().UnixMilli()
	rows, asOf, sources, without := t.table(now)
	out := Reply{State: "ok", Count: len(rows), AsOf: asOf / 1000, Sources: sources}
	for _, f := range t.feeds {
		if f.at == 0 && f.down.Until > now && (out.Next == 0 || f.down.Until/1000 < out.Next) {
			out.Next = f.down.Until / 1000
		}
	}
	switch {
	case len(without) == 0:
	case slices.ContainsFunc(t.feeds, func(f *pairFeed) bool { return f.at == 0 && f.down.Until <= now }):
		out.State = "reading" // also while one that has refused is asked again
	case len(rows) == 0:
		out.State = "unavailable"
	default:
		out.Without = without
	}
	t.mu.Unlock()
	q.Sort = cmp.Or(q.Sort, "turnover")
	return q.answer(out, rows)
}
