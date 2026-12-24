package markets

import (
	"cmp"
	"math"
	"slices"
	"strings"
	"time"

	"chartwick/internal/company"
	"chartwick/internal/events"
)

// family is a figure of the companies' statements with its id in the package
// company and the periods it is a column of: q the last quarter, y the last
// year, t the last twelve months. Its columns are "roe.y" and "roe.t".
type family struct {
	id, figure, periods string
	dollars             bool // only of reports in dollars
}

var families = []family{
	{"grossM", "GROSS_MARGIN", "qyt", false}, {"operM", "OPERATING_MARGIN", "qyt", false}, {"ebitdaM", "EBITDA_MARGIN", "qyt", false},
	{"netM", "NET_MARGIN", "qyt", false}, {"fcfM", "FREE_CASH_FLOW_MARGIN", "qyt", false},
	{"roe", "RETURN_ON_EQUITY", "yt", false}, {"roa", "RETURN_ON_ASSETS", "yt", false}, {"roic", "RETURN_ON_INVESTED_CAPITAL", "yt", false},

	{"revenueG", "REVENUE_ONE_YEAR_GROWTH", "qyt", false}, {"incomeG", "NET_INCOME_ONE_YEAR_GROWTH", "qyt", false},
	{"epsG", "EARNINGS_PER_SHARE_DILUTED_ONE_YEAR_GROWTH", "qyt", false}, {"ebitdaG", "EBITDA_ONE_YEAR_GROWTH", "qyt", false},
	{"fcfG", "FREE_CASH_FLOW_ONE_YEAR_GROWTH", "qyt", false},

	{"revenue", "TOTAL_REVENUE", "qyt", true}, {"gross", "GROSS_PROFIT", "qyt", true}, {"oper", "OPER_INCOME", "qyt", true},
	{"ebitda", "EBITDA", "qyt", true}, {"income", "NET_INCOME", "qyt", true}, {"research", "RESEARCH_AND_DEV", "qyt", true},
	{"epsD", "EARNINGS_PER_SHARE_DILUTED", "qyt", true},

	{"cash", "CASH_N_SHORT_TERM_INVEST", "qy", true}, {"assets", "TOTAL_ASSETS", "qy", true}, {"owed", "TOTAL_LIABILITIES", "qy", true},
	{"debt", "TOTAL_DEBT", "qy", true}, {"netDebt", "NET_DEBT", "qy", true}, {"equity", "TOTAL_EQUITY", "qy", true},
	{"book", "BOOK_VALUE_PER_SHARE", "qy", true}, {"current", "CURRENT_RATIO", "qy", false}, {"quick", "QUICK_RATIO", "qy", false},
	{"debtEquity", "DEBT_TO_EQUITY", "qy", false}, {"debtEbitda", "DEBT_TO_EBITDA", "yt", false}, {"cover", "INTERST_COVER", "yt", false},

	{"cashOper", "CASH_F_OPERATING_ACTIVITIES", "qyt", true}, {"capex", "CAPITAL_EXPENDITURES", "qyt", true}, {"fcf", "FREE_CASH_FLOW", "qyt", true},
	{"paidOut", "TOTAL_CASH_DIVIDENDS_PAID", "qyt", true}, {"buyback", "PURCHASE_OF_STOCK", "qyt", true},
	{"payout", "DIVIDEND_PAYOUT_RATIO", "yt", false},
}

var periodOf = map[string]string{"q": "FQ", "y": "FY", "t": "TTM"}

// valued are the columns that the price of now has a part in, or the calendar.
var valued = map[string]func(r *Row, x *sheet) (float64, bool){
	"ps":   func(r *Row, x *sheet) (float64, bool) { return x.priced(r, "TOTAL_REVENUE") },
	"pb":   func(r *Row, x *sheet) (float64, bool) { return x.priced(r, "TOTAL_EQUITY") },
	"ptb":  func(r *Row, x *sheet) (float64, bool) { return x.priced(r, "TANGIBLE_EQUITY") },
	"pfcf": func(r *Row, x *sheet) (float64, bool) { return x.priced(r, "FREE_CASH_FLOW") },
	// The P/E the other way round, and below zero with a loss.
	"earnYield": func(r *Row, x *sheet) (float64, bool) {
		pe, eps, price := of(r.PE), of(r.EPS), of(r.Price)
		switch {
		case price > 0 && (pe > 0 && r.PEFrom == "" && eps > 0 || r.PEWhy == whyLoss && eps < 0):
			return 100 * eps / price, true
		case pe > 0:
			return 100 / pe, true
		}
		return 0, false
	},
	// What was paid for shares, without what came in for new ones.
	"buyYield": func(r *Row, x *sheet) (float64, bool) {
		paid, ok := x.value("TTM", "PURCHASE_OF_STOCK")
		return 0 - 100*paid/of(r.Cap), ok && paid <= 0 && x.Currency == "USD" && of(r.Cap) > 0
	},
	"ev": func(r *Row, x *sheet) (float64, bool) { return x.enterprise(r) },
	"evEbitda": func(r *Row, x *sheet) (float64, bool) {
		ev, ok := x.enterprise(r)
		earned, ok2 := x.value("TTM", "EBITDA")
		return ev / earned, ok && ok2 && ev > 0 && earned > 0
	},
	// The growth is that of the last year: nobody publishes forecasts for all.
	"peg": func(r *Row, x *sheet) (float64, bool) {
		grew, ok := x.value("TTM", "EARNINGS_PER_SHARE_DILUTED_ONE_YEAR_GROWTH")
		if !ok || grew <= 0 || r.PE == nil || r.PEFrom != "" {
			return 0, false
		}
		return *r.PE / grew, true
	},
	"divShare": func(r *Row, x *sheet) (float64, bool) { return r.dividends() },
	"divYield": func(r *Row, x *sheet) (float64, bool) {
		sum, ok := r.dividends()
		return 100 * sum / of(r.Price), ok && of(r.Price) > 0
	},
	"divYears": func(r *Row, x *sheet) (float64, bool) {
		return float64(x.Raised), x.Dividends && len(x.Payments) > 0
	},
	"exDays": func(r *Row, x *sheet) (float64, bool) {
		if r.Ex == "" {
			return 0, false
		}
		return float64(dayOfText(r.Ex) - r.today), true
	},
}

func of(v *float64) float64 {
	if v == nil {
		return 0
	}
	return *v
}

// slots are the places of the columns of statements in a sheet's values.
var slots = func() map[string]int {
	out := map[string]int{}
	for _, f := range families {
		for _, p := range f.periods {
			out[f.id+"."+string(p)] = len(out)
		}
	}
	return out
}()

func init() {
	for id, i := range slots {
		numbers[id] = func(r *Row) *float64 {
			if r.sheet == nil || r.sheet.vals == nil {
				return nil
			}
			return known(r.sheet.vals[i])
		}
	}
	for id, f := range valued {
		numbers[id] = func(r *Row) *float64 {
			if r.sheet == nil {
				return nil
			}
			if v, ok := f(r, r.sheet); ok {
				return known(math.Round(v*1e4) / 1e4)
			}
			return nil
		}
	}
}

// IsFundamental is whether a column is of what the companies report or pay.
func IsFundamental(id string) bool {
	_, ok := slots[id]
	return ok || valued[id] != nil
}

// sheet is what is kept of a stock's company: a file on the disk, and in
// memory the values of the columns at their places.
type sheet struct {
	Read      int64            `json:"read"` // Unix ms
	Currency  string           `json:"currency,omitempty"`
	Quarterly bool             `json:"quarterly,omitempty"`
	None      bool             `json:"none,omitempty"` // it has filed nothing that can be read
	Periods   map[string]spell `json:"periods,omitempty"`
	// Shares is the quote's number of them when this was read: another one is a
	// split, and figures a share are of before it.
	Shares float64 `json:"shares,omitempty"`
	// Has is which figures it was made with: sheetHas, or less for one of an older version.
	Has        int              `json:"has,omitempty"`
	SplitsOpen bool             `json:"splitsOpen,omitempty"` // no source told of any
	Dividends  bool             `json:"dividends,omitempty"`  // they are known, be it that there are none
	Payments   []events.Payment `json:"payments,omitempty"`   // of the last year
	Raised     int              `json:"raised,omitempty"`

	vals []float64 // NaN for what is not known
}

// spell is a period by its end, with the figures in use.
type spell struct {
	End    string             `json:"end"`
	Filed  string             `json:"filed"`
	Values map[string]float64 `json:"values,omitempty"` // by the figures' ids; dropped in memory but for a few
}

// sheetHas counts up when sheets are to have figures that those on the disk lack.
const sheetHas = 1

// inUse are the figures that valued columns are made of.
var inUse = map[string]bool{
	"TOTAL_REVENUE": true, "TOTAL_EQUITY": true, "FREE_CASH_FLOW": true, "EBITDA": true, "NET_DEBT": true, "NET_INCOME": true,
	"EARNINGS_PER_SHARE_DILUTED": true, "EARNINGS_PER_SHARE_DILUTED_ONE_YEAR_GROWTH": true, "TANGIBLE_EQUITY": true, "PURCHASE_OF_STOCK": true,
}

// taken are the figures of the package company that are columns.
var taken = func() map[string]bool {
	out := map[string]bool{}
	for _, f := range families {
		out[f.figure] = true
	}
	return out
}()

func sheetOf(x company.Latest) *sheet {
	s := &sheet{Has: sheetHas, Currency: x.Currency, Quarterly: x.Quarterly, SplitsOpen: x.SplitsUnknown, Periods: map[string]spell{}}
	for period, c := range x.Periods {
		values := map[string]float64{}
		for id, v := range c.Values {
			if taken[id] || inUse[id] {
				values[id] = v
			}
		}
		s.Periods[period] = spell{c.End, c.Filed, values}
	}
	return s
}

// oldAfter is when figures no longer tell of the company that is traded, as on
// the pages of the statements.
const oldAfter = 15 // months

// settle puts the values at their places and lets go of the rest.
func (s *sheet) settle(now time.Time) {
	s.vals = make([]float64, len(slots))
	for i := range s.vals {
		s.vals[i] = math.NaN()
	}
	late := now.UTC().AddDate(0, -oldAfter, 0).Format(time.DateOnly)
	for _, f := range families {
		for _, p := range f.periods {
			c := s.Periods[periodOf[string(p)]]
			v, ok := c.Values[f.figure]
			if !ok || c.End < late || f.dollars && s.Currency != "USD" || s.SplitsOpen && company.AShare(f.figure) {
				continue
			}
			s.vals[slots[f.id+"."+string(p)]] = v
		}
	}
	for period, c := range s.Periods {
		few := map[string]float64{}
		for id, v := range c.Values {
			if inUse[id] && period == "TTM" && c.End >= late {
				few[id] = v
			}
		}
		c.Values = few
		s.Periods[period] = c
	}
}

func (s *sheet) value(period, id string) (float64, bool) {
	v, ok := s.Periods[period].Values[id]
	return v, ok
}

// priced is the market value to a figure of the last twelve months, or of
// their last day.
func (s *sheet) priced(r *Row, id string) (float64, bool) {
	v, ok := s.value("TTM", id)
	return of(r.Cap) / v, ok && v > 0 && s.Currency == "USD" && of(r.Cap) > 0
}

// enterprise is the market value with what is owed and without the cash.
func (s *sheet) enterprise(r *Row) (float64, bool) {
	v, ok := s.value("TTM", "NET_DEBT")
	return of(r.Cap) + v, ok && s.Currency == "USD" && of(r.Cap) > 0
}

// perShare is what the company earned a share by its statements.
func (s *sheet) perShare() PerShare {
	if s == nil || s.Currency != "USD" || s.SplitsOpen {
		return PerShare{}
	}
	eps, _ := s.value("TTM", "EARNINGS_PER_SHARE_DILUTED")
	income, _ := s.value("TTM", "NET_INCOME")
	return PerShare{EPS: eps, End: s.Periods["TTM"].End, Income: income}
}

// yearly is the sum of the dividends of the 350 days up to the last one, as
// the details of a symbol have it: the same quarter's may come some days
// earlier than a year ago. It is false when the amount of one is not known.
func yearly(list []events.Payment, today string) (float64, bool) {
	back := func(day string, days int) string {
		t, _ := time.Parse(time.DateOnly, day)
		return t.AddDate(0, 0, -days).Format(time.DateOnly)
	}
	list = slices.DeleteFunc(slices.Clone(list), func(p events.Payment) bool { return p.Date > today || p.Date <= back(today, 380) })
	if len(list) == 0 {
		return 0, true
	}
	last := slices.MaxFunc(list, func(a, b events.Payment) int { return cmp.Compare(a.Date, b.Date) }).Date
	sum, from := 0.0, back(last, 350)
	for _, p := range list {
		if p.Date > from {
			if !(p.Amount > 0) {
				return 0, false
			}
			sum += p.Amount
		}
	}
	return sum, true
}

// dividends are those of a year, with one that the calendar has and the
// company's own list does not have yet.
func (r *Row) dividends() (float64, bool) {
	if !r.sheet.Dividends {
		return 0, false
	}
	return r.paid, r.pays
}

func dayOfText(day string) int32 {
	t, _ := time.Parse(time.DateOnly, day)
	return int32(t.Unix() / 86_400)
}

// Fundamentals is what a reply says of the columns of statements.
type Fundamentals struct {
	Stocks int   `json:"stocks"`         // whose company's reports are read
	Left   int   `json:"left,omitempty"` // still to be read
	Until  int64 `json:"until,omitempty"`
	Next   int64 `json:"next,omitempty"` // when a source that refused is asked again
}

// fundamental is whether q asks for a column of statements, judgesBy whether
// it needs one of all stocks.
func (q Query) fundamental() bool { return slices.ContainsFunc(q.Cols, IsFundamental) || q.judgesBy() }
func (q Query) judgesBy() bool    { return slices.ContainsFunc(q.asks(), IsFundamental) }

// Reported is whether q names a column of what companies report.
func (q Query) Reported() bool { return q.fundamental() }

// addSheets gives the rows what their companies reported and pay.
func (s *Store) addSheets(rows []Row) {
	p := s.papers
	if p == nil {
		return
	}
	now := s.now()
	day := newYorkDay(now.UnixMilli())
	today := dateText(day)
	p.mu.Lock()
	defer p.mu.Unlock()
	for i := range rows {
		r := &rows[i]
		r.sheet, r.today = p.sheets[r.Symbol], day
		soon := p.soon[r.Symbol]
		r.Ex = soon.next
		if r.sheet != nil {
			list := r.sheet.Payments
			if len(soon.paid) > 0 {
				list = with(list, soon.paid)
			}
			r.paid, r.pays = yearly(list, today)
		} else if soon.next != "" {
			r.sheet = &sheet{}
		}
	}
}

// with is list with those of more that it does not have yet.
func with(list, more []events.Payment) []events.Payment {
	last := ""
	if len(list) > 0 {
		last = list[len(list)-1].Date
	}
	out := slices.Clone(list)
	for _, p := range more {
		if last == "" || dayOfText(p.Date)-dayOfText(last) > 4 {
			out = append(out, p)
		}
	}
	return out
}

// Why a row has no figures of its company's reports, or not all.
const (
	whyNone     = "none"     // it files nothing with the SEC that can be read
	whyCurrency = "currency" // amounts are not in dollars
	whyOld      = "old"
)

func (r *Row) doubt(now time.Time) string {
	x := r.sheet
	switch {
	case x == nil || x.Read == 0:
		return whyReading
	case x.None:
		return whyNone
	case x.Periods["FY"].End < now.UTC().AddDate(0, -oldAfter, 0).Format(time.DateOnly) && x.Periods["FQ"].End < now.UTC().AddDate(0, -oldAfter, 0).Format(time.DateOnly):
		return whyOld
	case x.Currency != "USD":
		return whyCurrency
	}
	return ""
}

// fundamentals puts the columns of statements that are asked for into the rows
// of a page.
func (q Query) fundamentals(rows []Row, now time.Time) {
	periods := ""
	for _, id := range q.Cols {
		if _, p, ok := strings.Cut(id, "."); ok && slots[id] >= 0 && !strings.Contains(periods, p) {
			periods += p
		} else if valued[id] != nil && !strings.Contains(periods, "t") {
			periods += "t"
		}
	}
	for i := range rows {
		r := &rows[i]
		r.FundWhy = r.doubt(now)
		if r.sheet == nil {
			continue
		}
		r.Fund = map[string]float64{}
		for _, id := range q.Cols {
			if IsFundamental(id) {
				if v := numbers[id](r); v != nil {
					r.Fund[id] = *v
				}
			}
		}
		for _, p := range periods {
			if end := r.sheet.Periods[periodOf[string(p)]].End; end != "" {
				if r.Ends == nil {
					r.Ends = map[string]string{}
				}
				r.Ends[string(p)] = end
			}
		}
	}
}

// Figure is what a column of statements is made of: a figure of the package
// company of a period, or "" where the price has a part in it.
type Figure struct {
	Figure, Period string
	Dollars        bool // only of reports in dollars
}

// Fundamental are the columns of what companies report and pay.
func Fundamental() map[string]Figure {
	out := map[string]Figure{}
	for _, f := range families {
		for _, p := range f.periods {
			out[f.id+"."+string(p)] = Figure{f.figure, periodOf[string(p)], f.dollars}
		}
	}
	for id := range valued {
		out[id] = Figure{}
	}
	return out
}
