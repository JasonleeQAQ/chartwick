package markets

import (
	"cmp"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"log"
	"maps"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"candle/market"

	"chartwick/internal/fsutil"
)

const (
	abroadFile  = "abroad.json"
	abroadPause = 3 * time.Second  // between two requests, for all the markets together
	abroadLate  = 30 * time.Minute // after the close until the day's numbers are the last
)

// abroad.txt has the companies of Wikidata, without their sectors.
//
//go:embed abroad.txt
var abroadList string

// abroadPlace is a stock's line in the list.
type abroadPlace struct {
	symbol, sector, industry string
	index                    bool // in the market's best known index, * in the list; the one here has none
}

// abroadMarket is a country's stocks.
type abroadMarket struct {
	currency, index string
	hours           Hours
	stocks          []abroadPlace
}

// Hours are when a market trades, in its own time.
type Hours struct {
	Zone     string      `json:"tz"`
	Sessions [][2]string `json:"sessions"` // "09:30" to "12:00"
}

// abroadMarkets are the tables of other countries by the name the API gives them.
var abroadMarkets = sync.OnceValue(func() map[string]*abroadMarket {
	out := map[string]*abroadMarket{
		"hk": {currency: "HKD", hours: Hours{"Asia/Hong_Kong", [][2]string{{"09:30", "12:00"}, {"13:00", "16:00"}}}},
		"cn": {currency: "CNY", hours: Hours{"Asia/Shanghai", [][2]string{{"09:30", "11:30"}, {"13:00", "15:00"}}}},
		"jp": {currency: "JPY", hours: Hours{"Asia/Tokyo", [][2]string{{"09:00", "11:30"}, {"12:30", "15:30"}}}},
	}
	for l := range strings.Lines(abroadList) {
		f := strings.Split(strings.TrimSpace(l), "|")
		if len(f) != 4 || out[f[0]] == nil {
			continue
		}
		m := out[f[0]]
		for code := range strings.FieldsSeq(f[3]) {
			code, in := strings.CutSuffix(code, "*")
			m.stocks = append(m.stocks, abroadPlace{symbol: abroadSymbol(f[0], code), sector: f[1], industry: f[2], index: in})
		}
	}
	return out
})

func abroadSymbol(market, code string) string {
	if of, ok := strings.CutPrefix(code, "sh"); ok {
		return "SSE:" + of
	} else if of, ok := strings.CutPrefix(code, "sz"); ok {
		return "SZSE:" + of
	}
	return map[string]string{"hk": "HKEX:", "jp": "TSE:"}[market] + code
}

// IsAbroad is whether a market is one of the tables of other countries.
func IsAbroad(market string) bool { return abroadMarkets()[market] != nil }

// AbroadNumbers are the columns only these stocks have. The changes are over
// sessions, not months: that is how the source counts.
type AbroadNumbers struct {
	NameZh string   `json:"nameZh,omitempty"`
	Pct5   *float64 `json:"pct5,omitempty"`
	Pct10  *float64 `json:"pct10,omitempty"`
	Pct20  *float64 `json:"pct20,omitempty"`
	Pct60  *float64 `json:"pct60,omitempty"`
	PctYtd *float64 `json:"pctYtd,omitempty"`
	PctY   *float64 `json:"pctY,omitempty"`
	Yield  *float64 `json:"yield,omitempty"`
}

// abroadColumns are those that these tables have.
var abroadColumns = map[string]bool{}

// abroadOwn are those of AbroadNumbers.
var abroadOwn = map[string]bool{}

func init() {
	for id := range strings.FieldsSeq("symbol name sector industry price pct chg gap open high low range volume relVolume turnover cap pe yearHigh yearLow fromHigh fromLow") {
		abroadColumns[id] = true
	}
	for id, of := range map[string]func(*AbroadNumbers) *float64{
		"pct5": func(a *AbroadNumbers) *float64 { return a.Pct5 }, "pct10": func(a *AbroadNumbers) *float64 { return a.Pct10 },
		"pct20": func(a *AbroadNumbers) *float64 { return a.Pct20 }, "pct60": func(a *AbroadNumbers) *float64 { return a.Pct60 },
		"pctYtd": func(a *AbroadNumbers) *float64 { return a.PctYtd }, "pctY": func(a *AbroadNumbers) *float64 { return a.PctY },
		"yield": func(a *AbroadNumbers) *float64 { return a.Yield },
	} {
		abroadColumns[id], abroadOwn[id] = true, true
		numbers[id] = func(r *Row) *float64 {
			if r.AbroadNumbers == nil {
				return nil
			}
			return of(r.AbroadNumbers)
		}
	}
}

// AbroadOnly is whether q names a column that only these tables have.
func (q Query) AbroadOnly() bool {
	return slices.ContainsFunc(q.asks(), func(id string) bool { return abroadOwn[id] })
}

// Abroad is whether the tables of other countries can answer q.
func (q Query) Abroad() bool {
	return len(q.Cols) == 0 && len(q.Countries) == 0 && !slices.ContainsFunc(q.Compare, Compare.crosses) &&
		!slices.ContainsFunc(q.asks(), func(id string) bool { return id != "" && !abroadColumns[id] })
}

// AbroadSource is where the prices come from.
type AbroadSource interface {
	// AbroadQuotes are those of up to market.AbroadBatch symbols, in one request.
	AbroadQuotes(ctx context.Context, symbols []string) ([]market.AbroadQuote, error)
}

func (w *Web) AbroadQuotes(ctx context.Context, symbols []string) ([]market.AbroadQuote, error) {
	return w.backup.AbroadQuotes(ctx, symbols)
}

// AbroadConfig is what the tables need; Now and Pause may be left out.
type AbroadConfig struct {
	Source AbroadSource
	Dir    string
	Now    func() time.Time
	Pause  time.Duration // below 0 for none
}

// Abroad has the tables of other countries, each read while someone looks at it.
type Abroad struct {
	src   AbroadSource
	file  string
	now   func() time.Time
	pause time.Duration
	turn  chan struct{} // one request at a time: it is one source

	ctx  context.Context
	stop context.CancelFunc
	wg   sync.WaitGroup
	disk sync.Mutex

	mu   sync.Mutex
	kept keptAbroad
	busy map[string]bool
	step chan struct{} // closed when something was read or a run ended
}

type keptAbroad struct {
	Tables map[string]*abroadTable `json:"tables"`
	Down   Outage                  `json:"down"` // since the last refusal, for all of them
}

type abroadTable struct {
	Quotes map[string]market.AbroadQuote `json:"quotes"`
	Round  int64                         `json:"round"` // Unix ms, when the last whole round began
}

// OpenAbroad reads what is kept in the directory.
func OpenAbroad(c AbroadConfig) (*Abroad, error) {
	if c.Now == nil {
		c.Now = time.Now
	}
	if c.Pause == 0 {
		c.Pause = abroadPause
	}
	if err := os.MkdirAll(c.Dir, 0o700); err != nil {
		return nil, err
	}
	ctx, stop := context.WithCancel(context.Background())
	a := &Abroad{
		src: c.Source, file: filepath.Join(c.Dir, abroadFile), now: c.Now, pause: max(c.Pause, 0), turn: make(chan struct{}, 1),
		ctx: ctx, stop: stop, busy: map[string]bool{}, step: make(chan struct{}),
	}
	if err := readJSON(a.file, &a.kept); err != nil {
		log.Printf("warn read %s err=%v: begins anew", abroadFile, err)
		a.kept = keptAbroad{}
	}
	if a.kept.Tables == nil {
		a.kept.Tables = map[string]*abroadTable{}
	}
	for name := range abroadMarkets() {
		if t := a.kept.Tables[name]; t == nil || t.Quotes == nil {
			a.kept.Tables[name] = &abroadTable{Quotes: map[string]market.AbroadQuote{}}
		}
	}
	return a, nil
}

func (a *Abroad) Close() {
	a.stop()
	a.wg.Wait()
}

func (a *Abroad) told() {
	close(a.step)
	a.step = make(chan struct{})
}

// due is whether a table read at round (Unix ms) is old: while its market
// trades after a few minutes, else when a day has ended since. Holidays are not
// known here; on one of them a table that is looked at is read for nothing.
func (h Hours) due(round int64, now time.Time) bool {
	zone, err := time.LoadLocation(h.Zone)
	if err != nil {
		return true
	}
	at := func(day time.Time, clock string) time.Time {
		t, _ := time.Parse("15:04", clock)
		return time.Date(day.Year(), day.Month(), day.Day(), t.Hour(), t.Minute(), 0, 0, zone)
	}
	day := now.In(zone)
	for back := range 8 {
		d := day.AddDate(0, 0, -back)
		if d.Weekday() == time.Saturday || d.Weekday() == time.Sunday {
			continue
		}
		over := at(d, h.Sessions[len(h.Sessions)-1][1]).Add(abroadLate)
		if !now.Before(over) {
			return round < over.UnixMilli()
		}
		if !now.Before(at(d, h.Sessions[0][0])) {
			return now.UnixMilli()-round >= openAge.Milliseconds()
		}
	}
	return round == 0
}

// look starts a round of a market when its table is old. The caller holds a.mu.
func (a *Abroad) look(name string) {
	now := a.now()
	if a.busy[name] || now.UnixMilli() < a.kept.Down.Until || a.ctx.Err() != nil || !abroadMarkets()[name].hours.due(a.kept.Tables[name].Round, now) {
		return
	}
	a.busy[name] = true
	a.wg.Go(func() {
		err := a.refresh(name)
		a.mu.Lock()
		a.busy[name] = false
		if err != nil && !errors.Is(err, errResting) && a.ctx.Err() == nil {
			wait := waitAfter(err, a.kept.Down.Times)
			a.kept.Down = Outage{Until: a.now().Add(wait).UnixMilli(), Times: a.kept.Down.Times + 1}
			log.Printf("markets %s err=%v next=%s", name, err, wait)
		}
		a.told()
		a.mu.Unlock()
		a.write()
	})
}

func (a *Abroad) write() {
	a.disk.Lock()
	defer a.disk.Unlock()
	a.mu.Lock()
	kept := keptAbroad{Tables: map[string]*abroadTable{}, Down: a.kept.Down}
	for name, t := range a.kept.Tables {
		kept.Tables[name] = &abroadTable{Quotes: maps.Clone(t.Quotes), Round: t.Round}
	}
	a.mu.Unlock()
	data, err := json.Marshal(kept)
	if err == nil {
		err = fsutil.WriteFileAtomic(a.file, data)
	}
	if err != nil {
		log.Printf("warn write %s err=%v", abroadFile, err)
	}
}

// refresh reads all quotes of a market. A stock without a price keeps its last
// one; one that the source does not know any more goes.
func (a *Abroad) refresh(name string) error {
	began := a.now().UnixMilli()
	stocks := abroadMarkets()[name].stocks
	seen := map[string]bool{}
	for from := 0; from < len(stocks); from += market.AbroadBatch {
		var ask []string
		for _, s := range stocks[from:min(from+market.AbroadBatch, len(stocks))] {
			ask = append(ask, s.symbol)
		}
		got, err := a.batch(ask)
		if err != nil {
			return err
		}
		a.mu.Lock()
		for _, q := range got {
			seen[q.Symbol] = true
			a.kept.Tables[name].Quotes[q.Symbol] = q
		}
		a.told()
		a.mu.Unlock()
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	t := a.kept.Tables[name]
	old := began - (14 * 24 * time.Hour).Milliseconds()
	maps.DeleteFunc(t.Quotes, func(symbol string, q market.AbroadQuote) bool { return !seen[symbol] && q.At < old })
	t.Round = began
	a.kept.Down = Outage{} // not before: a source may answer once and refuse the next
	return nil
}

// batch asks once, a while after the question before, of whichever market.
func (a *Abroad) batch(symbols []string) ([]market.AbroadQuote, error) {
	select {
	case a.turn <- struct{}{}:
	case <-a.ctx.Done():
		return nil, a.ctx.Err()
	}
	defer func() { // the next one waits, not the one that has its answer
		a.wg.Go(func() {
			select {
			case <-time.After(a.pause):
			case <-a.ctx.Done():
			}
			<-a.turn
		})
	}()
	a.mu.Lock()
	resting := a.now().UnixMilli() < a.kept.Down.Until
	a.mu.Unlock()
	if resting { // another market was refused while this waited
		return nil, errResting
	}
	ctx, cancel := context.WithTimeout(a.ctx, 30*time.Second)
	defer cancel()
	return a.src.AbroadQuotes(ctx, symbols)
}

// overSessions is a change over n sessions, nil for a stock that has not been
// listed for so long: the source then has the change since its price of issue
// there, the same as in the year so far. In the weeks in which the year has
// about n sessions they are alike for all stocks, and nothing can be told.
func overSessions(q market.AbroadQuote, pct *float64, n int) *float64 {
	if pct == nil || q.PctYtd == nil || *pct != *q.PctYtd || *pct == 0 {
		return pct
	}
	weekdays := time.UnixMilli(q.At).UTC().YearDay() * 5 / 7
	if holidays := 14; n >= weekdays-holidays && n <= weekdays+2 {
		return pct
	}
	return nil
}

func abroadRow(m *abroadMarket, p abroadPlace, q market.AbroadQuote) Row {
	ex, _, _ := strings.Cut(p.symbol, ":")
	low, high := yearRange(Quote{StockQuote: market.StockQuote{Price: q.Price, High: q.High, Low: q.Low, YearHigh: q.High52, YearLow: q.Low52}})
	r := Row{
		Symbol: p.symbol, Name: cmp.Or(q.Name, q.NameZh, abroadCodeOf(p.symbol)), Venue: ex, Sector: p.sector, Industry: p.industry,
		Price: num(q.Price), Pct: percent(q.Price, q.Prev), Gap: percent(q.Open, q.Prev), Open: num(q.Open), High: num(q.High), Low: num(q.Low),
		Volume: num(q.Volume), RelVolume: num(q.VolRate), Turnover: num(q.Turn), Cap: num(q.Cap),
		YearHigh: num(high), YearLow: num(low), FromHigh: percent(q.Price, high), FromLow: percent(q.Price, low), At: q.At / 1000,
		AbroadNumbers: &AbroadNumbers{NameZh: q.NameZh, Pct5: overSessions(q, q.Pct5, 5), Pct10: overSessions(q, q.Pct10, 10), Pct20: overSessions(q, q.Pct20, 20), Pct60: overSessions(q, q.Pct60, 60), PctYtd: q.PctYtd, PctY: q.PctY, Yield: num(q.Yield)},
	}
	if p.index {
		r.Index = m.index
	}
	switch {
	case q.PE > 0:
		r.PE = num(q.PE)
	case q.PE < 0:
		r.PEWhy = "loss"
	}
	if q.Prev > 0 {
		r.Chg = known(math.Round((q.Price-q.Prev)*1e4) / 1e4)
		if q.High > 0 && q.Low > 0 {
			r.Range = num(math.Round((q.High-q.Low)/q.Prev*1e4) / 100)
		}
	}
	return r
}

func abroadCodeOf(symbol string) string {
	_, code, _ := strings.Cut(symbol, ":")
	return code
}

// List answers q from the table of a market, as Store.Stocks does.
func (a *Abroad) List(ctx context.Context, name string, q Query) Reply {
	m := abroadMarkets()[name]
	a.mu.Lock()
	a.look(name)
	t := a.kept.Tables[name]
	late := time.After(firstWait)
	for over := false; !over && len(t.Quotes) == 0 && a.busy[name]; {
		step := a.step
		a.mu.Unlock()
		select {
		case <-step:
		case <-ctx.Done():
			over = true
		case <-late:
			over = true
		}
		a.mu.Lock()
	}
	hours := m.hours
	out := Reply{State: "ok", AsOf: t.Round / 1000, Sources: []string{"Tencent"}, Market: name, Currency: m.currency, Hours: &hours}
	switch {
	case a.now().UnixMilli() < a.kept.Down.Until:
		out.State, out.Next = "unavailable", a.kept.Down.Until/1000
	case t.Round == 0:
		out.State = "reading"
	}
	quotes := maps.Clone(t.Quotes)
	a.mu.Unlock() // choosing and sorting is for nobody to wait for
	rows := make([]Row, 0, len(quotes))
	for _, p := range m.stocks {
		if quote, ok := quotes[p.symbol]; ok {
			rows = append(rows, abroadRow(m, p, quote))
		}
	}
	out.Count = len(rows)
	return q.answer(out, rows)
}

// abroadTops leave out what these tables cannot say.
var abroadTops = slices.DeleteFunc(slices.Clone(stockTops), func(t topOf) bool { return t.by == "rsi" })

// Lists are those of the stocks of a market that q chooses.
func (a *Abroad) Lists(ctx context.Context, name string, q Query, n int) Lists {
	q.Limit, q.Offset = LimitMost, 0
	return listsOf(abroadTops, a.List(ctx, name, q), n, q.ByIndustry)
}

// abroadIs is whether a text, in capitals, is of the Chinese name or the
// beginning of the code without the zeros before it, as Hong Kong's are said.
func (r *Row) abroadIs(text string) bool {
	return r.AbroadNumbers != nil && (strings.Contains(strings.ToUpper(r.NameZh), text) || strings.HasPrefix(strings.TrimLeft(r.code(), "0"), text))
}
