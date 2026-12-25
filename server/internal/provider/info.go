package provider

import (
	"cmp"
	"context"
	"math"
	"strconv"
	"strings"
	"sync"
	"time"

	"candle/market"
)

// Info is what is known of a symbol, for GET /api/symbol.
type Info struct {
	Symbol   string `json:"symbol"`
	Code     string `json:"code"` // what it reads as: "AAPL"
	Name     string `json:"name"`
	NameZh   string `json:"nameZh,omitempty"`
	Exchange string `json:"exchange"`
	Kind     string `json:"kind"` // stock, future, index, fx, crypto, spread
	Fund     bool   `json:"fund,omitempty"`
	Currency string `json:"currency"` // "" where it has none or it is not known
	Timezone string `json:"timezone"` // IANA, of Hours and of the symbol's days
	Hours    Hours  `json:"hours"`
	// Tick is the smallest price step and Decimals the digits prices are
	// shown with; null until a lookup of the one symbol has found them.
	Tick     *float64 `json:"tick"`
	Decimals *int     `json:"decimals"`
	Source   string   `json:"source"`
	Delay    Delay    `json:"delay"`
	// Missing is "today" while the bars asked about do not have the running
	// session.
	Missing string `json:"missing,omitempty"`
	// TradesFrom is the first of the bars asked about, Unix ms, whose open, high
	// and low are sure. Left out where all are.
	TradesFrom int64 `json:"tradesFrom,omitempty"`
	// OnePrice is whether the bars asked about are made of one price a minute:
	// their closes are right and their ranges too small. From RangesFrom on, Unix
	// ms, the prices between were seen too; left out where there is no such day.
	OnePrice   bool  `json:"onePrice,omitempty"`
	RangesFrom int64 `json:"rangesFrom,omitempty"`
	// Smoothed is whether the prices are the source's own and no trades.
	Smoothed bool `json:"smoothed,omitempty"`

	// Point is what one point of price of a contract is worth, left out where it is 1.
	Point float64 `json:"point,omitempty"`

	HasVolume bool `json:"hasVolume"`
	HasSecond bool `json:"hasSeconds"` // bars shorter than a minute
	// Collected: its minutes are kept for good while it is on a watchlist, for the source has those of the last days only.
	Collected bool `json:"collected,omitempty"`

	// Ticker is the symbol as lists for other programs write it, with the
	// exchange it is listed on: "NASDAQ:AAPL". Mapper.Normalize reads it.
	Ticker string `json:"ticker"`
	// Unlisted: no exchange known here has it, as far as can be told without
	// asking one.
	Unlisted bool `json:"unlisted,omitempty"`

	// Dividends is whether its bars come adjusted for dividends or not, by adj=.
	Dividends bool `json:"dividends,omitempty"`
	// Rolls is whether they can be had without the jumps between contract
	// months, by adj=back.
	Rolls bool `json:"rolls,omitempty"`

	// Months are the continuous contracts of the same future, the front month
	// first, where there is more than one.
	Months []string `json:"months,omitempty"`

	Sessions       []string `json:"sessions"` // what session= takes
	DefaultSession string   `json:"defaultSession"`
}

// Hours are times of day in the symbol's time zone, open and close, on its
// trading days. A close before its open is on the next day; "" is not known.
type Hours struct {
	Regular  [][2]string `json:"regular"`
	Extended [][2]string `json:"extended"` // beside the regular ones
	Weekend  bool        `json:"weekend"`  // trades on Saturday and Sunday
	AllDay   bool        `json:"allDay"`   // 24 hours
	// Calendar is which holidays and short days it keeps, "" where they are not known.
	Calendar market.Calendar `json:"calendar,omitempty"`
}

// Delay is how late the source shows prices: minutes, or one of the two
// below.
type Delay int

const (
	DelayUnknown Delay = -1
	DelayNone    Delay = 0
)

func (d Delay) MarshalJSON() ([]byte, error) {
	switch {
	case d < 0:
		return []byte(`"unknown"`), nil
	case d == 0:
		return []byte(`"realtime"`), nil
	}
	return []byte(strconv.Itoa(int(d))), nil
}

// InfoProvider is a Provider that knows more of a symbol than StaticInfo.
type InfoProvider interface {
	// Info describes sym. Only with lookup may it ask the source.
	Info(ctx context.Context, sym string, lookup bool) (Info, error)
}

// FeedReporter is a Provider that knows where a symbol's bars come from just
// now, which is not where they usually do while a source is down.
type FeedReporter interface {
	// Feed puts the source, the delay and what is missing of the bars of
	// interval into info; interval "" is for the quote.
	Feed(info *Info, interval string)
}

// Roller is a Provider that knows when a continuous contract, as its bars have
// it, went over to another month.
type Roller interface {
	Rolls(ctx context.Context, sym string) ([]market.Roll, error)
}

// Rolls are found by the days a chart shows, for every source rolls at its own
// time.
func (p *Upstream) Rolls(ctx context.Context, sym string) ([]market.Roll, error) {
	days, err := p.Klines(ctx, sym, "1d", 0, 800)
	if err != nil {
		return nil, err
	}
	return p.backup.Rolls(ctx, sym, days)
}

// Describe is what prov knows of sym now; interval is of the bars asked about,
// "" for the quote. Only with lookup may it ask the source.
func Describe(ctx context.Context, prov Provider, sym, interval string, lookup bool) (Info, error) {
	info, err := StaticInfo(sym)
	if p, ok := prov.(InfoProvider); ok {
		info, err = p.Info(ctx, sym, lookup)
	}
	if f, ok := prov.(FeedReporter); ok && err == nil {
		f.Feed(&info, interval)
	}
	return info, err
}

// Feed tells of the backup sources while Yahoo rests.
func (p *Upstream) Feed(info *Info, interval string) {
	if e := exprOf(info.Symbol); e != nil {
		p.exprFeed(info, e.Legs, interval)
		return
	}
	if size := IntervalMs(interval); size > 0 && size < 86_400_000 && market.OnPoints(info.Symbol) {
		info.Source, info.OnePrice = "Tencent", true
		return
	}
	if !market.IsNextFuture(info.Symbol) && (!market.IsYahoo(info.Symbol) || !p.yahoo.Backed(info.Symbol)) {
		return
	}
	size, _ := SplitInterval(interval)
	f, ok := p.backup.Feed(info.Symbol, size)
	if !ok {
		return
	}
	info.Source = f.Source
	if isFuture(info.Symbol) { // Sina gives 0 for all of them
		info.HasVolume = false
	}
	info.Delay = Delay(math.Round(f.Delay.Minutes()))
	info.TradesFrom = f.TradesFrom
	info.OnePrice, info.RangesFrom, info.Smoothed = f.OnePrice, f.RangesFrom, f.Smoothed
	if f.Missing {
		info.Missing = "today"
	}
}

// exprFeed is as late as the latest of the symbols is.
func (p *Upstream) exprFeed(info *Info, legs []string, interval string) {
	for _, leg := range legs {
		in, err := StaticInfo(leg)
		if err != nil {
			continue
		}
		p.Feed(&in, interval)
		info.Delay = max(info.Delay, in.Delay)
		info.Smoothed = info.Smoothed || in.Smoothed
		if in.OnePrice {
			if !info.OnePrice {
				info.OnePrice, info.RangesFrom = true, in.RangesFrom
			} else {
				info.RangesFrom = laterOf(info.RangesFrom, in.RangesFrom)
			}
		}
		info.Missing = cmp.Or(info.Missing, in.Missing)
	}
}

type venue struct {
	exchange, currency string
	regular            [][2]string
}

var venues = map[string]venue{
	"US":         {"NYSE / Nasdaq", "USD", [][2]string{{"09:30", "16:00"}}},
	"CME":        {"CME Group", "USD", [][2]string{{"09:30", "16:15"}}},
	"CBOE":       {"Cboe", "", [][2]string{{"03:00", "16:15"}}},
	"TVC":        {"", "", nil},
	"FX":         {"Forex", "", [][2]string{{"00:00", "24:00"}}},
	"SSE":        {"Shanghai Stock Exchange", "CNY", [][2]string{{"09:30", "11:30"}, {"13:00", "15:00"}}},
	"SZSE":       {"Shenzhen Stock Exchange", "CNY", [][2]string{{"09:30", "11:30"}, {"13:00", "15:00"}}},
	"HKEX":       {"Hong Kong Exchange", "HKD", [][2]string{{"09:30", "12:00"}, {"13:00", "16:00"}}},
	"KRX":        {"Korea Exchange", "KRW", [][2]string{{"09:00", "15:30"}}},
	"TSE":        {"Tokyo Stock Exchange", "JPY", [][2]string{{"09:00", "11:30"}, {"12:30", "15:30"}}},
	"NSE":        {"National Stock Exchange of India", "INR", [][2]string{{"09:15", "15:30"}}},
	"BSE":        {"Bombay Stock Exchange", "INR", [][2]string{{"09:15", "15:30"}}},
	"BMFBOVESPA": {"B3", "BRL", [][2]string{{"10:00", ""}}},
}

var indexVenues = map[string]venue{
	"TVC:SPX":   {"S&P Dow Jones Indices", "USD", [][2]string{{"09:30", "16:00"}}},
	"TVC:DJI":   {"S&P Dow Jones Indices", "USD", [][2]string{{"09:30", "16:00"}}},
	"TVC:IXIC":  {"Nasdaq", "USD", [][2]string{{"09:30", "16:00"}}},
	"TVC:NI225": {"Nikkei", "JPY", [][2]string{{"09:00", "11:30"}, {"12:30", "15:30"}}},
	"TVC:UKX":   {"FTSE Russell", "GBP", [][2]string{{"08:00", "16:30"}}},
	"TVC:DXY":   {"ICE", "", nil},
}

// liveListed are the listed markets whose source has them as they trade by
// what upstream's market/listed.go says of each.
var liveListed = map[string]bool{
	"SSE": true, "SZSE": true, "HKEX": true, "NSE": true, "FX": true,
	"TVC:SPX": true, "TVC:IXIC": true, "TVC:DJI": true,
}

var quoteCurrencies = []string{"USDT", "USDC", "FDUSD", "TUSD", "BUSD", "USD", "EUR", "GBP", "JPY", "TRY", "BRL", "BTC", "ETH", "BNB"}

// CoinOf is BTC of BITSTAMP:BTCUSD, "" of what is no pair of a coin.
func CoinOf(sym string) string {
	if exprOf(sym) != nil {
		return ""
	}
	info, err := StaticInfo(sym)
	base, _, ok := strings.Cut(info.Name, " / ")
	if err != nil || !ok || info.Kind != "crypto" {
		return ""
	}
	return base
}

// StaticInfo is what OpenBar's own tables tell of sym, without asking anyone.
func StaticInfo(sym string) (Info, error) {
	if e := exprOf(sym); e != nil {
		legs := make([]Info, len(e.Legs))
		for i, l := range e.Legs {
			var err error
			if legs[i], err = StaticInfo(l); err != nil {
				return Info{}, err
			}
		}
		return joinInfo(sym, e, legs), nil
	}
	if market.IsOanda(sym) {
		return Info{}, ErrUnsupported
	}
	in, listed := market.InstrumentOf(sym)
	if market.IsListed(sym) && !listed {
		return Info{}, ErrSymbol
	}
	info := Info{
		Symbol: sym, Timezone: ZoneOf(sym), Delay: DelayUnknown, HasVolume: true,
		Ticker: TickerOf(sym, ""), HasSecond: HasBars(sym, "1s"), Collected: Collected(sym), Sessions: Sessions(sym), DefaultSession: DefaultSession(sym), Dividends: PaysDividends(sym), Rolls: Rolled(sym),
		Hours: Hours{Regular: [][2]string{}, Extended: [][2]string{}},
	}
	prefix, _, _ := strings.Cut(sym, ":")
	if !market.IsListed(sym) {
		info.crypto(sym)
		return info, nil
	}

	r := resultOf(in)
	info.Code, info.Name, info.NameZh, info.Kind = r.Code, r.Name, r.NameZh, r.Kind
	if x, ok := bestKnown()[sym]; ok && r.NameZh == "" {
		en, zh := namesOf(x)
		info.Name, info.NameZh, in.Fund = cmp.Or(info.Name, en), zh, in.Fund || x.Fund
	}
	if in.Fund { // traded like a stock: only the search tells them apart
		info.Kind, info.Fund = "stock", true
	}
	info.SetTick(in.Tick)
	v, ok := indexVenues[sym]
	if !ok {
		v = venues[prefix]
	}
	info.Exchange, info.Currency = cmp.Or(v.exchange, prefix), v.currency
	if v.regular != nil {
		info.Hours.Regular = v.regular
	}
	switch {
	case market.IsUSStock(sym):
		info.Hours.Extended = [][2]string{{"04:00", "09:30"}, {"16:00", "20:00"}}
	case isFuture(sym):
		info.Hours.Extended = [][2]string{{"18:00", "17:00"}} // the whole session, from the evening before
	case in.FX:
		info.Currency = in.ID[len(in.ID)-3:]
		info.Hours.AllDay = true
	case market.IsCnFuture(sym):
		info.Currency = "CNY"
	}
	info.Hours.Calendar = market.CalendarOf(sym)
	if p := PointOf(sym); p != 1 {
		info.Point = p
	}
	if market.HasRolls(sym) {
		front := strings.TrimSuffix(sym, "2!")
		info.Months = []string{front, front + "2!"}
	}
	info.HasVolume = !in.FX && !market.IsNextFuture(sym) && sym != "CBOE:VIX" && sym != "TVC:DXY"
	info.Source = sourceOf(sym)
	switch {
	case in.Delay > 0:
		info.Delay = Delay(math.Ceil(in.Delay.Minutes()))
	case liveListed[sym] || liveListed[prefix]:
		info.Delay = DelayNone
	}
	return info, nil
}

func (info *Info) crypto(sym string) {
	info.Kind = "crypto"
	info.Code = market.Code(sym)
	info.Name = info.Code
	info.Hours = Hours{Regular: [][2]string{{"00:00", "24:00"}}, Extended: [][2]string{}, Weekend: true, AllDay: true}
	if market.IsBiquote(sym) {
		info.Exchange, info.Source = "biquote", "biquote"
		info.Hours = Hours{Regular: [][2]string{}, Extended: [][2]string{}}
		info.HasVolume = false
		if in, ok := spotOf(sym); ok {
			info.Kind, info.Code, info.Name, info.Currency = "fx", in.Code, in.Name, "USD"
			info.SetTick(in.Tick)
		}
		return
	}
	ex, _ := market.ExchangeOf(sym)
	info.Unlisted = ex.Prefix == "" && strings.Contains(sym, ":")
	info.Exchange, info.Source = exchangeName(sym), ex.Name
	info.Delay = DelayNone // the exchange's own public feed
	for _, q := range quoteCurrencies {
		if base, ok := strings.CutSuffix(info.Code, q); ok && base != "" {
			info.Currency = q
			info.Name = base + " / " + q
			break
		}
	}
	if market.IsPerp(sym) {
		info.Name += " perpetual"
	}
}

// SetTick sets the price step and the decimals that go with it.
func (info *Info) SetTick(tick float64) {
	if !(tick > 0) || math.IsInf(tick, 0) {
		return
	}
	s := strconv.FormatFloat(tick, 'f', -1, 64)
	decimals := 0
	if i := strings.IndexByte(s, '.'); i >= 0 {
		decimals = len(s) - i - 1
	}
	if decimals > 12 { // 10^-4 worked out in floating point
		decimals = int(math.Ceil(-math.Log10(tick) - 1e-9))
		tick = math.Pow(10, -float64(decimals))
	}
	info.Tick, info.Decimals = &tick, &decimals
}

const (
	infoAge      = 24 * time.Hour
	infoRetry    = 5 * time.Minute
	maxInfoCache = 2000
)

// infoCache remembers what sources said of their symbols.
type infoCache struct {
	mu sync.Mutex
	m  map[string]cachedSymbol
}

type cachedSymbol struct {
	sym  market.Symbol
	ok   bool
	till time.Time
}

func (p *Upstream) Info(ctx context.Context, sym string, lookup bool) (Info, error) {
	info, err := StaticInfo(sym)
	if err != nil {
		return info, err
	}
	if in, ok := p.search.known(sym); ok {
		r := resultOf(in)
		info.Name, info.NameZh, info.Fund = r.Name, r.NameZh, in.Fund
	}
	venue, all := p.search.venue(sym)
	info.Exchange = cmp.Or(venue, info.Exchange)
	info.Ticker = TickerOf(sym, venue)
	info.Unlisted = info.Unlisted || all && venue == "" && market.IsUSStock(sym)
	if in, _ := market.InstrumentOf(sym); in.Future || in.FX || in.Index {
		return info, nil // the tables have it all
	}

	p.infos.mu.Lock()
	got, ok := p.infos.m[sym]
	p.infos.mu.Unlock()
	if lookup && (!ok || time.Now().After(got.till)) {
		got = p.askSymbol(ctx, sym)
		p.infos.mu.Lock()
		if p.infos.m == nil || len(p.infos.m) >= maxInfoCache {
			p.infos.m = map[string]cachedSymbol{}
		}
		p.infos.m[sym] = got
		p.infos.mu.Unlock()
	}
	if got.ok {
		info.SetTick(got.sym.Tick)
		if info.Kind != "crypto" {
			info.Name = cmp.Or(info.Name, got.sym.Desc)
		} else if got.sym.Quote != "" {
			info.Currency = got.sym.Quote
		}
	}
	return info, nil
}

func (p *Upstream) askSymbol(ctx context.Context, sym string) cachedSymbol {
	out := cachedSymbol{till: time.Now().Add(infoRetry)}
	f, err := p.feedOf(sym)
	if err != nil {
		return out
	}
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	if list, err := f.Symbols(ctx, sym); err == nil && len(list) == 1 {
		out = cachedSymbol{sym: list[0], ok: true, till: time.Now().Add(infoAge)}
	}
	return out
}
