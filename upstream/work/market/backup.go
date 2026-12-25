package market

import (
	"cmp"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/text/encoding/simplifiedchinese"
	_ "time/tzdata" // the exchanges' clocks on machines without a Go install
)

// Backup is the no-key quote and bar source used when Yahoo cannot answer
// (it answers many data centres with 429). The endpoints are the public ones
// SnowView uses (github.com/kaitoX2024/snowview): Sina has US stocks, the
// main CME futures and currency pairs, Naver has Korean and Japanese stocks
// and the indices, Cboe has VIX's daily bars. None of them needs an OpenD or
// an account. They are free, unofficial endpoints and can change or throttle
// without notice, exactly as Yahoo's do.
//
// A Backup never replaces Yahoo in the app's feed list: Yahoo asks it only
// when one of its own requests fails, so the prices keep the same OpenBar
// symbols, ticks and chart conventions either way.
type Backup struct {
	HTTP  *http.Client
	Every time.Duration // how often Stream and Watch ask again, 5 and 10s by default
	// qfq caches Sina's 前复权 factors per US symbol. A pointer keeps copies
	// of Backup (Yahoo hands one to every chart) sharing the same cache.
	qfq *sinaQfqCache
	// now is what the copies share of the last answers, nil for a Backup that
	// asks anew each time (backup_now.go).
	now *backupNow
	// Clock is the time, nil for the real one.
	Clock func() time.Time
	// SplitsOnly is Yahoo's: the older prices of a US stock with the dividends
	// left in them.
	SplitsOnly bool
}

var (
	_ Feed        = Backup{}
	_ yahooBackup = Backup{}
)

// NewBackup is the app's backup source, with the shared 前复权 factor cache
// ready before Yahoo copies it into its charts.
func NewBackup(h *http.Client) Backup {
	return Backup{HTTP: h, qfq: newSinaQfqCache(), now: newBackupNow()}
}

// yahooBackup is the small part of Feed Yahoo leans on when its own endpoint
// fails. Keeping it an interface lets the tests inject a fake backup.
type yahooBackup interface {
	Has(id string) bool
	Klines(ctx context.Context, symbol, interval string, end int64, limit int) ([]Bar, error)
	Stream(ctx context.Context, symbol, interval string, fn func(bar Bar, closed bool, at int64)) error
	Quotes(ctx context.Context, ids []string) ([]Ticker, error)
	Watch(ctx context.Context, symbols []string, fn func(Ticker)) error
	Symbols(ctx context.Context, names ...string) ([]Symbol, error)
	Search(ctx context.Context, query string) ([]Instrument, error)
}

const (
	sinaRef  = "https://finance.sina.com.cn"
	naverRef = "https://m.stock.naver.com/"
	sinaUA   = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36"
)

type backupKind uint8

const (
	backupUS         backupKind = iota // a New York stock or ETF, from Sina
	backupFuture                       // a main CME contract, from Sina
	backupFX                           // a currency pair, from Sina
	backupNaverStock                   // a Korean or Japanese stock, from Naver
	backupNaverIndex                   // the VIX or the Nikkei, from Naver
	backupCboe                         // the VIX's daily bars, from Cboe
)

// backupMarket is one OpenBar market's address in the backup sources.
type backupMarket struct {
	id, code, quote string
	kind            backupKind
	loc             *time.Location
	tick            float64
	next            string // of NextFutures: the root, "NQ"; code and quote then change with time
}

// sinaFutures are the CME contracts Sina quotes. It has the main contracts
// only: the micro ones are different products and are not passed off as
// these.
var sinaFutures = map[string]string{
	"CME:NQ": "NQ", "CME:ES": "ES", "CME:YM": "YM",
	"CME:GC": "GC", "CME:SI": "SI", "CME:CL": "CL",
}

// backupMarketOf maps an OpenBar symbol to a backup source. A market with no
// mapping simply has no backup; Yahoo stays its only source.
func backupMarketOf(id string) (backupMarket, bool) {
	if code, ok := strings.CutPrefix(id, "US:"); ok && code != "" && !strings.ContainsAny(code, ".=^") {
		// BRK-B is BRK.B in Sina's lists and brk$b among its quotes.
		quote := "gb_" + strings.ReplaceAll(strings.ToLower(code), "-", "$")
		return backupMarket{id: id, code: strings.ReplaceAll(code, "-", "."), quote: quote, kind: backupUS, loc: newYork, tick: 0.01}, true
	}
	if code, ok := sinaFutures[id]; ok {
		in, _ := InstrumentOf(id)
		return backupMarket{id: id, code: code, quote: "hf_" + code, kind: backupFuture, loc: newYork, tick: in.Tick}, true
	}
	if in, ok := InstrumentOf(id); ok && IsNextFuture(id) {
		return backupMarket{id: id, code: in.Code, kind: backupFuture, loc: newYork, tick: in.Tick, next: strings.TrimSuffix(in.Code, nextMonth)}, true
	}
	if in, ok := InstrumentOf(id); ok && in.FX {
		code := strings.ToLower(strings.TrimPrefix(id, "FX:"))
		return backupMarket{id: id, code: code, quote: "fx_s" + code, kind: backupFX, loc: london, tick: in.Tick}, true
	}
	if code, ok := strings.CutPrefix(id, "KRX:"); ok && len(code) == 6 {
		in, _ := InstrumentOf(id)
		return backupMarket{id: id, code: code, quote: code, kind: backupNaverStock, loc: seoul, tick: in.Tick}, true
	}
	if code, ok := strings.CutPrefix(id, "TSE:"); ok && code != "" {
		in, _ := InstrumentOf(id)
		return backupMarket{id: id, code: code + ".T", quote: code + ".T", kind: backupNaverStock, loc: tokyo, tick: in.Tick}, true
	}
	switch id {
	case "CBOE:VIX":
		in, _ := InstrumentOf(id)
		return backupMarket{id: id, code: ".VIX", quote: ".VIX", kind: backupNaverIndex, loc: newYork, tick: in.Tick}, true
	case "TVC:NI225":
		in, _ := InstrumentOf(id)
		return backupMarket{id: id, code: ".N225", quote: ".N225", kind: backupNaverIndex, loc: tokyo, tick: in.Tick}, true
	case "TVC:SPX":
		in, _ := InstrumentOf(id)
		return backupMarket{id: id, code: ".INX", quote: ".INX", kind: backupNaverIndex, loc: newYork, tick: in.Tick}, true
	case "TVC:DXY":
		// Its days are Sina's own, as the pairs' are.
		in, _ := InstrumentOf(id)
		return backupMarket{id: id, code: "DINIW", quote: "DINIW", kind: backupFX, loc: london, tick: in.Tick}, true
	}
	if code, ok := batchIndices[id]; ok {
		in, _ := InstrumentOf(id)
		return backupMarket{id: id, code: code, quote: code, kind: backupNaverIndex, loc: in.Loc, tick: in.Tick}, true
	}
	return backupMarket{}, false
}

// Has is whether a backup knows a market at all.
func (b Backup) Has(id string) bool { _, ok := backupMarketOf(id); return ok }

func (b Backup) client() *http.Client {
	if b.HTTP != nil {
		return b.HTTP
	}
	return http.DefaultClient
}

func (b Backup) every() time.Duration {
	if b.Every > 0 {
		return b.Every
	}
	return 10 * time.Second
}

// get asks a public endpoint with the headers its own site sends. Sina
// answers 403 without the Referer, and its K-lines are JSONP in GBK.
// ErrBackupNone is a source's answer that it does not have what was asked for.
var ErrBackupNone = errors.New("404 not found")

var errBackupEmpty = errors.New("backup: empty answer")

// backupMost bounds an answer. The longest, a stock's days since the 1960s, has
// 2 MB.
const backupMost = 6 << 20

func (b Backup) get(ctx context.Context, u, ref string) ([]byte, error) {
	return b.getAs(ctx, u, ref, sinaUA)
}

func (b Backup) getAs(ctx context.Context, u, ref, agent string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", agent)
	req.Header.Set("Accept", "*/*")
	if ref != "" {
		req.Header.Set("Referer", ref)
	}
	res, err := b.client().Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	b.answered(req.URL, res.StatusCode)
	body, err := io.ReadAll(io.LimitReader(res.Body, backupMost+1))
	if err != nil {
		return nil, err
	}
	if !WithinParts(body, mostParts) {
		return nil, fmt.Errorf("backup %s: an answer of more than %d parts", req.URL.Host, mostParts)
	}
	if len(body) > backupMost {
		return nil, fmt.Errorf("backup %s: the answer is longer than %d bytes", res.Request.URL.Host, backupMost)
	}
	if res.StatusCode == http.StatusNotFound {
		return nil, fmt.Errorf("backup %s: %w", res.Request.URL.Host, ErrBackupNone)
	}
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("backup %s: %s %.200s", res.Request.URL.Host, res.Status, body)
	}
	return body, nil
}

// jsonpBody unwraps jsonp.php's "var _x=(...);" (with a leading script
// comment) into the JSON inside the parentheses.
func jsonpBody(body []byte) ([]byte, error) {
	s := strings.TrimSpace(string(body))
	if i := strings.Index(s, "*/"); i >= 0 {
		s = strings.TrimSpace(s[i+2:])
	}
	s = strings.TrimSpace(strings.TrimSuffix(s, ";"))
	if i := strings.Index(s, "("); i >= 0 && strings.HasSuffix(s, ")") {
		s = s[i+1 : len(s)-1]
	}
	if s == "" || s == "null" {
		return nil, fmt.Errorf("%w %.200s", errBackupEmpty, body)
	}
	return []byte(s), nil
}

func gbkText(body []byte) string {
	s, err := simplifiedchinese.GBK.NewDecoder().Bytes(body)
	if err != nil {
		return string(body)
	}
	return string(s)
}

func backupNum(s string) float64 {
	v, err := strconv.ParseFloat(strings.ReplaceAll(strings.TrimSpace(s), ",", ""), 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) { // "NaN" and "Inf" are read as such
		return 0
	}
	return v
}

// Sina's US 前复权 factors: price_qfq = price * f + c, starting on the
// row's date (an ex-dividend or split day). Rows come newest first; keep
// them by time so a bar only sees adjustments that were in force then.
type sinaQfqFactor struct {
	t    int64
	f, c float64
	// Of the dividend of that day: the sources disagree on it, or what the
	// second one has of it (backup_dividends.go).
	unsure bool
	of     *paidDividend
}

type sinaQfqEntry struct {
	at      time.Time
	factors []sinaQfqFactor
	open    bool // the other sources did not answer about the dividends
	err     error
}

type sinaQfqCache struct {
	mu     sync.Mutex
	byCode map[string]sinaQfqEntry
}

func newSinaQfqCache() *sinaQfqCache {
	return &sinaQfqCache{byCode: map[string]sinaQfqEntry{}}
}

func (b *Backup) qfqCache() *sinaQfqCache {
	if b.qfq == nil {
		b.qfq = newSinaQfqCache()
	}
	return b.qfq
}

func (c *sinaQfqCache) get(ctx context.Context, b Backup, code string) ([]sinaQfqFactor, error) {
	return c.since(ctx, b, code, 0)
}

// since is get for factors read after a time, Unix ms: one that begins with a
// session is not among those of the day before.
func (c *sinaQfqCache) since(ctx context.Context, b Backup, code string, from int64) ([]sinaQfqFactor, error) {
	c.mu.Lock()
	e, ok := c.byCode[code]
	ttl := 24 * time.Hour
	if e.err != nil {
		ttl = time.Minute
		if errors.Is(e.err, ErrBackupNone) {
			ttl = time.Hour
		}
	} else if e.open {
		ttl = 10 * time.Minute
	}
	if ok && b.time().Sub(e.at) < ttl && (e.err != nil || e.at.UnixMilli() >= from) {
		c.mu.Unlock()
		return e.factors, e.err
	}
	c.mu.Unlock()

	factors, err := b.fetchSinaQfq(ctx, code)
	done := true
	if err == nil {
		if factors, done = b.settled(ctx, code, factors); !done && ctx.Err() != nil {
			return factors, nil // whoever asked has gone: that says nothing of the sources
		}
	}
	c.mu.Lock()
	if err != nil && len(e.factors) > 0 { // the old ones are right but for the newest
		factors = e.factors
	}
	c.byCode[code] = sinaQfqEntry{at: b.time(), factors: factors, open: !done, err: err}
	c.mu.Unlock()
	return factors, err
}

func (b Backup) fetchSinaQfq(ctx context.Context, code string) ([]sinaQfqFactor, error) {
	u := sinaRef + "/us_stock/company/reinstatement/" + url.PathEscape(code) + "_qfq.js"
	body, err := b.get(ctx, u, sinaRef)
	if err != nil && ctx.Err() == nil && !errors.Is(err, ErrBackupNone) {
		body, err = b.get(ctx, u, sinaRef) // without them a chart has a jump on every split
	}
	if err != nil {
		return nil, err
	}
	return parseSinaQfq(body)
}

// parseSinaQfq unwraps Sina's `var AAPL_qfq= {...};` into its rows.
func parseSinaQfq(body []byte) ([]sinaQfqFactor, error) {
	s := strings.TrimSpace(string(body))
	i, j := strings.IndexByte(s, '{'), strings.LastIndexByte(s, '}')
	if i < 0 || j <= i {
		return nil, fmt.Errorf("bad qfq answer %.200s", body)
	}
	var r struct {
		Data []struct {
			D, F, C string
		} `json:"data"`
	}
	if err := json.Unmarshal([]byte(s[i:j+1]), &r); err != nil {
		return nil, fmt.Errorf("bad qfq answer: %w", err)
	}
	var factors []sinaQfqFactor
	for _, row := range r.Data {
		t, err := time.ParseInLocation("2006-01-02", row.D, newYork)
		if err != nil {
			continue
		}
		f, c := backupNum(row.F), backupNum(row.C)
		if f <= 0 || math.IsNaN(f) || math.IsInf(f, 0) || math.IsNaN(c) || math.IsInf(c, 0) {
			continue
		}
		factors = append(factors, sinaQfqFactor{t: t.UnixMilli(), f: f, c: c})
	}
	if len(factors) == 0 {
		return nil, fmt.Errorf("no qfq factors in %.200s", body)
	}
	slices.SortFunc(factors, func(a, b sinaQfqFactor) int { return cmp.Compare(a.t, b.t) })
	return factors, nil
}

// sinaQfqAt is the factor in force at t: the newest row on or before it,
// or the oldest row for dates before Sina's factor history begins.
func sinaQfqAt(factors []sinaQfqFactor, t int64) (float64, float64) {
	if len(factors) == 0 {
		return 1, 0
	}
	i := sort.Search(len(factors), func(i int) bool { return factors[i].t > t }) - 1
	if i < 0 {
		i = 0
	}
	return factors[i].f, factors[i].c
}

func (b Backup) applySinaQfq(bars []Bar, factors []sinaQfqFactor) {
	for i := range bars {
		f, c := sinaQfqAt(factors, bars[i].T)
		if b.SplitsOnly {
			c = 0
		}
		if f <= 0 || math.IsNaN(f) || math.IsInf(f, 0) || math.IsNaN(c) || math.IsInf(c, 0) {
			continue
		}
		bars[i].O, bars[i].H, bars[i].L, bars[i].C =
			bars[i].O*f+c, bars[i].H*f+c, bars[i].L*f+c, bars[i].C*f+c
	}
}

// inShares counts the volumes before a split in the shares of today, as the
// prices are: Sina gives them as they were traded. It wants the factors as Sina
// has them, those of inProportion have the dividends in them.
func inShares(bars []Bar, factors []sinaQfqFactor) {
	var splits []shareStep
	for i := 1; i < len(factors); i++ {
		if n, o, ok := splitRatio(factors[i].f / factors[i-1].f); ok && n != o {
			splits = append(splits, shareStep{factors[i].t, float64(n) / float64(o)})
		}
	}
	countShares(bars, splits)
}

// A shareStep is a split: of one share before from, Unix ms, there are n since.
type shareStep struct {
	from int64
	n    float64
}

func countShares(bars []Bar, splits []shareStep) {
	for _, x := range splits {
		for i := 0; i < len(bars) && bars[i].T < x.from; i++ {
			bars[i].V = math.Round(bars[i].V * x.n)
		}
	}
}

// looseNum reads a number Naver writes either as 338.32 or as "1,245,000".
type looseNum float64

func (n *looseNum) UnmarshalJSON(b []byte) error {
	s := strings.Trim(strings.TrimSpace(string(b)), `"`)
	*n = looseNum(backupNum(s))
	return nil
}

func (n looseNum) f() float64 { return float64(n) }

var sinaLine = regexp.MustCompile(`var hq_str_([^=]+)="(.*)";?`)

// sinaTicker reads one hq.sinajs.cn field list. A US stock carries its
// regular session's close at 26; a foreign future its previous settlement
// at 7; FX its previous close at 3, its last at 8 (or 1 for the dollar index).
func sinaTicker(id string, f []string) (Ticker, bool) {
	var price, prev float64
	switch {
	case len(f) >= 27: // gb_aapl: last, then the regular session's close
		price, prev = backupNum(f[1]), backupNum(f[26])
	case len(f) >= 17: // fx_seurusd: last at 8, previous close at 3
		price, prev = backupNum(f[8]), backupNum(f[3])
	case len(f) >= 12: // hf_NQ: last at 0, previous settlement at 7
		price, prev = backupNum(f[0]), backupNum(f[7])
	case len(f) >= 10: // DINIW: last at 1, previous close at 3
		price, prev = backupNum(f[1]), backupNum(f[3])
	default:
		return Ticker{}, false
	}
	if price <= 0 {
		return Ticker{}, false
	}
	return Ticker{Symbol: id, Open: prev, Last: price}, true
}

type naverQuote struct {
	ClosePrice    looseNum `json:"closePrice"`
	Compare       looseNum `json:"compareToPreviousClosePrice"`
	ReutersCode   string   `json:"reutersCode"`
	ItemCode      string   `json:"itemCode"`
	LocalTradedAt string   `json:"localTradedAt"`
}

func (q naverQuote) ticker(id string) (Ticker, bool) {
	price := q.ClosePrice.f()
	if price <= 0 {
		return Ticker{}, false
	}
	return Ticker{Symbol: id, Open: price - q.Compare.f(), Last: price}, true
}

// Quotes reads the prices of a batch of markets. One request covers all of
// a source's markets, as Yahoo's spark does. A source that fails leaves out
// only its own: the error comes back when there is nothing to show.
func (b Backup) Quotes(ctx context.Context, ids []string) ([]Ticker, error) {
	var markets []backupMarket
	for _, id := range ids {
		if m, ok := backupMarketOf(id); ok {
			markets = append(markets, m)
		}
	}
	got, err := b.sessions(ctx, markets)
	if len(got) == 0 {
		return nil, err
	}
	out := make([]Ticker, len(got))
	for i, q := range got {
		out[i] = q.Ticker
	}
	slices.SortFunc(out, func(a, b Ticker) int { return cmp.Compare(a.Symbol, b.Symbol) })
	return out, nil
}

// sessions are the quotes of markets with the sessions they are of, and what
// went wrong with those left out.
func (b Backup) sessions(ctx context.Context, markets []backupMarket) ([]sessionQuote, error) {
	var out []sessionQuote
	var failed []error
	bySina := map[string]backupMarket{}
	byForeign := map[string]string{}
	byDomestic := map[string]string{}
	var batch []backupMarket
	together := 0
	for _, m := range markets {
		if sharedIndex(m.id) {
			together++
		}
	}
	for _, m := range markets {
		switch m.kind {
		case backupUS, backupFuture, backupFX:
			if m.next != "" {
				now, _, _, _, err := b.nextOf(ctx, m)
				if err != nil {
					failed = append(failed, err)
					continue
				}
				m = now
			}
			bySina[m.quote] = m
		case backupNaverStock:
			if strings.HasPrefix(m.id, "KRX:") {
				byDomestic[m.code] = m.id
			} else {
				byForeign[m.code] = m.id
			}
		case backupNaverIndex, backupCboe:
			if batchIndices[m.id] != "" || together > 1 && sharedIndex(m.id) {
				batch = append(batch, m)
				continue
			}
			q, err := b.indexSession(ctx, m)
			if err != nil {
				failed = append(failed, err)
				continue
			}
			out = append(out, b.remember(q))
		}
	}
	if len(batch) > 0 {
		got, err := b.batchSessions(ctx, batch)
		if err != nil {
			failed = append(failed, err)
		}
		for _, q := range got {
			out = append(out, b.remember(q))
		}
	}
	if len(bySina) > 0 {
		got, err := b.sinaSessions(ctx, bySina)
		if err != nil {
			failed = append(failed, err)
		}
		for _, q := range got {
			out = append(out, b.remember(q))
		}
	}
	for _, batch := range []struct {
		path string
		by   map[string]string
		key  func(naverQuote) string
	}{
		{"https://polling.finance.naver.com/api/realtime/worldstock/stock/", byForeign, func(q naverQuote) string { return q.ReutersCode }},
		{"https://polling.finance.naver.com/api/realtime/domestic/stock/", byDomestic, func(q naverQuote) string { return q.ItemCode }},
	} {
		if len(batch.by) == 0 {
			continue
		}
		codes := make([]string, 0, len(batch.by))
		for code := range batch.by {
			codes = append(codes, code)
		}
		sortStrings(codes)
		body, err := b.get(ctx, batch.path+strings.Join(codes, ","), naverRef)
		if err != nil {
			failed = append(failed, fmt.Errorf("naver quotes: %w", err))
			continue
		}
		var r struct {
			Datas []naverQuote `json:"datas"`
		}
		if err := json.Unmarshal(body, &r); err != nil {
			failed = append(failed, fmt.Errorf("naver quotes: %w", err))
			continue
		}
		for _, q := range r.Datas {
			id, ok := batch.by[batch.key(q)]
			if !ok {
				continue
			}
			if t, ok := q.ticker(id); ok {
				out = append(out, b.remember(sessionQuote{Ticker: t, source: "Naver"}))
			}
		}
	}
	return out, errors.Join(failed...)
}

func sortStrings(s []string) { slices.Sort(s) }

// Watch polls the quotes when Yahoo's watch fails.
func (b Backup) Watch(ctx context.Context, symbols []string, fn func(Ticker)) error {
	var delay pollDelay
	for {
		got, err := b.Quotes(ctx, symbols)
		if err != nil {
			return err
		}
		for _, t := range got {
			fn(t)
		}
		if err := delay.wait(ctx, b.every()); err != nil {
			return err
		}
	}
}

// Stream asks for the last few bars again and again, as Yahoo's does, and
// sends over the ones that are new.
func (b Backup) Stream(ctx context.Context, symbol, interval string, fn func(bar Bar, closed bool, at int64)) error {
	var last int64
	var delay pollDelay
	for {
		got, err := b.Klines(ctx, symbol, interval, 0, 4)
		if err != nil {
			return err
		}
		for _, bar := range got {
			if bar.T > last {
				last = bar.T
				fn(bar, false, time.Now().UnixMilli())
			}
		}
		if err := delay.wait(ctx, b.every()); err != nil {
			return err
		}
	}
}

// Symbols reads the tick and name from OpenBar's own market table: unlike
// Yahoo it needs no request, and it is what keeps the chart's price rounding
// the same after a switch.
func (b Backup) Symbols(ctx context.Context, names ...string) ([]Symbol, error) {
	var out []Symbol
	for _, n := range names {
		m, ok := backupMarketOf(n)
		if !ok {
			return nil, fmt.Errorf("backup: no market %q", n)
		}
		in, _ := InstrumentOf(n)
		desc := in.Name
		if desc == "" {
			desc = m.code
		}
		out = append(out, Symbol{Name: n, Base: m.code, Tick: m.tick, Desc: desc})
	}
	return out, nil
}

// Search finds US stocks by symbol or name in Naver's autocomplete. The
// Nasdaq list OpenBar also reads gives the English and Chinese names.
func (b Backup) Search(ctx context.Context, query string) ([]Instrument, error) {
	u := "https://ac.stock.naver.com/ac?q=" + url.QueryEscape(query) + "&target=worldstock"
	body, err := b.get(ctx, u, naverRef)
	if err != nil {
		return nil, fmt.Errorf("backup search: %w", err)
	}
	var r struct {
		Items []struct {
			Code, Name, NationCode, Category string
		} `json:"items"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, fmt.Errorf("backup search: %w", err)
	}
	var out []Instrument
	for _, it := range r.Items {
		if it.NationCode != "USA" || it.Category != "stock" || it.Code == "" || strings.ContainsAny(it.Code, ".=^") {
			continue
		}
		out = append(out, Instrument{ID: "US:" + it.Code, Code: it.Code, Ticker: it.Code, Tick: 0.01, Name: it.Name})
	}
	return out, nil
}

// NoBarsError is Klines' error for bars shorter than any the source has of a
// market. Finest is the shortest size it has: "5m".
type NoBarsError struct{ Interval, Finest string }

func (e *NoBarsError) Error() string { return "no " + e.Interval + " bars, the finest are " + e.Finest }

// Klines returns up to limit bars opening at or before end, oldest first.
// Sina has minutes of US stocks, the main futures and FX, Naver has minutes
// of Korean stocks and days of the others; weeks and months are built from
// days the way Yahoo's calendar grouping builds them.
func (b Backup) Klines(ctx context.Context, symbol, interval string, end int64, limit int) ([]Bar, error) {
	m, ok := backupMarketOf(symbol)
	if !ok {
		return nil, fmt.Errorf("backup: no market %q", symbol)
	}
	iv, ok := ParseInterval(interval)
	if !ok {
		return nil, fmt.Errorf("backup: no %s bars", interval)
	}
	var bars []Bar
	var base string
	var err error
	switch m.kind {
	case backupUS:
		if iv.Intraday() {
			base, bars, err = b.sinaUSMinutes(ctx, m, iv)
		} else {
			base = "1d"
			bars, err = b.usDays(ctx, m)
		}
	case backupFuture:
		if iv.Intraday() {
			base, bars, err = b.sinaFutureMinutes(ctx, m, iv)
		} else {
			base = "1d"
			bars, err = b.futureDays(ctx, m)
		}
	case backupFX:
		if iv.Intraday() && m.id == "TVC:DXY" {
			return nil, fmt.Errorf("backup %s: %w", m.id, &NoBarsError{Interval: iv.Key(), Finest: "1d"})
		}
		if iv.Intraday() {
			base, bars, err = b.sinaFXMinutes(ctx, m, iv)
		} else {
			base = "1d"
			bars, err = b.sinaFXDays(ctx, m)
			// Its list ends with the day before, and where its days begin is not
			// known: the day going on is said to be missing.
			now := b.time().In(m.loc)
			open := now.Weekday() != time.Saturday && now.Weekday() != time.Sunday
			b.note(m.id, "days", backupNote{source: "Sina", missing: open && len(bars) > 0 && bars[len(bars)-1].T < midnight(now, m.loc)})
		}
	case backupNaverStock, backupNaverIndex:
		switch {
		case iv.Intraday() && m.kind == backupNaverStock && strings.HasPrefix(m.id, "KRX:"):
			base, bars, err = b.naverKorean(ctx, m, iv)
		case iv.Intraday() && m.kind == backupNaverIndex:
			// Naver's foreign-index /minute endpoints return []; Sina carries
			// 1,023 bars of 5m/15m/30m/60m for .INX (its 1m feed for .INX is
			// frozen at 2020-06), half an hour late, so from 5m on they get the
			// newest session from Naver's minutes (?periodType=day). Those make
			// 1m/3m and the other foreign indices by themselves.
			if IsUSIndex(m.id) && iv.Ms()%300_000 == 0 {
				base, bars, err = b.sinaUSMinutes(ctx, m, iv)
			}
			if err != nil || len(bars) == 0 {
				base = "1m"
				bars, err = b.indexMinutes(ctx, m)
			}
		case m.id != "TVC:NI225":
			base = "1d"
			bars, err = b.indexDays(ctx, m)
		default:
			base = "1d"
			bars, err = b.naverDays(ctx, m)
		}
	case backupCboe:
		base = "1d"
		bars, err = b.cboeDays(ctx, m)
	}
	if err != nil {
		return nil, fmt.Errorf("backup %s: %w", m.id, err)
	}
	if len(bars) == 0 {
		return nil, nil
	}
	if base == "1d" && iv.Intraday() {
		return nil, fmt.Errorf("backup %s: %w", m.id, &NoBarsError{Interval: iv.Key(), Finest: base})
	}
	grouped, err := backupGroup(bars, iv, base, m.loc)
	if err != nil {
		return nil, fmt.Errorf("backup %s: %w", m.id, err)
	}
	if end > 0 {
		grouped = slices.DeleteFunc(grouped, func(b Bar) bool { return b.T > end })
	}
	return grouped[max(len(grouped)-limit, 0):], nil
}

// backupGroup turns a source's own bars into iv's. Intraday bars are bucketed
// by their clock; days into weeks and months by calendar, weekdays only, as
// OpenBar does for every listed market.
func backupGroup(bars []Bar, iv Interval, base string, loc *time.Location) ([]Bar, error) {
	slices.SortFunc(bars, func(a, b Bar) int { return cmp.Compare(a.T, b.T) })
	if !iv.Intraday() {
		if iv.Unit == 'd' && iv.N == 1 {
			return bars, nil
		}
		var out []Bar
		for _, b := range bars {
			k := iv.bucket(b.T+12*3_600_000, loc, true)
			if n := len(out); n > 0 && out[n-1].T == k {
				out[n-1] = joinBar(out[n-1], b)
				continue
			}
			b.T = k
			out = append(out, b)
		}
		return out, nil
	}
	g, _, err := groupingOf(iv.Key(), []string{base}, loc)
	if err != nil {
		return nil, fmt.Errorf("cannot make %s bars from %s: %w", iv.Key(), base, err)
	}
	return g.group(bars), nil
}

// backupBase picks the longest of a source's native minutes that divides iv.
// Without it a 45-minute chart would be made of 5-minute bars, and an 8-hour
// one of the hour's.
func backupBase(iv Interval, choices ...int64) (int64, bool) {
	for _, ms := range choices {
		if iv.Ms()%ms == 0 {
			return ms, true
		}
	}
	return 0, false
}

func backupKey(ms int64) string {
	if ms >= 3_600_000 {
		return strconv.FormatInt(ms/3_600_000, 10) + "h"
	}
	return strconv.FormatInt(ms/60_000, 10) + "m"
}

type sinaRow struct {
	D string `json:"d"`
	O string `json:"o"`
	H string `json:"h"`
	L string `json:"l"`
	C string `json:"c"`
	V string `json:"v"`
}

func (r sinaRow) bar(t int64) (Bar, bool) {
	o, h, l, c := backupNum(r.O), backupNum(r.H), backupNum(r.L), backupNum(r.C)
	if o <= 0 || h <= 0 || l <= 0 || c <= 0 {
		return Bar{}, false
	}
	return Bar{T: t, O: o, H: h, L: l, C: c, V: backupNum(r.V)}, true
}

func (b Backup) sinaRows(ctx context.Context, u string) ([]sinaRow, error) {
	body, err := b.get(ctx, u, sinaRef)
	if err != nil {
		return nil, err
	}
	raw, err := jsonpBody(body)
	if err != nil {
		return nil, err
	}
	var rows []sinaRow
	if err := json.Unmarshal(raw, &rows); err != nil {
		return nil, fmt.Errorf("bad rows: %w", err)
	}
	return rows, nil
}

func (b Backup) sinaUSMinutes(ctx context.Context, m backupMarket, iv Interval) (string, []Bar, error) {
	ms, ok := backupBase(iv, 3_600_000, 1_800_000, 900_000, 300_000, 60_000)
	if !ok {
		return "", nil, &NoBarsError{Interval: iv.Key(), Finest: "1m"}
	}
	bars, err := b.usMinutes(ctx, m, int(ms/60_000))
	return backupKey(ms), bars, err
}

// USMinutes are the bars of interval (1m, 5m, 15m, 30m or 1h) of a US stock or
// index at the times they open, an hour at 9:30, all there are, oldest
// first: Klines puts them on a clock that begins at midnight.
func (b Backup) USMinutes(ctx context.Context, symbol, interval string) ([]Bar, error) {
	m, ok := backupMarketOf(symbol)
	iv, ok2 := ParseInterval(interval)
	if !ok || !ok2 || !m.newYork() || !iv.Intraday() || iv.Ms()%60_000 != 0 {
		return nil, fmt.Errorf("backup: no %s bars of %q", interval, symbol)
	}
	var bars []Bar
	var err error
	if IsUSIndex(m.id) && iv.Ms() < 300_000 {
		bars, err = b.indexMinutes(ctx, m)
	} else {
		bars, err = b.usMinutes(ctx, m, int(iv.Ms()/60_000))
	}
	if err != nil {
		return nil, fmt.Errorf("backup %s: %w", m.id, err)
	}
	return bars, nil
}

func (b Backup) usMinutes(ctx context.Context, m backupMarket, minutes int) ([]Bar, error) {
	if IsUSIndex(m.id) {
		return b.spxBars(ctx, m, minutes)
	}
	key := fmt.Sprintf("minutes %s %d", m.id, minutes)
	raw, err := kept(b, key, minutesAge, func() ([]Bar, error) { return b.sinaRawMinutes(ctx, m, minutes) })
	if err != nil {
		return nil, err
	}
	bars, at := raw, b.endOf(raw, minutes)
	// The last of Sina's longer bars is some minutes old, that of 5 minutes is
	// of now.
	if minutes > 5 {
		five, err := kept(b, "minutes "+m.id+" 5", minutesAge, func() ([]Bar, error) { return b.sinaRawMinutes(ctx, m, 5) })
		if err == nil && len(five) > 0 {
			day := midnight(time.UnixMilli(five[len(five)-1].T), newYork)
			today := five[sort.Search(len(five), func(i int) bool { return five[i].T >= day }):]
			var ok bool
			if bars, ok = joinSession(raw, today, int64(minutes)*60_000); ok {
				at = b.endOf(five, 5)
			}
		}
	}
	note := backupNote{source: "Sina", at: at}
	if minutes > 1 {
		bars, note.tradesFrom = b.ofTrades(ctx, m, bars, minutes)
	}
	b.note(m.id, "minutes", note)
	// Recent minutes are put on the same 前复权 basis as the daily chart.
	// If Sina's factor list is unavailable, keep its raw bars rather than
	// leaving the chart empty.
	bars = slices.Clone(bars)
	factors, _ := b.qfqCache().since(ctx, b, m.code, lastUSOpen(b.time().UnixMilli()))
	if q, ok := b.known(m.id); ok {
		sameBasis(bars, q, factors)
	}
	inShares(bars, factors)
	if len(bars) > 0 && !b.SplitsOnly && paidSince(factors, bars[0].T) {
		if days, err := b.rawDays(ctx, m); err == nil {
			factors = inProportion(factors, days)
		}
	}
	b.applySinaQfq(bars, factors)
	return bars, nil
}

// sinaRawMinutes are Sina's bars of a US stock or index as they are.
func (b Backup) sinaRawMinutes(ctx context.Context, m backupMarket, minutes int) ([]Bar, error) {
	u := "https://stock.finance.sina.com.cn/usstock/api/jsonp.php/var%20_x=/US_MinKService.getMinK?symbol=" +
		url.QueryEscape(m.code) + "&type=" + strconv.Itoa(minutes)
	rows, err := b.sinaRows(ctx, u)
	if err != nil {
		return nil, err
	}
	size := int64(minutes) * 60_000
	var bars []Bar
	for _, r := range rows {
		t, err := time.ParseInLocation("2006-01-02 15:04:05", r.D, newYork)
		if err != nil {
			continue
		}
		// Sina stamps a bar at its end, counting from 9:30, and the last hour
		// of a day at the close: 16:00 is the half hour from 15:30.
		open := time.Date(t.Year(), t.Month(), t.Day(), 9, 30, 0, 0, newYork).UnixMilli()
		since := t.UnixMilli() - 1 - open
		if since < 0 {
			continue
		}
		if bar, ok := r.bar(open + since/size*size); ok {
			bars = append(bars, bar)
		}
	}
	return bars, nil
}

// sinaRawDays are the days of a US stock or index as they were traded.
func (b Backup) sinaRawDays(ctx context.Context, m backupMarket) ([]Bar, error) {
	u := "https://stock.finance.sina.com.cn/usstock/api/jsonp.php/var%20_x=/US_MinKService.getDailyK?symbol=" +
		url.QueryEscape(m.code) + "&_=1"
	rows, err := b.sinaRows(ctx, u)
	if err != nil {
		return nil, err
	}
	return sinaDaily(rows, newYork), nil
}

func (b Backup) sinaFutureMinutes(ctx context.Context, m backupMarket, iv Interval) (string, []Bar, error) {
	ms, ok := backupBase(iv, 3_600_000, 900_000, 300_000, 60_000)
	if !ok {
		return "", nil, &NoBarsError{Interval: iv.Key(), Finest: "1m"}
	}
	minutes := int(ms / 60_000)
	var bars []Bar
	var err error
	if m.next != "" {
		bars, err = b.nextMinutes(ctx, m, minutes)
	} else {
		bars, err = b.sinaFutureRaw(ctx, m.code, minutes)
	}
	return backupKey(ms), bars, err
}

// sinaFutureRaw are some 1,000 bars of a contract, the newest.
func (b Backup) sinaFutureRaw(ctx context.Context, code string, minutes int) ([]Bar, error) {
	u := "https://gu.sina.cn/ft/api/jsonp.php/var%20_x=/GlobalService.getMink?symbol=" +
		url.QueryEscape(code) + "&type=" + strconv.Itoa(minutes)
	rows, err := b.sinaRows(ctx, u)
	if err != nil {
		return nil, err
	}
	var bars []Bar
	for _, r := range rows {
		// Sina stamps global futures in Beijing time, at the bar's end.
		t, err := time.ParseInLocation("2006-01-02 15:04:05", r.D, shanghai)
		if err != nil {
			continue
		}
		if bar, ok := r.bar(t.Add(-time.Duration(minutes) * time.Minute).UnixMilli()); ok {
			bars = append(bars, bar)
		}
	}
	return bars, nil
}

func (b Backup) sinaFutureDays(ctx context.Context, m backupMarket) ([]Bar, error) {
	u := "https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20_x=/GlobalFuturesService.getGlobalFuturesDailyKLine?symbol=" +
		url.QueryEscape(m.code) + "&_=1"
	body, err := b.get(ctx, u, sinaRef)
	if err != nil {
		return nil, err
	}
	raw, err := jsonpBody(body)
	if err != nil {
		return nil, err
	}
	var rows []struct {
		Date, Open, High, Low, Close, Volume string
	}
	if err := json.Unmarshal(raw, &rows); err != nil {
		return nil, err
	}
	var bars []Bar
	for _, r := range rows {
		t, err := time.ParseInLocation("2006-01-02", r.Date, newYork)
		if err != nil {
			continue
		}
		if bar, ok := (sinaRow{O: r.Open, H: r.High, L: r.Low, C: r.Close, V: r.Volume}).bar(t.UnixMilli()); ok {
			bars = append(bars, bar)
		}
	}
	return bars, nil
}

func (b Backup) sinaFXMinutes(ctx context.Context, m backupMarket, iv Interval) (string, []Bar, error) {
	ms, ok := backupBase(iv, 3_600_000, 900_000, 300_000)
	if !ok {
		return "", nil, &NoBarsError{Interval: iv.Key(), Finest: "5m"}
	}
	minutes := int(ms / 60_000)
	// The days go by the pair, the minutes by the name of its quote.
	u := "https://vip.stock.finance.sina.com.cn/forex/api/jsonp.php/var%20_x=/NewForexService.getMinKline?symbol=" +
		url.QueryEscape(m.quote) + "&scale=" + strconv.Itoa(minutes) + "&datalen=1000"
	rows, err := b.sinaRows(ctx, u)
	if err != nil {
		return "", nil, err
	}
	var bars []Bar
	for _, r := range rows {
		// The forex service stamps Beijing time, too. Its row has no
		// volume; o, l, h, c are in that order.
		t, err := time.ParseInLocation("2006-01-02 15:04:05", r.D, shanghai)
		if err != nil {
			continue
		}
		bar := Bar{T: t.Add(-time.Duration(minutes) * time.Minute).UnixMilli(),
			O: backupNum(r.O), H: backupNum(r.H), L: backupNum(r.L), C: backupNum(r.C)}
		if bar.O > 0 && bar.C > 0 {
			bars = append(bars, bar)
		}
	}
	return backupKey(ms), bars, nil
}

func (b Backup) sinaFXDays(ctx context.Context, m backupMarket) ([]Bar, error) {
	u := "https://vip.stock.finance.sina.com.cn/forex/api/jsonp.php/var%20_x=/NewForexService.getDayKLine?symbol=" +
		url.QueryEscape(m.code) + "&_=1"
	body, err := b.get(ctx, u, sinaRef)
	if err != nil {
		return nil, err
	}
	start, end := strings.Index(string(body), `("`), strings.LastIndex(string(body), `")`)
	if start < 0 || end <= start {
		return nil, fmt.Errorf("bad day lines %.100s", body)
	}
	// "date,open,low,high,close," separated by |.
	var bars []Bar
	for _, row := range strings.Split(string(body[start+2:end]), "|") {
		f := strings.Split(strings.Trim(strings.TrimSpace(row), ","), ",")
		if len(f) < 5 {
			continue
		}
		t, err := time.ParseInLocation("2006-01-02", f[0], london) // Yahoo's FX days open at midnight London
		if err != nil {
			continue
		}
		bar := Bar{T: t.UnixMilli(), O: backupNum(f[1]), L: backupNum(f[2]), H: backupNum(f[3]), C: backupNum(f[4])}
		if bar.O > 0 && bar.C > 0 {
			bars = append(bars, bar)
		}
	}
	return bars, nil
}

func sinaDaily(rows []sinaRow, loc *time.Location) []Bar {
	var bars []Bar
	for _, r := range rows {
		t, err := time.ParseInLocation("2006-01-02", r.D, loc)
		if err != nil {
			continue
		}
		if bar, ok := r.bar(t.UnixMilli()); ok {
			bars = append(bars, bar)
		}
	}
	return bars
}

type naverBar struct {
	LocalDate, LocalDateTime string
	Open, High, Low, Close   looseNum
	Volume                   looseNum
}

func (r *naverBar) UnmarshalJSON(b []byte) error {
	var v struct {
		LocalDate     string   `json:"localDate"`
		LocalDateTime string   `json:"localDateTime"`
		Open          looseNum `json:"openPrice"`
		High          looseNum `json:"highPrice"`
		Low           looseNum `json:"lowPrice"`
		Close         looseNum `json:"closePrice"`
		Current       looseNum `json:"currentPrice"` // a domestic minute bar's close
		Volume        looseNum `json:"accumulatedTradingVolume"`
	}
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	*r = naverBar{LocalDate: v.LocalDate, LocalDateTime: v.LocalDateTime,
		Open: v.Open, High: v.High, Low: v.Low, Close: cmp.Or(v.Close, v.Current), Volume: v.Volume}
	return nil
}

func (r naverBar) open(loc *time.Location, minute bool) (Bar, bool) {
	var t time.Time
	var err error
	if minute {
		t, err = time.ParseInLocation("20060102150405", r.LocalDateTime, loc)
	} else {
		t, err = time.ParseInLocation("20060102", r.LocalDate, loc)
	}
	if err != nil {
		return Bar{}, false
	}
	o, h, l, c, v := r.Open.f(), r.High.f(), r.Low.f(), r.Close.f(), r.Volume.f()
	if o <= 0 || c <= 0 {
		return Bar{}, false
	}
	return Bar{T: t.UnixMilli(), O: o, H: h, L: l, C: c, V: v}, true
}

// naverThousands is what Naver's bars of an index count their volume in. Its
// quotes count shares, and so do all bars here.
const naverThousands = 1000

// naverDays reads day bars from the foreign or the foreign-index chart. The
// Nikkei and the individual stocks OpenBar takes from Yahoo are all there.
func (b Backup) naverDays(ctx context.Context, m backupMarket) ([]Bar, error) {
	path, layout := "foreign/item", "20060102"
	switch {
	case m.kind == backupNaverIndex:
		path = "foreign/index"
	case strings.HasPrefix(m.id, "KRX:"):
		path, layout = "domestic/item", "200601021504"
	}
	now := time.Now().In(m.loc)
	from, to := now.AddDate(-3, 0, 0).Format("20060102"), now.AddDate(0, 0, 1).Format("20060102")
	if layout == "200601021504" {
		from, to = from+"0000", to+"2359"
	}
	u := fmt.Sprintf("https://api.stock.naver.com/chart/%s/%s/day?startDateTime=%s&endDateTime=%s",
		path, url.PathEscape(m.code), from, to)
	body, err := b.get(ctx, u, naverRef)
	if err != nil {
		return nil, err
	}
	var rows []naverBar
	if err := json.Unmarshal(body, &rows); err != nil {
		return nil, err
	}
	var bars []Bar
	for _, r := range rows {
		if bar, ok := r.open(m.loc, false); ok {
			if m.kind == backupNaverIndex {
				bar.V *= naverThousands
			}
			bars = append(bars, bar)
		}
	}
	return bars, nil
}

// naverForeignMinutes reads the latest session's 1-minute price points from
// Naver's foreign-index chart (?periodType=day), building 1m bars the same way
// Tencent's HK minute points do (each minute opens at the previous minute's
// close, the first at openPrice).
func (b Backup) naverForeignMinutes(ctx context.Context, m backupMarket) ([]Bar, error) {
	u := "https://api.stock.naver.com/chart/foreign/index/" + url.PathEscape(m.code) + "?periodType=day"
	body, err := b.get(ctx, u, naverRef)
	if err != nil {
		return nil, err
	}
	var r struct {
		OpenPrice  looseNum `json:"openPrice"`
		CloseTime  string   `json:"closeTime"`
		PriceInfos []struct {
			LocalDateTime string   `json:"localDateTime"`
			CurrentPrice  looseNum `json:"currentPrice"`
			Volume        looseNum `json:"accumulatedTradingVolume"`
		} `json:"priceInfos"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, err
	}
	closing := int64(math.MaxInt64)
	if t, err := time.ParseInLocation("20060102150405", r.CloseTime, m.loc); err == nil {
		closing = t.UnixMilli()
	}
	var bars []Bar
	var prevPrice, prevVol float64
	for i, p := range r.PriceInfos {
		t, err := time.ParseInLocation("20060102150405", p.LocalDateTime, m.loc)
		if err != nil {
			continue
		}
		c := p.CurrentPrice.f()
		if c <= 0 {
			continue
		}
		o := prevPrice
		if i == 0 || o <= 0 {
			o = cmp.Or(r.OpenPrice.f(), c)
		}
		vol := p.Volume.f() * naverThousands
		dv := max(vol-prevVol, 0)
		if i == 0 {
			dv = vol
		}
		over := t.UnixMilli() >= closing
		if _, closes, ok := USSessionOf(t.UnixMilli()); m.newYork() {
			if !ok {
				return nil, fmt.Errorf("naver: %s is no trading day", p.LocalDateTime)
			}
			over = t.UnixMilli() >= closes
		}
		if n := len(bars); over && n > 0 { // the closing print is no minute of its own
			l := &bars[n-1]
			l.H, l.L, l.C, l.V = max(l.H, c), min(l.L, c), c, l.V+dv
			prevPrice, prevVol = c, vol
			continue
		}
		bars = append(bars, Bar{
			T: t.UnixMilli(),
			O: o,
			H: max(o, c),
			L: min(o, c),
			C: c,
			V: dv,
		})
		prevPrice, prevVol = c, vol
	}
	return bars, nil
}

// indexMinutes are the minutes of an index's newest session, New York's from
// Tencent when Naver does not answer.
func (b Backup) indexMinutes(ctx context.Context, m backupMarket) ([]Bar, error) {
	source := "Naver"
	var bars []Bar
	var err error
	if !otherVolume(m.id) {
		bars, err = b.naverMinutes(ctx, m)
		bars = b.ranged(m.id, slices.Clone(bars))
	}
	if (err != nil || len(bars) == 0) && IsUSIndex(m.id) && ctx.Err() == nil {
		bars, source, err = b.spxMinutes(ctx, m)
	}
	if err == nil {
		b.note(m.id, "minutes", backupNote{source: source, at: b.endOf(bars, 1)})
	}
	return bars, err
}

// naverKorean reads a Korean stock's bars; Naver keeps about six days of
// minutes and years of days for its own market.
func (b Backup) naverKorean(ctx context.Context, m backupMarket, iv Interval) (string, []Bar, error) {
	ms, ok := backupBase(iv, 3_600_000, 900_000, 300_000, 60_000)
	if !ok {
		return "", nil, &NoBarsError{Interval: iv.Key(), Finest: "1m"}
	}
	tf := map[int64]string{3_600_000: "minute60", 900_000: "minute15", 300_000: "minute5", 60_000: "minute"}[ms]
	now := time.Now().In(seoul)
	from := now.AddDate(0, 0, -12)
	u := fmt.Sprintf("https://api.stock.naver.com/chart/domestic/item/%s/%s?startDateTime=%s&endDateTime=%s",
		url.PathEscape(m.code), tf, from.Format("200601021504"), now.AddDate(0, 0, 1).Format("200601021504"))
	body, err := b.get(ctx, u, naverRef)
	if err != nil {
		return "", nil, err
	}
	var rows []naverBar
	if err := json.Unmarshal(body, &rows); err != nil {
		return "", nil, err
	}
	var bars []Bar
	for _, r := range rows {
		if bar, ok := r.open(seoul, true); ok {
			bars = append(bars, bar)
		}
	}
	return backupKey(ms), bars, nil
}

// cboeDays reads the VIX's public daily CSV, the backup SnowView uses when
// its delayed quote endpoint is closed.
func (b Backup) cboeDays(ctx context.Context, m backupMarket) ([]Bar, error) {
	u := "https://cdn.cboe.com/api/global/us_indices/daily_prices/" + url.PathEscape(m.code) + "_History.csv"
	body, err := b.get(ctx, u, "https://www.cboe.com/")
	if err != nil {
		return nil, err
	}
	rows, err := csv.NewReader(strings.NewReader(string(body))).ReadAll()
	if err != nil {
		return nil, err
	}
	var bars []Bar
	for _, r := range rows { // the heading has no date
		if len(r) < 5 {
			continue
		}
		t, err := time.ParseInLocation("01/02/2006", r[0], newYork)
		if err != nil {
			continue
		}
		o, h, l, c := backupNum(r[1]), backupNum(r[2]), backupNum(r[3]), backupNum(r[4])
		if o > 0 && c > 0 {
			bars = append(bars, Bar{T: t.UnixMilli(), O: o, H: h, L: l, C: c})
		}
	}
	return bars, nil
}
