package portfolio

import (
	"maps"
	"math"
	"slices"
	"strconv"
	"time"
)

// Report is everything the page shows of a portfolio. Money is in its
// currency where nothing else is said, a return is a fraction, and what is
// not known is null.
type Report struct {
	ID       string `json:"id,omitempty"`
	Rev      int64  `json:"rev"`
	AsOf     int64  `json:"asOf"` // Unix seconds
	Currency string `json:"currency"`

	From string `json:"from"` // the first day and the last, "" without transactions
	To   string `json:"to"`

	Cash     bool    `json:"cash"` // whether money paid in is counted
	Free     float64 `json:"free"` // of it what is not in a holding
	Value    float64 `json:"value"`
	Invested float64 `json:"invested"` // what came in less what went out
	Before   float64 `json:"before"`   // the value a day before
	DayIn    float64 `json:"dayIn"`
	DayOut   float64 `json:"dayOut"`
	Fees     float64 `json:"fees"` // that belong to no symbol

	Holdings  []Holding  `json:"holdings"`
	Benchmark *Benchmark `json:"benchmark"`
	Series    Series     `json:"series"`
	Spans     []Span     `json:"spans"`
	Years     []Year     `json:"years"`
	Income    []Income   `json:"income"`

	Rates    []Rate    `json:"rates"`
	Problems []Problem `json:"problems"`
	Gaps     []*Gap    `json:"gaps"`
	// How many more there are than are listed.
	MoreProblems int `json:"moreProblems,omitempty"`
	MoreGaps     int `json:"moreGaps,omitempty"`

	Offers []Offer `json:"offers"`

	Pending []string `json:"pending"` // symbols and pairs whose prices are on their way
	Failed  []string `json:"failed"`  // whose source did not answer
	Unsplit []string `json:"unsplit"` // of which nobody tells the splits
	Lowered []string `json:"lowered"` // whose older prices are lower by the dividends since
	Sources []string `json:"sources"`
	// Broken is the first day without a return, as there was no money of
	// one's own left in the portfolio.
	Broken string `json:"broken,omitempty"`
}

// Holding is what there is, or was, of a symbol.
type Holding struct {
	Symbol   string  `json:"symbol"`
	Short    bool    `json:"short"`
	Name     string  `json:"name"`
	Kind     string  `json:"kind"`
	Currency string  `json:"currency"`
	Point    float64 `json:"point"`
	Qty      string  `json:"qty"`
	Average  float64 `json:"average"` // in its currency, fees included
	Cost     float64 `json:"cost"`    // of what is held
	OwnCost  float64 `json:"ownCost"` // in its currency

	Price   *float64 `json:"price"` // in its currency; null for none
	PriceOn string   `json:"priceOn"`
	Traded  bool     `json:"traded"` // no close but what was paid for it
	Rate    *float64 `json:"rate"`
	Value   *float64 `json:"value"`

	Realised    float64 `json:"realised"`
	OwnRealised float64 `json:"ownRealised"`
	Income      float64 `json:"income"`
	Fees        float64 `json:"fees"`
	In          float64 `json:"in"` // all that was ever put in
	Out         float64 `json:"out"`
	Before      float64 `json:"before"`
	DayIn       float64 `json:"dayIn"`
	DayOut      float64 `json:"dayOut"`
	First       string  `json:"first"`
	Last        string  `json:"last"`
	// Yearly is the money-weighted return a year, null before there is a year
	// from the first transaction to the last day it was held.
	Yearly *float64 `json:"yearly"`
}

// Benchmark is what the portfolio is compared with. Converted says that it is
// in the portfolio's currency, Total that its dividends are in it.
type Benchmark struct {
	Symbol    string `json:"symbol"`
	Name      string `json:"name"`
	Currency  string `json:"currency"`
	Converted bool   `json:"converted"`
	Total     bool   `json:"total"`
	Known     bool   `json:"known"`
}

// Series has a value for each day. Growth begins at 1 before the first day.
type Series struct {
	Dates     []string   `json:"t"`
	Value     []float64  `json:"value"`
	Invested  []float64  `json:"invested"`
	Growth    []*float64 `json:"growth"`
	Benchmark []*float64 `json:"benchmark"`
}

// Span is a stretch of time that ends on the last day.
type Span struct {
	ID        string   `json:"id"` // 1M, 3M, 6M, YTD, 1Y, 3Y, 5Y, All
	From      string   `json:"from"`
	Days      int      `json:"days"`
	Return    *float64 `json:"return"` // time-weighted
	Yearly    *float64 `json:"yearly"`
	Money     *float64 `json:"money"` // money-weighted, for the span
	MoneyYear *float64 `json:"moneyYear"`
	Gain      float64  `json:"gain"`
	Benchmark *float64 `json:"benchmark"`
	Deviation *float64 `json:"deviation"` // of a year
	Sharpe    *float64 `json:"sharpe"`
	Sortino   *float64 `json:"sortino"`
	Beta      *float64 `json:"beta"`    // against the benchmark, from one of its closes to the next
	PerYear   int      `json:"perYear"` // days with returns in a year
	Fall      *Fall    `json:"fall"`
}

// Fall is the deepest one, with the days of its peak, its bottom and of the
// recovery, "" for none yet.
type Fall struct {
	Depth  float64 `json:"depth"`
	Peak   string  `json:"peak"`
	Bottom string  `json:"bottom"`
	End    string  `json:"end"`
}

// Income is a year of dividends less their tax, in the portfolio's currency.
type Income struct {
	Year   int         `json:"year"`
	Months [12]float64 `json:"months"`
	Total  float64     `json:"total"`
}

// Year is a row of returns: twelve months, null where there was nothing.
type Year struct {
	Year      int          `json:"year"`
	Months    [12]*float64 `json:"months"`
	Total     *float64     `json:"total"`
	Benchmark *float64     `json:"benchmark"`
}

// Rate is how a currency was converted on the last day.
type Rate struct {
	Currency string   `json:"currency"`
	Pairs    []string `json:"pairs"` // none: by the rate that was entered
	Rate     float64  `json:"rate"`
	On       string   `json:"on"`
	// Older is the first day of the pairs, when days before it were converted
	// with the reference rates of the European Central Bank.
	Older string `json:"older,omitempty"`
}

func real(f float64) *float64 {
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return nil
	}
	return &f
}

func short(f float64) string { return strconv.FormatFloat(f, 'g', 6, 64) }

func fine(f float64) float64 { return math.Round(f*1e6) / 1e6 }

func (h *run) report(benchmark *Closes, about *Benchmark) *Report {
	r := &Report{
		Currency: h.doc.Currency, Cash: h.doc.Cash, Benchmark: about,
		Holdings: []Holding{}, Spans: []Span{}, Years: []Year{}, Income: []Income{}, Rates: []Rate{}, Offers: []Offer{},
		Problems: []Problem{}, Gaps: append([]*Gap{}, h.gaps...), MoreGaps: h.moreGaps,
		Pending: []string{}, Failed: []string{}, Unsplit: []string{}, Lowered: []string{}, Sources: []string{},
		Series: Series{Dates: []string{}, Value: []float64{}, Invested: []float64{}, Growth: []*float64{}, Benchmark: []*float64{}},
	}
	wrong := h.doc.problems
	wrong.list = slices.Clone(wrong.list)
	for _, p := range h.problems.list {
		wrong.add(p)
	}
	r.Problems, r.MoreProblems = append(r.Problems, wrong.list...), wrong.more+h.problems.more
	n := len(h.days)
	if n == 0 {
		return r
	}
	last := h.days[n-1]
	r.From, r.To = dateText(h.days[0]), dateText(last)
	r.Value, r.Free, r.DayIn, r.DayOut = h.value[n-1], h.cash[n-1], h.in[n-1], h.out[n-1]
	if n > 1 {
		r.Before = h.value[n-2]
	}
	for _, t := range h.doc.txs {
		if t.Type == Fee && t.Symbol == "" {
			if rate, ok := h.book.rateOf(&t); ok {
				r.Fees += t.amount.Mul(rate).Float()
			}
		}
	}
	for _, k := range h.book.order {
		r.Holdings = append(r.Holdings, h.holding(h.book.sides[k], last))
	}
	h.rates(r, last)
	r.Income = h.book.incomes()

	var levels []float64
	if about != nil && benchmark != nil && len(benchmark.Days) > 0 {
		cur := moneyOf(about.Currency)
		if _, ok := h.known.rate(cur, last); ok && cur != "" && cur != h.doc.Currency {
			about.Converted = true
		}
		levels = h.levels(benchmark, cur, about.Converted)
		about.Known = true
	}
	invested, growth := 0.0, 1.0
	for i, d := range h.days {
		invested += h.in[i] - h.out[i]
		growth *= h.factors[i]
		if r.Broken == "" && math.IsNaN(growth) {
			r.Broken = dateText(d)
		}
		r.Series.Dates = append(r.Series.Dates, dateText(d))
		r.Series.Value = append(r.Series.Value, fine(h.value[i]))
		r.Series.Invested = append(r.Series.Invested, fine(invested))
		r.Series.Growth = append(r.Series.Growth, real(fine(growth)))
		if levels != nil {
			r.Series.Benchmark = append(r.Series.Benchmark, real(fine(levels[i+1]/levels[0])))
		}
	}
	r.Invested = invested
	r.Spans, r.Years = h.spans(benchmark, levels), h.years(levels)
	return r
}

func (h *run) holding(s *side, last int) Holding {
	f := h.known.facts[s.symbol]
	out := Holding{
		Symbol: s.symbol, Short: s.short, Name: f.Name, Kind: f.Kind, Currency: h.known.currency(s.symbol), Point: h.known.point(s.symbol).Float(),
		Qty: s.qty.String(), Cost: s.costBase.Float(), OwnCost: s.cost.Float(),
		Realised: s.realisedBase.Float(), OwnRealised: s.realised.Float(), Income: s.incomeBase.Float(), Fees: s.feesBase.Float(),
		In: s.inBase.Float(), Out: s.outBase.Float(), Before: h.before[s.key], DayIn: s.dayIn.Float(), DayOut: s.dayOut.Float(),
		First: dateText(s.first), Last: dateText(s.last),
	}
	if out.Currency == "" {
		out.Currency = h.doc.Currency
		for i := range h.doc.txs {
			if t := &h.doc.txs[i]; t.Symbol == s.symbol {
				out.Currency = h.book.currencyOf(t)
				break
			}
		}
	}
	if rate, ok := h.known.rate(out.Currency, last); ok {
		out.Rate = real(rate.Float())
	}
	if s.qty.Sign() == 0 {
		out.Yearly = s.yearly(s.last, 0)
		return out
	}
	out.Average = s.cost.Div(s.qty.Mul(h.known.point(s.symbol))).Float()
	price, _ := h.price(s.symbol, last)
	out.Price, out.PriceOn = real(price), dateText(last)
	if c := h.known.closes[s.symbol]; c != nil && c.upTo(last) >= 0 {
		out.PriceOn = dateText(c.Days[c.upTo(last)])
	}
	if g := h.inGap[s.symbol]; g != nil {
		out.PriceOn, out.Traded = g.Of, g.Used == "trade"
	}
	if v, ok := h.last[s.key]; ok && !s.noRate {
		out.Value = real(v)
		out.Yearly = s.yearly(last, v)
	}
	return out
}

func (s *side) yearly(until int, value float64) *float64 {
	if s.noRate || until-s.first < daysOfYear {
		return nil
	}
	y, ok := moneyWeighted(append(slices.Clone(s.flows), flow{until, value}))
	if !ok {
		return nil
	}
	return real(y)
}

// rates names the pair behind every currency that was converted.
func (h *run) rates(r *Report, last int) {
	seen := map[string]bool{h.doc.Currency: true}
	for i := range h.doc.txs {
		c := h.book.currencyOf(&h.doc.txs[i])
		if seen[c] {
			continue
		}
		seen[c] = true
		rate, ok := h.known.rate(c, last)
		if !ok {
			continue
		}
		x := Rate{Currency: c, Rate: rate.Float(), Pairs: []string{}}
		for _, one := range []string{c, h.doc.Currency} {
			if p := h.known.closes[pairOf(one)]; p != nil && p.upTo(last) >= 0 && h.known.usd(c, last) > 0 && h.known.usd(h.doc.Currency, last) > 0 {
				x.Pairs, x.On = append(x.Pairs, pairOf(one)), dateText(p.Days[p.upTo(last)])
				if from := p.Days[0]; from > h.days[0] && len(h.known.older[one].Days) > 0 {
					x.Older = max(x.Older, dateText(from))
				}
			}
		}
		r.Rates = append(r.Rates, x)
	}
}

// spans begin at the close of the last day up to theirs; "All" before the
// first transaction.
func (h *run) spans(benchmark *Closes, levels []float64) []Span {
	n := len(h.days)
	last := h.days[n-1]
	end := time.Unix(int64(last)*secondsOfDay, 0).UTC()
	back := func(months int) int {
		first := time.Date(end.Year(), end.Month()-time.Month(months), 1, 0, 0, 0, 0, time.UTC)
		return int(first.AddDate(0, 0, min(end.Day(), first.AddDate(0, 1, -1).Day())-1).Unix() / secondsOfDay)
	}
	out := []Span{}
	add := func(id string, from int) {
		if i, found := slices.BinarySearch(h.days, from); found {
			out = append(out, h.span(id, i, benchmark, levels))
		} else if i > 0 {
			out = append(out, h.span(id, i-1, benchmark, levels))
		}
	}
	add("1M", back(1))
	add("3M", back(3))
	add("6M", back(6))
	add("YTD", int(time.Date(end.Year()-1, 12, 31, 0, 0, 0, 0, time.UTC).Unix()/secondsOfDay))
	add("1Y", back(12))
	add("3Y", back(36))
	add("5Y", back(60))
	return append(out, h.span("All", -1, benchmark, levels))
}

// beside are the returns after place a from one close of the benchmark to the
// next, its own beside them. What a coin does at a weekend counts to Monday;
// days on which nothing was held are left out.
func (h *run) beside(a int, benchmark *Closes, levels []float64) (own, other []float64) {
	growth, was, active := 1.0, levels[a+1], false
	for i := a + 1; i < len(h.days); i++ {
		growth *= h.factors[i]
		active = active || h.active[i]
		if _, traded := slices.BinarySearch(benchmark.Days, h.days[i]); !traded {
			continue
		}
		if x := levels[i+1]/was - 1; active && !math.IsNaN(x) {
			own, other = append(own, growth-1), append(other, x)
		}
		growth, was, active = 1, levels[i+1], false
	}
	return own, other
}

// span measures from the end of the day at place a, -1 for the beginning.
func (h *run) span(id string, a int, benchmark *Closes, levels []float64) Span {
	n := len(h.days)
	start, value := h.days[0], 0.0
	if a >= 0 {
		start, value = h.days[a], h.value[a]
	}
	days := h.days[n-1] - start
	s := Span{ID: id, From: dateText(start), Days: days}
	factors := h.factors[a+1:]
	growth := product(factors)
	if s.Return = real(growth - 1); s.Return != nil {
		if y, ok := yearly(growth, days); ok {
			s.Yearly = &y
		}
	}
	if levels != nil {
		s.Benchmark = real(levels[n]/levels[a+1] - 1)
	}
	flows := []flow{}
	if value != 0 {
		flows = append(flows, flow{start, -value})
	}
	s.Gain = h.value[n-1] - value
	returns, weekend := []float64{}, false
	for i := a + 1; i < n; i++ {
		s.Gain += h.out[i] - h.in[i]
		if x := h.out[i] - h.in[i]; x != 0 {
			flows = append(flows, flow{h.days[i], x})
		}
		if h.active[i] && !math.IsNaN(h.factors[i]) {
			returns = append(returns, h.factors[i]-1)
			w := (h.days[i] + 4) % 7 // 1 January 1970 was a Thursday
			weekend = weekend || w == 0 || w == 6
		}
	}
	if v := h.value[n-1]; v != 0 {
		flows = append(flows, flow{h.days[n-1], v})
	}
	if y, ok := moneyWeighted(flows); ok && days > 0 {
		s.Money = real(math.Pow(1+y, float64(days)/daysOfYear) - 1)
		if days >= 365 {
			s.MoneyYear = real(y)
		}
	}
	s.PerYear = 252
	if weekend {
		s.PerYear = 365
	}
	if s.Return == nil {
		return s
	}
	if d, q, ok := swings(returns, float64(s.PerYear), h.doc.RiskFree); ok {
		s.Deviation = real(d)
		if d > 1e-12 {
			s.Sharpe = real(q)
		}
	}
	if q, ok := sortino(returns, float64(s.PerYear), h.doc.RiskFree); ok {
		s.Sortino = real(q)
	}
	if levels != nil {
		if b, ok := beta(h.beside(a, benchmark, levels)); ok {
			s.Beta = real(b)
		}
	}
	if f := deepest(factors); f.Depth < 0 {
		date := func(i int) string {
			if a+1+i < 0 {
				return dateText(start)
			}
			return dateText(h.days[a+1+i])
		}
		s.Fall = &Fall{Depth: f.Depth, Peak: date(f.Peak), Bottom: date(f.Bottom)}
		if f.End >= 0 {
			s.Fall.End = date(f.End)
		}
	}
	return s
}

// incomes are the years with dividends, the newest first.
func (b *book) incomes() []Income {
	out := []Income{}
	total := Dec{}
	for _, m := range slices.Backward(slices.Sorted(maps.Keys(b.income))) {
		if n := len(out); n == 0 || out[n-1].Year != m/12 {
			out, total = append(out, Income{Year: m / 12}), Dec{}
		}
		y := &out[len(out)-1]
		total = total.Add(b.income[m])
		y.Months[m%12], y.Total = b.income[m].Float(), total.Float()
	}
	return out
}

func (h *run) years(levels []float64) []Year {
	out := []Year{}
	date := func(i int) time.Time { return time.Unix(int64(h.days[i])*secondsOfDay, 0).UTC() }
	for i := 0; i < len(h.days); {
		y, from, total := Year{Year: date(i).Year()}, i, 1.0
		for i < len(h.days) && date(i).Year() == y.Year {
			month, growth := date(i).Month(), 1.0
			for ; i < len(h.days) && date(i).Year() == y.Year && date(i).Month() == month; i++ {
				growth *= h.factors[i]
			}
			y.Months[month-1] = real(growth - 1)
			total *= growth
		}
		y.Total = real(total - 1)
		if levels != nil {
			y.Benchmark = real(levels[i]/levels[from] - 1)
		}
		out = append(out, y)
	}
	slices.Reverse(out)
	return out
}
