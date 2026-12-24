// Package provider wraps OpenBar's market package (candle/market) behind a
// small interface the server uses for bars, live bars, quotes and symbol
// search, so that tests can swap in a fake that never touches the network.
package provider

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"candle/market"
)

// Bar and Ticker are OpenBar's own types: Bar.T is the open time in Unix ms.
type (
	Bar    = market.Bar
	Ticker = market.Ticker
)

// SearchResult is one symbol search hit.
type SearchResult struct {
	Symbol string `json:"symbol"` // OpenBar's ID: "US:AAPL", "TVC:SPX", "BITSTAMP:BTCUSD"
	Code   string `json:"code"`   // what it reads as: "AAPL"
	Name   string `json:"name"`
	NameZh string `json:"nameZh,omitempty"`
	Kind   string `json:"kind"` // stock, fund, future, index, fx, crypto, spread
	// Exchange is where it is traded, "" for an expression.
	Exchange string `json:"exchange,omitempty"`
}

// Provider is everything the server needs from market data sources.
type Provider interface {
	// Klines returns up to limit bars opening at or before end (Unix ms, 0 =
	// now), oldest first. Fewer than limit means history begins there.
	// interval is a Series' key: a bar size and maybe a session.
	Klines(ctx context.Context, symbol, interval string, end int64, limit int) ([]Bar, error)
	// Stream calls fn with the newest bars until ctx ends or the source fails.
	Stream(ctx context.Context, symbol, interval string, fn func(bar Bar, closed bool, at int64)) error
	// Watch calls fn with quotes of symbols (all of one Group) until ctx ends
	// or the source fails.
	Watch(ctx context.Context, symbols []string, fn func(Ticker)) error
	// Search finds symbols by code or name.
	Search(ctx context.Context, q SearchQuery) ([]SearchResult, error)
	// Group is the upstream source a symbol's quotes come from; symbols of
	// one group are watched together in one upstream loop.
	Group(symbol string) string
	// Zone is the IANA time zone the symbol's trading days are counted in.
	Zone(symbol string) string
}

// ErrUnsupported is returned for symbols whose source needs credentials.
var ErrUnsupported = errors.New("this market's source needs an account and is not supported")

// Upstream is the real Provider, routing each symbol to the feed OpenBar
// desktop uses for it (see upstream/work/app.go feedOf).
type Upstream struct {
	HTTP   *http.Client
	yahoo  market.Yahoo
	backup market.Backup
	east   market.Eastmoney
	tq     *market.TqSdk
	bq     market.Biquote
	search *searcher
	infos  infoCache
	rolls  rollCache
}

// NewUpstream builds the real provider. cacheDir holds downloaded symbol
// lists for the search ("" keeps them in memory only).
func NewUpstream(cacheDir string) *Upstream {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.Proxy = http.ProxyFromEnvironment
	tr.MaxIdleConnsPerHost = 8
	c := &http.Client{Transport: Limited{Next: Noted{NewSteady(tr, 2*time.Second)}}, Timeout: 30 * time.Second, CheckRedirect: market.OwnRedirect}
	return NewUpstreamWithClient(cacheDir, c)
}

// NewUpstreamWithClient builds the real provider using the given HTTP client.
func NewUpstreamWithClient(cacheDir string, c *http.Client) *Upstream {
	p := &Upstream{
		HTTP:   c,
		backup: market.NewBackup(c),
		east:   market.Eastmoney{HTTP: c},
		tq:     &market.TqSdk{HTTP: c},
		bq:     market.Biquote{HTTP: c},
	}
	// The quotes and the charts share what the backup knows: a day's bar ends at
	// the price the watchlist shows.
	p.yahoo = market.NewYahoo(c)
	p.yahoo.Backup = p.backup
	p.search = newSearcher(p, cacheDir)
	return p
}

func (p *Upstream) feedOf(sym string) (market.Feed, error) {
	switch {
	case market.IsNextFuture(sym): // Yahoo has no such row
		return p.backup, nil
	case market.IsYahoo(sym):
		return p.yahoo, nil
	case market.IsEastmoney(sym):
		return p.east, nil
	case market.IsCnFuture(sym):
		return p.tq, nil
	case market.IsOanda(sym):
		return nil, ErrUnsupported
	case market.IsBiquote(sym):
		return p.bq, nil
	}
	ex, _ := market.ExchangeOf(sym)
	return ex.Feed(p.HTTP, sym), nil
}

// barFeed is the feed to ask for a series' bars, and the bar size to ask for.
func (p *Upstream) barFeed(symbol, interval string) (market.Feed, string, error) {
	size, session := SplitInterval(interval)
	f, err := p.feedOf(symbol)
	if err != nil {
		return nil, "", err
	}
	if market.IsNextFuture(symbol) {
		return alignedBackup{Backup: p.backup, session: session}, size, nil
	}
	if !market.IsYahoo(symbol) {
		return f, size, nil
	}
	// A copy still shares the cool-off after a failure with the others.
	y := p.yahoo
	y.ETH = session == SessionETH
	y.RTH = session == SessionRTH
	y.SplitsOnly = SplitsOnly(interval)
	backup := p.backup
	backup.SplitsOnly = y.SplitsOnly
	y.Backup = alignedBackup{Backup: backup, session: session}
	return y, size, nil
}

func (p *Upstream) Klines(ctx context.Context, symbol, interval string, end int64, limit int) ([]Bar, error) {
	if BackAdjusted(interval) {
		return BackKlines(ctx, symbol, interval, end, limit, p.Klines, p.rollsOf)
	}
	f, size, err := p.barFeed(symbol, interval)
	if err != nil {
		return nil, err
	}
	return f.Klines(ctx, symbol, size, end, limit)
}

func (p *Upstream) Stream(ctx context.Context, symbol, interval string, fn func(Bar, bool, int64)) error {
	if BackAdjusted(interval) {
		return BackStream(ctx, symbol, interval, fn, p.Klines, p.Stream, p.rollsOf)
	}
	f, size, err := p.barFeed(symbol, interval)
	if err != nil {
		return err
	}
	return f.Stream(ctx, symbol, size, fn)
}

func (p *Upstream) rollsOf(ctx context.Context, symbol string) ([]market.Roll, error) {
	return p.rolls.of(ctx, symbol, p.Rolls)
}

func (p *Upstream) Watch(ctx context.Context, symbols []string, fn func(Ticker)) error {
	if len(symbols) == 0 {
		<-ctx.Done()
		return ctx.Err()
	}
	f, err := p.feedOf(symbols[0])
	if err != nil {
		return err
	}
	if market.IsNextFuture(symbols[0]) || !market.IsYahoo(symbols[0]) {
		return f.Watch(ctx, symbols, fn)
	}

	// Yahoo's /v8/finance/spark returns close:null for CME futures (e.g. CME:NQ)
	// and some indices outside regular hours while still populating fulldayPrice.
	// Run a lightweight fallback loop for symbols omitted by upstream Yahoo.Watch.
	watchCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	var (
		fnMu   sync.Mutex
		seenMu sync.Mutex
		seen   = make(map[string]time.Time, len(symbols))
	)
	emit := func(t Ticker) {
		seenMu.Lock()
		seen[t.Symbol] = time.Now()
		seenMu.Unlock()
		fnMu.Lock()
		fn(t)
		fnMu.Unlock()
	}

	go func() {
		timer := time.NewTimer(1500 * time.Millisecond)
		defer timer.Stop()
		for {
			select {
			case <-watchCtx.Done():
				return
			case <-timer.C:
			}
			cutoff := time.Now().Add(-20 * time.Second)
			var missing []string
			seenMu.Lock()
			for _, sym := range symbols {
				if ts, ok := seen[sym]; !ok || ts.Before(cutoff) {
					missing = append(missing, sym)
				}
			}
			seenMu.Unlock()

			if len(missing) > 0 {
				qctx, qcancel := context.WithTimeout(watchCtx, 10*time.Second)
				var recovered []Ticker
				if !p.yahoo.Resting() {
					recovered = p.fetchYahooFulldayQuotes(qctx, missing)
				}
				gotMap := make(map[string]bool, len(recovered))
				for _, t := range recovered {
					gotMap[t.Symbol] = true
					emit(t)
				}
				// Secondary fallback: last 2 daily bars for up to 5 still-missing symbols.
				tried := 0
				for _, sym := range missing {
					if gotMap[sym] || tried >= 5 || qctx.Err() != nil {
						continue
					}
					tried++
					bars, kerr := p.Klines(qctx, sym, "1d", 0, 2)
					if t, ok := quoteOfDays(sym, bars, time.Now()); kerr == nil && ok {
						emit(t)
					}
				}
				qcancel()
			}
			timer.Reset(25 * time.Second)
		}
	}()

	return f.Watch(watchCtx, symbols, emit)
}

func (p *Upstream) fetchYahooFulldayQuotes(ctx context.Context, symbols []string) []Ticker {
	var out []Ticker
	for i := 0; i < len(symbols); i += 20 {
		chunk := symbols[i:min(i+20, len(symbols))]
		var tickers []string
		byTicker := map[string]string{}
		for _, id := range chunk {
			if in, ok := market.InstrumentOf(id); ok && market.IsYahoo(id) {
				tickers = append(tickers, in.Ticker)
				byTicker[in.Ticker] = id
			}
		}
		if len(tickers) == 0 {
			continue
		}
		q := url.Values{"symbols": {strings.Join(tickers, ",")}, "range": {"1d"}, "interval": {"1d"}}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://query1.finance.yahoo.com/v8/finance/spark?"+q.Encode(), nil)
		if err != nil {
			continue
		}
		req.Header.Set("User-Agent", "Mozilla/5.0")
		resp, err := p.HTTP.Do(req)
		if err != nil {
			continue
		}
		body, rerr := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		resp.Body.Close()
		if rerr != nil || resp.StatusCode != http.StatusOK {
			continue
		}
		if got, err := parseYahooFulldaySpark(body, byTicker); err == nil {
			out = append(out, got...)
		}
	}
	return out
}

// quoteOfDays makes a quote of the last two days. It is of the time the last of
// them was over, not of now, unless that is still going on.
func quoteOfDays(sym string, bars []Bar, now time.Time) (Ticker, bool) {
	if len(bars) == 0 || !(bars[len(bars)-1].C > 0) {
		return Ticker{}, false
	}
	last := bars[len(bars)-1]
	t := Ticker{Symbol: sym, Last: last.C, Open: last.O, At: min(last.T+24*3_600_000, now.UnixMilli())}
	if _, closes, ok := market.USSessionOf(last.T + 3_600_000); ok && usHours(sym) {
		t.At = min(closes, now.UnixMilli())
	}
	if len(bars) >= 2 && bars[len(bars)-2].C > 0 {
		t.Open = bars[len(bars)-2].C
	}
	if t.Open <= 0 {
		t.Open = t.Last
	}
	return t, true
}

func usHours(sym string) bool { return market.IsUSStock(sym) || market.IsUSIndex(sym) }

// Outdated is whether a price traded at (Unix ms) says nothing of now: the
// market has traded since for longer than its source is late. The close of
// yesterday is outdated once today's session is ten minutes old, and is the
// price of now all night. It only judges where the hours are known, New York's.
func Outdated(sym string, at int64, now time.Time) bool {
	if at <= 0 || !usHours(sym) && sym != "CBOE:VIX" {
		return false
	}
	late := 10 * time.Minute
	if in, ok := market.InstrumentOf(sym); ok {
		late += in.Delay
	}
	open, closes, ok := market.USSessionOf(now.UnixMilli())
	since := min(now.UnixMilli(), closes) - late.Milliseconds()
	if !ok || since < open {
		since = market.LastUSClose(now.UnixMilli()) - late.Milliseconds()
	}
	return at < since
}

// PriceAllDay is the price of t for one who counts the hours before and after
// the regular ones in: in those only a price of them, in the regular ones only
// one of theirs, and none while the market is closed.
func PriceAllDay(t Ticker, now time.Time) (float64, bool) {
	if !market.IsUSStock(t.Symbol) {
		return 0, false
	}
	if _, from, _, ok := market.USExtended(now.UnixMilli()); ok {
		return t.Ext.Price, t.Ext.Price > 0 && t.Ext.At >= from
	}
	open, closes, ok := market.USSessionOf(now.UnixMilli())
	if !ok || now.UnixMilli() < open || now.UnixMilli() >= closes || t.At > 0 && t.At < open || Outdated(t.Symbol, t.At, now) {
		return 0, false
	}
	return t.Last, t.Last > 0
}

// parseYahooFulldaySpark extracts quotes from Yahoo's /v8/finance/spark using
// close[] when available and falling back to fulldayPrice (present on futures
// such as NQ=F and indices like DX-Y.NYB when close is null off-session).
func parseYahooFulldaySpark(body []byte, byTicker map[string]string) ([]Ticker, error) {
	return market.ParseSpark(body, byTicker, true)
}

func (p *Upstream) Search(ctx context.Context, q SearchQuery) ([]SearchResult, error) {
	return p.search.find(ctx, q)
}

// Group splits symbols by source as OpenBar's byFeed does.
func (p *Upstream) Group(n string) string {
	switch {
	case market.IsNextFuture(n):
		return "sina"
	case market.IsYahoo(n):
		return "yahoo"
	case market.IsEastmoney(n):
		return "east"
	case market.IsCnFuture(n):
		return "cnfuture"
	case market.IsOanda(n):
		return "oanda"
	case market.IsBiquote(n):
		return "biquote"
	}
	ex, _ := market.ExchangeOf(n)
	if market.IsPerp(n) {
		return "crypto:" + ex.Name + ".P"
	}
	return "crypto:" + ex.Name
}

func (p *Upstream) Zone(sym string) string { return ZoneOf(sym) }

// ZoneOf is the time zone sym's trading days are counted in: the
// exchange's for listed markets (New York when OpenBar leaves it unset),
// UTC for crypto.
func ZoneOf(sym string) string {
	sym = BaseSymbol(sym)
	if !market.IsListed(sym) {
		return "UTC"
	}
	in, ok := market.InstrumentOf(sym)
	if !ok || in.Loc == nil {
		return "America/New_York"
	}
	name := in.Loc.String()
	if name == "" || name == "Local" || strings.HasPrefix(name, "UTC") && name != "UTC" {
		return "America/New_York"
	}
	return name
}
