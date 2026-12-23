package markets

import (
	"context"
	"maps"
	"math"
	"time"

	"candle/market"
)

// Facts are what the table and the lists know of one US stock. A number that
// is not known is 0, a word "".
type Facts struct {
	Symbol   string  `json:"symbol"`
	Name     string  `json:"name,omitempty"`
	Sector   string  `json:"sector,omitempty"`   // an id: "tech"; its words are the front end's
	Industry string  `json:"industry,omitempty"` // in English
	Index    string  `json:"index,omitempty"`    // "500", "400" or "600" of the S&P indices
	NDX      bool    `json:"ndx,omitempty"`      // in the Nasdaq-100
	Country  string  `json:"country,omitempty"`  // of the headquarters, ISO 3166
	Cap      float64 `json:"cap,omitempty"`      // dollars
	CapFrom  string  `json:"capFrom,omitempty"`  // "" borne out, "quote", "filing" or, left out, "unsure"
	// PE is the price to EPS, the diluted earnings a share of the last four
	// quarters, which ended on EPSEnd. Where that is not to be had PEFrom says
	// what stands in, "income" or "quote", and there is no EPS; where there is
	// no PE, PEWhy says why: "loss", "few", "unfiled", "unsure" or "reading".
	PE         float64 `json:"pe,omitempty"`
	PEFrom     string  `json:"peFrom,omitempty"`
	PEWhy      string  `json:"peWhy,omitempty"`
	EPS        float64 `json:"eps,omitempty"`
	EPSEnd     string  `json:"epsEnd,omitempty"` // of the net income where that stands in
	AvgVolume  float64 `json:"avgVolume,omitempty"`
	YearHigh   float64 `json:"yearHigh,omitempty"`
	YearLow    float64 `json:"yearLow,omitempty"`
	At         int64   `json:"at,omitempty"`         // Unix seconds, when the numbers were read
	EarningsAt int64   `json:"earningsAt,omitempty"` // Unix seconds, when the filings were
}

// Facts is what is known of symbol, false for what is no US stock or fund or
// when nothing is. A symbol that is not in the table is asked for by itself.
func (s *Store) Facts(ctx context.Context, symbol string) (Facts, bool) {
	if !market.IsUSStock(symbol) {
		return Facts{}, false
	}
	q, ok := s.quote(ctx, symbol)
	c := classOf(symbol)
	if ok {
		s.askEarnings(ctx, q, c)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.file(s.now())
	if !ok && c.Sector == "" {
		return Facts{}, false
	}
	f := Facts{Symbol: symbol, Name: s.listed[symbol].Name, Sector: c.Sector, Industry: c.Industry, Index: c.Index, NDX: c.NDX, Country: c.Country}
	if ok {
		f.Cap, f.CapFrom = s.worth(q)
		f.AvgVolume, f.YearHigh, f.YearLow, f.At = q.AvgVolume, q.YearHigh, q.YearLow, q.Got/1000
		r := s.pe(q, c, f.Cap)
		f.PE, f.PEFrom, f.EPS, f.EPSEnd = r.PE, r.From, r.EPS, r.End
		if _, stock := s.listed[symbol]; stock { // a fund earns nothing itself
			f.PEWhy = r.Why
		}
		if r.End != "" {
			f.EarningsAt = s.kept.FiledAt / 1000
		}
	}
	return f, true
}

// pe is the price-earnings ratio of q at the market value worth, as
// priceEarnings has it. The caller holds s.mu.
func (s *Store) pe(q Quote, c Class, worth float64) Ratio {
	if s.kept.FiledAt == 0 {
		return Ratio{Why: whyReading} // there is nothing yet to hold the quote against
	}
	earned, us := s.kept.Earned[c.CIK]
	var read PerShare
	if s.papers != nil {
		s.papers.mu.Lock()
		read = s.papers.sheets[q.Symbol].perShare()
		s.papers.mu.Unlock()
	}
	return priceEarnings(Known{
		Price: q.Price, Worth: worth, Quoted: q.PE, Earned: earned, US: us || c.Index != "",
		Share: s.kept.Shown[q.Symbol], Read: read, Told: s.kept.Told[q.Symbol],
	})
}

const (
	askedAge  = 24 * time.Hour
	askedKeep = 30 * 24 * time.Hour // without one the table would lose what it had
	askedMost = 1000
	askedWait = 10 * time.Second
)

// askEarnings has the company's own filings tell where the frames leave the
// ratio open, for they come without the splits since, and then the second
// source. What they said is kept, for the table too.
func (s *Store) askEarnings(ctx context.Context, q Quote, c Class) {
	ctx, cancel := context.WithTimeout(ctx, askedWait)
	defer cancel()
	// open is whether there is something to ask for: got is when it last was.
	open := func(got func() int64) bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		worth, _ := s.worth(q)
		r, at := s.pe(q, c, worth), got()
		if _, stock := s.listed[q.Symbol]; !stock || r.Why == whyReading || s.now().UnixMilli()-at < askedAge.Milliseconds() {
			return false
		}
		return at > 0 || r.From != "" || r.Why != "" && !(r.Why == whyLoss && r.EPS != 0)
	}
	changed := false
	if s.perShare != nil && open(func() int64 { return s.kept.Shown[q.Symbol].Got }) {
		if x, ok := s.perShare(ctx, q.Symbol); ok && !math.IsNaN(x.EPS) && !math.IsInf(x.EPS, 0) {
			x.Got, changed = s.now().UnixMilli(), true
			s.mu.Lock()
			s.kept.Shown = keep(s.kept.Shown, q.Symbol, x, func(x PerShare) int64 { return x.Got })
			s.mu.Unlock()
		}
	}
	if s.reported != nil && open(func() int64 { return s.kept.Told[q.Symbol].Got }) {
		if sum, n, ok := s.reported(ctx, q.Symbol); ok && !math.IsNaN(sum) && !math.IsInf(sum, 0) {
			changed = true
			s.mu.Lock()
			s.kept.Told = keep(s.kept.Told, q.Symbol, Told{Sum: sum, Quarters: n, Got: s.now().UnixMilli()}, func(t Told) int64 { return t.Got })
			s.mu.Unlock()
		}
	}
	if changed {
		s.write()
	}
}

// Learn has the table take what a page has just read of a company's filings,
// where that is newer than the frames, which are read once a week.
func (s *Store) Learn(symbol string, x PerShare) {
	if !market.IsUSStock(symbol) || x.EPS == 0 || x.End == "" || math.IsNaN(x.EPS+x.Income) || math.IsInf(x.EPS+x.Income, 0) {
		return
	}
	s.mu.Lock()
	old := s.kept.Shown[symbol]
	frame := s.kept.Earned[classOf(symbol).CIK].Share
	news := old.EPS != x.EPS || old.End != x.End || old.Income != x.Income
	if !news || x.End < old.End || old.Got == 0 && frame != nil && x.End <= frame.End {
		s.mu.Unlock()
		return
	}
	x.Got = s.now().UnixMilli()
	s.kept.Shown = keep(s.kept.Shown, symbol, x, func(x PerShare) int64 { return x.Got })
	s.mu.Unlock()
	s.write()
}

// keep puts v into m, and drops what is old and, of too many, the oldest.
func keep[T any](m map[string]T, key string, v T, got func(T) int64) map[string]T {
	if m == nil {
		m = map[string]T{}
	}
	m[key] = v
	maps.DeleteFunc(m, func(_ string, x T) bool { return got(v)-got(x) > askedKeep.Milliseconds() })
	if len(m) > askedMost {
		oldest := key
		for k, x := range m {
			if got(x) < got(m[oldest]) {
				oldest = k
			}
		}
		delete(m, oldest)
	}
	return m
}

func (s *Store) quote(ctx context.Context, symbol string) (Quote, bool) {
	_ = s.readList() // without it the name is missing, not the numbers
	s.mu.Lock()
	q, ok := s.kept.Quotes[symbol]
	if x, more := s.extra[symbol]; more && x.Got > q.Got {
		q, ok = x, true
	}
	now := s.now()
	recent := ok && fresh(q.Got, now, factsAge)
	ok = ok && q.Price > 0
	ask := !recent && !s.down(quotesDown, now)
	s.mu.Unlock()
	if !ask {
		return q, ok
	}
	// One at a time: when the source refuses, those that wait do not ask.
	select {
	case s.asking <- struct{}{}:
		defer func() { <-s.asking }()
	case <-ctx.Done():
		return q, ok
	}
	s.mu.Lock()
	resting := s.down(quotesDown, s.now())
	x, more := s.extra[symbol]
	s.mu.Unlock()
	if more && fresh(x.Got, now, factsAge) {
		return x, x.Price > 0
	}
	if resting {
		return q, ok
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	got, err := s.src.Quotes(ctx, []string{symbol})
	if err != nil {
		if ctx.Err() == nil {
			s.failed(quotesDown, err)
		}
		return q, ok
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.extra) >= extraMost {
		clear(s.extra)
	}
	if len(got) == 0 { // not known there: not asked again at once
		s.extra[symbol] = Quote{Got: now.UnixMilli()}
		return q, ok
	}
	q = Quote{StockQuote: got[0], Got: now.UnixMilli()}
	s.extra[symbol] = q
	return q, true
}
