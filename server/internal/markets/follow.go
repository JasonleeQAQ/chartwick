package markets

import (
	"cmp"
	"maps"
	"math"
	"slices"
	"time"

	"candle/market"
)

// Alerts on what a company is worth need its figures while nobody looks at
// the table. They follow a few stocks: these are read first, and go on being
// read. What they cost is a quote a day for the number of shares, many stocks
// in one request, and the company's figures as for any stock of the table, a
// day after each report too until they have it.

const (
	followAgain  = time.Hour       // between two tries to read a quote
	followSettle = 2 * time.Minute // after the open, until quotes are of the day
	// followOff is how far a price may be from the last quote read. Beyond, the
	// shares may have been split, and the quote is read anew first.
	followOff = 1.2
	// filingLate is how long after a report its filing is looked for.
	filingLate = 60 // days
	followMost = 1000
)

// trail is a stock that is followed.
type trail struct {
	reported string // the day of its last report, as far as the calendar knows
	quote    Quote
	tried    time.Time
	far      bool // the price is far from it: read it again
}

// IsValuation is whether a column says what a company is worth or reports: it
// can be followed.
func IsValuation(id string) bool {
	switch id {
	case "pe", "cap", "fromHigh", "fromLow":
		return true
	}
	return IsFundamental(id)
}

// Follow names the stocks to be followed, each with the day of its last
// report or "". Those that were and are not among them are let go.
func (s *Store) Follow(stocks map[string]string) {
	if s.twin != nil {
		return
	}
	now, news := s.now(), false
	s.mu.Lock()
	if s.trails == nil {
		s.trails = map[string]*trail{}
	}
	maps.DeleteFunc(s.trails, func(symbol string, _ *trail) bool { _, ok := stocks[symbol]; return !ok })
	for symbol, day := range stocks {
		t := s.trails[symbol]
		if t == nil {
			if len(s.trails) >= followMost || !market.IsUSStock(symbol) {
				continue
			}
			t = &trail{}
			s.trails[symbol], news = t, true
		}
		if t.reported != day {
			t.reported, news = day, true
		}
	}
	any := len(s.trails) > 0
	if any {
		s.file(now)
		s.askTrails(now)
	}
	s.mu.Unlock()
	if p := s.papers; p != nil && any {
		s.keepSheets()
		if news {
			select {
			case p.wake <- struct{}{}:
			default:
			}
		}
	}
}

// lately is the newest quote of a stock from any reading. The caller holds s.mu.
func (s *Store) lately(symbol string) (Quote, bool) {
	q := s.kept.Quotes[symbol]
	if x := s.extra[symbol]; x.Got > q.Got && x.Price > 0 {
		q = x
	}
	if t := s.trails[symbol]; t != nil && t.quote.Got > q.Got && t.quote.Price > 0 {
		q = t.quote
	}
	return q, q.Price > 0
}

// dayBegan is when the newest session had quotes of its own, Unix ms.
func dayBegan(now time.Time) int64 {
	t := now.UnixMilli()
	if open, _, ok := market.USSessionOf(t); ok && t >= open+followSettle.Milliseconds() {
		return open + followSettle.Milliseconds()
	}
	open, _, _ := market.USSessionOf(market.LastUSClose(t) - 1)
	return open + followSettle.Milliseconds()
}

// askTrails reads the quotes of the stocks followed whose newest is not of the
// last session. The caller holds s.mu.
func (s *Store) askTrails(now time.Time) {
	if s.trailing || s.busy || s.down(quotesDown, now) || s.ctx.Err() != nil {
		return
	}
	began := dayBegan(now)
	var due []string
	for symbol, t := range s.trails {
		if q, _ := s.lately(symbol); (q.Got < began || t.far) && now.Sub(t.tried) >= followAgain {
			t.tried, t.far = now, false
			due = append(due, symbol)
		}
	}
	if len(due) == 0 {
		return
	}
	slices.Sort(due)
	s.trailing = true
	s.wg.Go(func() {
		for list := range slices.Chunk(due, market.StockBatch) {
			got, err := s.batch(list, list[0] != due[0])
			if err != nil {
				if err != errResting {
					s.failed(quotesDown, err)
				}
				break
			}
			at := s.now().UnixMilli()
			s.mu.Lock()
			for _, q := range got {
				if t := s.trails[q.Symbol]; t != nil {
					t.quote = Quote{StockQuote: q, Got: at, ExtBase: q.Price}
				}
			}
			s.mu.Unlock()
		}
		s.mu.Lock()
		s.trailing = false
		s.told()
		s.mu.Unlock()
	})
}

// followed are the stocks followed, for the reading of their companies.
func (s *Store) followed() (list []Listed, reported map[string]string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	reported = make(map[string]string, len(s.trails))
	for symbol, t := range s.trails {
		reported[symbol] = t.reported
		list = append(list, cmp.Or(s.listed[symbol], Listed{Symbol: symbol}))
	}
	slices.SortFunc(list, func(a, b Listed) int { return cmp.Compare(a.Symbol, b.Symbol) })
	return list, reported
}

// firstOf puts the stocks followed before the others.
func firstOf(first, rest []Listed) []Listed {
	in := map[string]bool{}
	for _, l := range first {
		in[l.Symbol] = true
	}
	out := slices.Clone(first)
	for _, l := range rest {
		if !in[l.Symbol] {
			out = append(out, l)
		}
	}
	return out
}

// unfiled is whether a report is out that x does not have yet.
func (x *sheet) unfiled(reported string, now time.Time) bool {
	if reported == "" || x.None {
		return false
	}
	since := newYorkDay(now.UnixMilli()) - dayOfText(reported)
	return since >= 0 && since <= filingLate && x.Periods["FQ"].Filed < reported && x.Periods["FY"].Filed < reported
}

// Worth is what the table works out of a stock's price and what its company
// reports.
type Worth struct {
	Price float64
	row   Row
	doubt string // why figures of the reports are missing
	split bool   // the number of shares is not known for the price
}

// Worth is of the price that was heard then, or of the last quote read where
// that is newer or the price is 0. It asks for nothing: Follow does.
func (s *Store) Worth(symbol string, price float64, heard time.Time) Worth {
	now := s.now()
	s.mu.Lock()
	q, ok := s.lately(symbol)
	if !ok {
		s.mu.Unlock()
		return Worth{Price: price, row: s.papersOf(Row{Symbol: symbol}), split: true, doubt: whyReading}
	}
	split := false
	if price > 0 && heard.UnixMilli() >= q.Got {
		if split = off(price, q.Price) > followOff; split {
			if t := s.trails[symbol]; t != nil {
				t.far = true
			}
		}
		part := price / q.Price
		q.Cap, q.PE, q.Price = q.Cap*part, q.PE*part, price
		q.YearHigh, q.YearLow = max(q.YearHigh, price), min(cmp.Or(q.YearLow, price), price)
	}
	r := s.row(q)
	s.mu.Unlock()
	r = s.papersOf(r)
	return Worth{Price: q.Price, row: r, split: split, doubt: r.doubt(now)}
}

func (s *Store) papersOf(r Row) Row {
	rows := []Row{r}
	s.addSheets(rows)
	return rows[0]
}

// Valued is a figure, or why it is not known.
type Valued struct {
	Value *float64
	Why   string
	End   string // of its period
	From  string // as Facts.PEFrom and CapFrom
}

// WhyBlank is said of a figure the company does not report, or of a ratio to
// one that is not above zero.
const WhyBlank = "blank"

// Figure is the column id at that price.
func (w Worth) Figure(id string) Valued {
	if !IsValuation(id) {
		return Valued{Why: WhyBlank}
	}
	r := &w.row
	_, own := slots[id] // of the statements alone
	out := Valued{}
	switch {
	case own:
		out.End = r.endOf(id)
	case id == "earnYield":
		out.End, out.From = r.EPSEnd, r.PEFrom
	case valued[id] != nil:
		if id != "exDays" && id != "divYears" && id != "divShare" && id != "divYield" {
			out.End = r.endOf(id)
		}
	case id == "pe":
		out.End, out.From = r.EPSEnd, r.PEFrom
	case id == "cap":
		out.From = r.CapFrom
	}
	if w.split && !own { // a wrong number of shares would fire what is not so
		out.Why = whyReading
		return out
	}
	if v := numbers[id](r); v != nil && !math.IsNaN(*v) && !math.IsInf(*v, 0) {
		x := *v
		out.Value = &x
		return out
	}
	switch {
	case id == "pe":
		out.Why = cmp.Or(r.PEWhy, whyUnsure)
	case id == "earnYield":
		out.Why = cmp.Or(w.doubt, r.PEWhy, whyUnsure)
	case id == "ptb" && w.doubt == "" && r.sheet.Has < sheetHas:
		out.Why = whyReading // from before it had the parts
	case id == "cap" || id == "fromHigh" || id == "fromLow":
		out.Why = whyUnsure
	default:
		out.Why = cmp.Or(w.doubt, WhyBlank)
	}
	return out
}

func (r *Row) endOf(id string) string {
	if r.sheet == nil {
		return ""
	}
	period := "TTM"
	if n := len(id); n > 2 && id[n-2] == '.' {
		period = periodOf[id[n-1:]]
	}
	return r.sheet.Periods[period].End
}

// Newest is what the newest report that is filed says of a figure of the
// quarter, or of the year for a company that reports once in it.
type Newest struct {
	Known      bool // its reports have been read
	End, Filed string
	Value      *float64
}

// Newest is of a family of columns: "revenue".
func (s *Store) Newest(symbol, family string) Newest {
	p := s.papers
	if p == nil {
		return Newest{}
	}
	p.mu.Lock()
	x := p.sheets[symbol]
	p.mu.Unlock()
	if x == nil {
		return Newest{}
	}
	out := Newest{Known: true}
	period := "y"
	if x.Quarterly {
		period = "q"
	}
	c := x.Periods[periodOf[period]]
	if i, ok := slots[family+"."+period]; ok && len(x.vals) > i {
		out.End, out.Filed, out.Value = c.End, c.Filed, known(x.vals[i])
	}
	return out
}
