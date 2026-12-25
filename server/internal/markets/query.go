package markets

import (
	"cmp"
	"context"
	"math"
	"slices"
	"strings"
	"time"

	"chartwick/internal/stats"
)

// Row is a line of the table. A number that is not known is nil and left out.
type Row struct {
	Symbol   string `json:"symbol"`
	Name     string `json:"name"`
	Venue    string `json:"venue,omitempty"`
	Sector   string `json:"sector,omitempty"`
	Industry string `json:"industry,omitempty"`
	Index    string `json:"index,omitempty"`   // several with commas, in the tables of other countries
	NDX      bool   `json:"ndx,omitempty"`     // in the Nasdaq-100
	Country  string `json:"country,omitempty"` // of the headquarters, ISO 3166

	Price     *float64 `json:"price,omitempty"`
	Pct       *float64 `json:"pct,omitempty"` // of the regular session, percent
	Chg       *float64 `json:"chg,omitempty"`
	Min60     *float64 `json:"pct60m,omitempty"` // of the last 60 minutes of trading, percent; see pulse.go
	Min240    *float64 `json:"pct240m,omitempty"`
	Gap       *float64 `json:"gap,omitempty"` // the open against the close before, percent
	Open      *float64 `json:"open,omitempty"`
	High      *float64 `json:"high,omitempty"`
	Low       *float64 `json:"low,omitempty"`
	Range     *float64 `json:"range,omitempty"` // high to low, percent of the close before
	Volume    *float64 `json:"volume,omitempty"`
	AvgVolume *float64 `json:"avgVolume,omitempty"`
	RelVolume *float64 `json:"relVolume,omitempty"` // the volume so far, in average days
	Turnover  *float64 `json:"turnover,omitempty"`  // dollars
	Cap       *float64 `json:"cap,omitempty"`
	CapFrom   string   `json:"capFrom,omitempty"` // as Facts.CapFrom
	PE        *float64 `json:"pe,omitempty"`
	PEFrom    string   `json:"peFrom,omitempty"` // this and the next three as in Facts
	PEWhy     string   `json:"peWhy,omitempty"`
	EPS       *float64 `json:"eps,omitempty"`
	EPSEnd    string   `json:"epsEnd,omitempty"`
	YearHigh  *float64 `json:"yearHigh,omitempty"`
	YearLow   *float64 `json:"yearLow,omitempty"`
	FromHigh  *float64 `json:"fromHigh,omitempty"` // percent, 0 at the year's high
	FromLow   *float64 `json:"fromLow,omitempty"`
	At        int64    `json:"at,omitempty"` // the last trade, Unix seconds
	// Quote is what a pair of coins is priced in: the end of its code.
	Quote string `json:"quote,omitempty"`
	// Ext is there when a column of the hours outside the regular ones is asked for.
	Ext *Ext `json:"ext,omitempty"`
	*CoinNumbers
	*PoolNumbers
	*AbroadNumbers

	// Tech has the columns of daily bars that were asked for.
	Tech map[string]float64 `json:"tech,omitempty"`

	// Fund has the columns of the company's reports that were asked for, Ends
	// the ends of their periods: "q", "y" and "t". FundWhy says why one is
	// missing: "reading", "none", "old" or, of amounts, "currency".
	Fund    map[string]float64 `json:"fund,omitempty"`
	Ends    map[string]string  `json:"ends,omitempty"`
	FundWhy string             `json:"fundWhy,omitempty"`
	Ex      string             `json:"ex,omitempty"` // the next ex-date that is announced

	cik     int
	figures *stats.Figures
	lines   map[string][]float64 // by column, the newest value last
	sheet   *sheet
	today   int32
	paid    float64 // the dividends of a year, if pays
	pays    bool
}

// code is what the row is looked for and sorted by.
func (r *Row) code() string {
	if r.CoinNumbers != nil {
		return r.Code
	}
	if r.AbroadNumbers != nil {
		return abroadCodeOf(r.Symbol)
	}
	return codeOf(r.Symbol)
}

// isIn is whether the row is in one of the indices.
func (r *Row) isIn(indices []string) bool {
	for id := range strings.SplitSeq(r.Index, ",") {
		if slices.Contains(indices, id) {
			return true
		}
	}
	return false
}

// numbers are the columns that can be sorted and filtered by.
var numbers = map[string]func(*Row) *float64{
	"price": func(r *Row) *float64 { return r.Price }, "pct": func(r *Row) *float64 { return r.Pct }, "chg": func(r *Row) *float64 { return r.Chg },
	"gap": func(r *Row) *float64 { return r.Gap }, "open": func(r *Row) *float64 { return r.Open }, "high": func(r *Row) *float64 { return r.High },
	"low": func(r *Row) *float64 { return r.Low }, "range": func(r *Row) *float64 { return r.Range }, "volume": func(r *Row) *float64 { return r.Volume },
	"avgVolume": func(r *Row) *float64 { return r.AvgVolume }, "relVolume": func(r *Row) *float64 { return r.RelVolume },
	"turnover": func(r *Row) *float64 { return r.Turnover }, "cap": func(r *Row) *float64 { return r.Cap }, "pe": func(r *Row) *float64 { return r.PE },
	"yearHigh": func(r *Row) *float64 { return r.YearHigh }, "yearLow": func(r *Row) *float64 { return r.YearLow },
	"pct60m": func(r *Row) *float64 { return r.Min60 }, "pct240m": func(r *Row) *float64 { return r.Min240 },
	"fromHigh": func(r *Row) *float64 { return r.FromHigh }, "fromLow": func(r *Row) *float64 { return r.FromLow },
}

var words = map[string]func(*Row) string{
	"symbol": (*Row).code, "name": func(r *Row) string { return r.Name },
	"sector": func(r *Row) string { return r.Sector }, "industry": func(r *Row) string { return r.Industry },
	"country": func(r *Row) string { return r.Country },
}

// IsNumber is whether id is a column of numbers, IsColumn whether it is any.
func IsNumber(id string) bool { return numbers[id] != nil || IsLine(id) }
func IsColumn(id string) bool { return IsNumber(id) || words[id] != nil }

// Between is a condition on a column of numbers, both ends in it. A stock
// without the number does not meet it.
type Between struct {
	Column   string
	Min, Max float64 // infinite for none
}

// OrdersMost is how many columns a question may name in Then.
const OrdersMost = 3

// Order is a column to sort by.
type Order struct {
	Column string
	Up     bool
}

// Query is what a page asks for.
type Query struct {
	Text    string // a code's beginning or a part of a name
	Sectors []string
	Index   []string
	// Industries, Venues and Countries are of stocks, nil for all.
	Industries, Venues, Countries []string
	Where                         []Between
	Compare                       []Compare
	Only                          []string // symbols, nil for all
	// OneClass leaves one class of shares of each company, the one traded most.
	OneClass bool
	// ByIndustry is for Lists: their groups are the industries, not the sectors.
	ByIndustry bool
	// Judged has the reply say who does not meet the conditions, too.
	Judged bool
	// Cols are the columns of daily bars and of the companies' reports that the
	// rows are to have.
	Cols []string

	Sort string // a column, "" for market value
	Up   bool
	// Then are the next columns to go by, among rows that are equal so far.
	Then          []Order
	Offset, Limit int
}

// Reply is a page of the table.
type Reply struct {
	// State is "ok", "reading" while the table is being filled for the first
	// time, or "unavailable" when a source refused and is left alone.
	State string `json:"state"`
	Rows  []Row  `json:"rows"`
	Total int    `json:"total"` // that meet the conditions
	Count int    `json:"count"` // in the table
	// Unknown is how many meet every condition that can be judged, but have no
	// value for another; they are not in Total.
	Unknown int `json:"unknown,omitempty"`
	// Unsure are the symbols of Unknown.
	Unsure []string `json:"-"`
	// Out are the symbols that were judged and do not meet the conditions, if
	// Query.Judged. One that is in none of these lists is not in the table now,
	// or another class of its company stands for it.
	Out []string `json:"-"`
	// Stale is whether the prices are older than they are while somebody looks:
	// those of the last visit, or of before the source fell silent.
	Stale bool `json:"-"`
	// Technical is there when a column of daily bars is asked for.
	Technical *Technical `json:"technical,omitempty"`
	// Fundamentals is there when one of the companies' reports is.
	Fundamentals *Fundamentals `json:"fundamentals,omitempty"`
	// Extended is there when a column of the hours outside the regular ones is.
	Extended *Extended `json:"extended,omitempty"`
	// AsOf is when the prices were read, the oldest of them; Unix seconds.
	AsOf int64 `json:"asOf"`
	// PriceAt is of when the newest trade of the table is, in the tables of other
	// countries: a source may be late. Late is by how many minutes this one is by
	// rule, while the market trades.
	PriceAt    int64 `json:"priceAt,omitempty"`
	Late       int   `json:"late,omitempty"`
	EarningsAt int64 `json:"earningsAt,omitempty"`
	// Next is when a source that refused is asked again.
	Next int64 `json:"next,omitempty"`
	// FilingsNext and CountsNext are when the SEC or the second source of share
	// numbers is asked again after a refusal. The rest of the table goes on.
	FilingsNext int64    `json:"filingsNext,omitempty"`
	CountsNext  int64    `json:"countsNext,omitempty"`
	Sources     []string `json:"sources"`
	// Without are the exchanges whose pairs are missing, or some of them.
	Without []string `json:"without,omitempty"`
	// Market, Currency and Hours are of the tables of other countries.
	Market   string `json:"market,omitempty"`
	Currency string `json:"currency,omitempty"`
	Hours    *Hours `json:"hours,omitempty"`
}

const (
	firstWait = 8 * time.Second // for the first numbers
	// staleAge is when prices that are asked for every five minutes are too old
	// to say of anything that it has happened now: a few looks, and a round.
	staleAge = 20 * time.Minute
	// LimitMost is how many rows a page may have: all of them, for the heatmap
	// and for a file.
	LimitMost = 2000
)

func num(v float64) *float64 {
	if v == 0 {
		return nil
	}
	return known(v)
}

// known is v, nil for what JSON has no word for: one such number in a row
// would cost the whole answer.
func known(v float64) *float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return nil
	}
	return &v
}

func percent(v, of float64) *float64 {
	if !(v > 0) || !(of > 0) {
		return nil
	}
	return known(math.Round((v/of-1)*1e4) / 100)
}

// yearRange is the lowest and highest of the year with today in it: the source
// adds a day to them after its close. Prices of twice as much, or half, are of
// before a split, and then neither is known.
func yearRange(q Quote) (low, high float64) {
	low, high = q.YearLow, q.YearHigh
	if low > 0 && q.Price < low/2 || high > 0 && q.Price > high*2 {
		return 0, 0
	}
	if high > 0 {
		high = max(high, q.High, q.Price)
	}
	if low > 0 {
		low = min(low, q.Price)
		if q.Low > 0 {
			low = min(low, q.Low)
		}
	}
	return low, high
}

// row is q as the table shows it. The caller holds s.mu.
func (s *Store) row(q Quote) Row {
	c, l := classOf(q.Symbol), s.listed[q.Symbol]
	if s.twin != nil {
		c = Class{Sector: l.Kind}
	}
	yearLow, yearHigh := yearRange(q)
	r := Row{
		Symbol: q.Symbol, Name: cmp.Or(l.Name, codeOf(q.Symbol)), Venue: l.Venue, Sector: c.Sector, Industry: c.Industry, Index: c.Index, NDX: c.NDX, Country: c.Country, cik: c.CIK,
		Price: num(q.Price), Pct: percent(q.Price, q.Prev), Gap: percent(q.Open, q.Prev), Open: num(q.Open), High: num(q.High), Low: num(q.Low),
		Volume: num(q.Volume), AvgVolume: num(q.AvgVolume), Turnover: num(q.Turnover),
		YearHigh: num(yearHigh), YearLow: num(yearLow), FromHigh: percent(q.Price, yearHigh), FromLow: percent(q.Price, yearLow), At: q.At / 1000,
	}
	if q.Prev > 0 {
		r.Chg = known(math.Round((q.Price-q.Prev)*1e4) / 1e4)
		if q.High > 0 && q.Low > 0 {
			r.Range = num(math.Round((q.High-q.Low)/q.Prev*1e4) / 100)
		}
	}
	if q.Volume > 0 && q.AvgVolume > 0 {
		r.RelVolume = num(math.Round(q.Volume/q.AvgVolume*100) / 100)
	}
	if s.twin != nil { // a fund earns nothing itself
		size, from := fundSize(q)
		r.Cap, r.CapFrom = num(size), from
		return r
	}
	worth, from := s.worth(q)
	r.Cap, r.CapFrom = num(worth), from
	pe := s.pe(q, c, worth)
	r.PE, r.PEFrom, r.PEWhy, r.EPS, r.EPSEnd = num(math.Round(pe.PE*100)/100), pe.From, pe.Why, num(pe.EPS), pe.End
	return r
}

// table is every row, those the source no longer has left out.
func (s *Store) table() (rows []Row, asOf int64) {
	in := s.wanted(s.kept.Ranked)
	for _, sym := range in {
		q, ok := s.kept.Quotes[sym]
		if !ok || q.Got < s.kept.Round {
			continue
		}
		if s.kept.Round == 0 && (asOf == 0 || q.Got < asOf) {
			asOf = q.Got
		}
		r := s.row(q)
		r.Min60, r.Min240 = s.beats.move(q, hourBack, hourOff), s.beats.move(q, fourBack, fourOff)
		rows = append(rows, r)
	}
	return rows, cmp.Or(s.kept.Round, asOf) / 1000
}

// first waits until the first prices are there: a step may also be that of the
// filings. The caller holds s.mu, which it lets go meanwhile.
func (s *Store) first(ctx context.Context) {
	late := time.After(firstWait)
	for len(s.kept.Quotes) == 0 && s.busy {
		step, over := s.step, false
		s.mu.Unlock()
		select {
		case <-step:
		case <-ctx.Done():
			over = true
		case <-late:
			over = true
		}
		s.mu.Lock()
		if over {
			return
		}
	}
}

// Stocks answers q from the table, and has it read again when it is old. It
// waits only while there is nothing to show.
func (s *Store) Stocks(ctx context.Context, q Query) Reply {
	s.lookFor(q.Extended())
	s.wantDays()
	s.wantSheets()
	s.mu.Lock()
	if len(s.kept.Quotes) == 0 && s.busy {
		s.first(ctx)
	} else if s.listed == nil && len(s.kept.Quotes) > 0 {
		// After a start the names are read from the disk in a moment.
		s.mu.Unlock()
		_ = s.readList()
		s.mu.Lock()
	}
	rows, asOf := s.table()
	out := Reply{State: "ok", Count: len(rows), AsOf: asOf, EarningsAt: s.kept.FiledAt / 1000, Sources: []string{"Sina"}}
	if out.EarningsAt > 0 {
		out.Sources = append(out.Sources, "SEC")
	}
	now := s.now()
	if q.Extended() {
		out.Extended = s.extended(now)
		for i := range rows {
			rows[i].Ext = s.kept.Quotes[rows[i].Symbol].ext(now)
		}
	}
	for _, what := range []string{quotesDown, listDown} {
		if s.down(what, now) {
			out.State, out.Next = "unavailable", max(out.Next, s.outage(what).Until/1000)
		}
	}
	if s.down(filedDown, now) {
		out.FilingsNext = s.kept.Down[filedDown].Until / 1000
	}
	if s.down(countsDown, now) {
		out.CountsNext = s.kept.Down[countsDown].Until / 1000
	}
	out.Stale = !fresh(s.kept.Round, now, staleAge) || q.Extended() && s.kept.extStale(now)
	if out.State == "ok" && s.kept.RankAt == 0 {
		out.State = "reading"
	}
	s.mu.Unlock()

	if q.technical() && s.days != nil {
		var day int32
		var live bool
		var left int
		if q.judges() {
			day, live, left = s.addFigures(ctx, rows, q.lines())
		}
		out.Technical = s.technicalOf(rows).of(day, live, left, now)
	}
	if q.fundamental() && s.papers != nil {
		if q.judgesBy() {
			s.addSheets(rows)
		}
		out.Fundamentals = s.fundamentalsOf(rows)
	}
	out = q.answer(out, rows)
	if out.Fundamentals != nil {
		s.addSheets(out.Rows)
		q.fundamentals(out.Rows, now)
	}
	if out.Technical != nil {
		if !q.judges() { // else they have them
			day, live, left := s.addFigures(ctx, out.Rows, q.lines())
			out.Technical.of(day, live, left, now)
		}
		q.columns(out.Rows)
	}
	return out
}

// answer puts the page of rows that q asks for in out.
func (q Query) answer(out Reply, rows []Row) Reply {
	rows, out.Unsure, out.Out = q.choose(rows)
	out.Unknown = len(out.Unsure)
	out.Total = len(rows)
	from := min(max(q.Offset, 0), len(rows))
	out.Rows = append([]Row{}, rows[from:min(from+q.Limit, len(rows))]...)
	return out
}

// choose are the rows that meet the conditions, in order, and which others
// may meet them but have no value to say so; not are those that do not, if
// q.Judged.
func (q Query) choose(rows []Row) (_ []Row, unknown, not []string) {
	only := map[string]bool{}
	for _, sym := range q.Only {
		only[sym] = true
	}
	text := strings.ToUpper(strings.TrimSpace(q.Text))
	code := strings.ReplaceAll(text, ".", "-")
	pair := strings.ReplaceAll(text, "/", "") // "BTC/USDT", as its code is shown
	// A row is a large thing: which ones there are and their order are found by their places.
	in := make([]*Row, 0, len(rows))
	fits := func(r *Row) (is, known bool) {
		if q.Only != nil && !only[r.Symbol] ||
			len(q.Sectors) > 0 && !slices.Contains(q.Sectors, cmp.Or(r.Sector, "other")) ||
			len(q.Index) > 0 && !r.isIn(q.Index) && !(r.NDX && slices.Contains(q.Index, "ndx")) ||
			len(q.Countries) > 0 && !slices.Contains(q.Countries, cmp.Or(r.Country, "other")) ||
			len(q.Industries) > 0 && !slices.Contains(q.Industries, cmp.Or(r.Industry, "other")) ||
			len(q.Venues) > 0 && !slices.Contains(q.Venues, r.Venue) ||
			text != "" && !strings.HasPrefix(strings.ToUpper(r.code()), code) && !(r.Quote != "" && strings.HasPrefix(r.code(), pair)) && !strings.Contains(strings.ToUpper(r.Name), text) && !r.abroadIs(text) {
			return false, true
		}
		missing := false
		for _, w := range q.Where {
			is, known := w.meets(r)
			if known && !is {
				return false, true
			}
			missing = missing || !known
		}
		for _, c := range q.Compare {
			is, known := c.meets(r)
			if known && !is {
				return false, true
			}
			missing = missing || !known
		}
		return !missing, !missing
	}
	for i := range rows {
		switch is, known := fits(&rows[i]); {
		case is:
			in = append(in, &rows[i])
		case !known:
			unknown = append(unknown, rows[i].Symbol)
		case q.Judged:
			not = append(not, rows[i].Symbol)
		}
	}
	if q.OneClass {
		in = oneClass(in)
	}
	var by []func(a, b *Row) int
	for _, o := range append([]Order{{cmp.Or(q.Sort, "cap"), q.Up}}, q.Then...) {
		by = append(by, o.compare())
	}
	slices.SortStableFunc(in, func(a, b *Row) int {
		for _, of := range by {
			if c := of(a, b); c != 0 {
				return c
			}
		}
		return strings.Compare(a.Symbol, b.Symbol)
	})
	out := make([]Row, len(in))
	for i, r := range in {
		out[i] = *r
	}
	return out, unknown, not
}

// compare is the order of two rows by the column: what is not known comes last,
// either way.
func (o Order) compare() func(a, b *Row) int {
	if word := words[o.Column]; word != nil {
		return func(a, b *Row) int {
			x, y := word(a), word(b)
			if x == "" || y == "" {
				return cmp.Compare(b2i(x == ""), b2i(y == ""))
			}
			return turned(strings.Compare(strings.ToUpper(x), strings.ToUpper(y)), !o.Up)
		}
	}
	of := numberOf(o.Column)
	return func(a, b *Row) int {
		x, y := of(a), of(b)
		if x == nil || y == nil {
			return cmp.Compare(b2i(x == nil), b2i(y == nil))
		}
		return turned(cmp.Compare(*x, *y), !o.Up)
	}
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

func turned(c int, turn bool) int {
	if turn {
		return -c
	}
	return c
}

// oneClass keeps of each company the shares that are traded most: the market
// value of each class is that of the whole company.
func oneClass(rows []*Row) []*Row {
	traded := func(r *Row) float64 {
		if r.Turnover != nil {
			return *r.Turnover
		}
		return 0
	}
	best := map[int]int{}
	for i, r := range rows {
		if j, ok := best[r.cik]; r.cik != 0 && (!ok || traded(r) > traded(rows[j])) {
			best[r.cik] = i
		}
	}
	out := rows[:0:0]
	for i, r := range rows {
		if r.cik == 0 || best[r.cik] == i {
			out = append(out, r)
		}
	}
	return out
}
