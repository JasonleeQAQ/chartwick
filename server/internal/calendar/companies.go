package calendar

import (
	"log"
	"slices"
	"time"

	"chartwick/internal/events"
)

// Company is what one of the watchlists has announced.
type Company struct {
	Symbol  string         `json:"symbol"`
	Reports []events.Event `json:"reports,omitempty"` // earnings that are out, the newest first
	Next    *Next          `json:"next,omitempty"`
	Splits  []events.Event `json:"splits,omitempty"` // the newest first
	AsOf    int64          `json:"asOf"`
}

// Next is when a company may report next.
type Next struct {
	Date string `json:"date"`
	// Guessed is set when nobody has said so: it is a year after the report of
	// the same quarter.
	Guessed  bool     `json:"guessed,omitempty"`
	Forecast *float64 `json:"forecast,omitempty"`
}

// CompaniesReply has only those that have announced something.
type CompaniesReply struct {
	State
	Companies []Company `json:"companies"`
	Total     int       `json:"total"`          // US stocks and funds that were asked about
	Left      int       `json:"left,omitempty"` // of them still to be read
}

const (
	reports       = "reports"
	reportAge     = 3 * 24 * time.Hour
	mostCompanies = 400
	mostReports   = 8
	inARow        = 3 // failures after which the sources are left alone
	restAfter     = time.Hour
	dayHours      = 24 * time.Hour
)

// fill is the reading of companies one after the other.
type fill struct {
	wanted []string
	busy   bool
	tried  map[string]time.Time // when each was last asked about, so that one that fails does not keep it going
}

// Companies answers from what is known, and has the rest read meanwhile, one
// company at a time.
func (s *Service) Companies(symbols []string) CompaniesReply {
	out := CompaniesReply{Companies: []Company{}}
	now := s.now()
	var old []string
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, sym := range symbols {
		if out.Total >= mostCompanies || !s.reports.Covers(sym) {
			continue
		}
		out.Total++
		r, whole, ok := s.reports.Known(sym)
		unread := !ok || r.AsOf == 0
		if (unread || stale(r, whole, now)) && now.Sub(s.filled.tried[sym]) >= restAfter {
			old = append(old, sym)
			if unread {
				out.Left++
			}
		}
		if unread {
			continue
		}
		if out.AsOf == 0 || r.AsOf < out.AsOf {
			out.AsOf = r.AsOf
		}
		if c := companyOf(sym, r, now); len(c.Reports)+len(c.Splits) > 0 || c.Next != nil {
			out.Companies = append(out.Companies, c)
		}
	}
	asOf := out.AsOf
	out.State = s.state(reports)
	out.AsOf = asOf
	if len(old) > 0 && out.State.State == "ok" && s.ctx.Err() == nil {
		out.More = true
		s.filled.wanted = old // the last that was looked at comes first
		if !s.filled.busy {
			s.filled.busy = true
			s.wg.Go(s.readCompanies)
		}
	}
	return out
}

func stale(r events.Reply, whole bool, now time.Time) bool {
	age := now.Sub(time.Unix(r.AsOf, 0))
	if age >= reportAge || !whole && age >= restAfter {
		return true
	}
	if age >= awaitedAge && awaits(r, now) {
		return true
	}
	// A day on which a report was due is over.
	next := companyOf(r.Symbol, r, time.Unix(r.AsOf, 0)).Next
	return next != nil && age >= dayHours/2 && next.Date < now.UTC().Format(time.DateOnly)
}

func (s *Service) readCompanies() {
	failed := 0
	for {
		s.mu.Lock()
		if len(s.filled.wanted) == 0 || failed >= inARow || s.ctx.Err() != nil {
			if failed >= inARow {
				s.retry[reports] = s.now().Add(restAfter)
				log.Printf("calendar reports: %d companies in a row failed", failed)
			}
			s.filled.wanted, s.filled.busy = nil, false
			s.mu.Unlock()
			return
		}
		sym := s.filled.wanted[0]
		s.filled.wanted = s.filled.wanted[1:]
		if s.filled.tried == nil || len(s.filled.tried) > 4*mostCompanies {
			s.filled.tried = map[string]time.Time{}
		}
		s.filled.tried[sym] = s.now()
		s.mu.Unlock()

		before, whole, ok := s.reports.Known(sym)
		if ok && !stale(before, whole, s.now()) {
			continue // read meanwhile
		}
		s.reports.Refresh(s.ctx, sym)
		if after, whole, ok := s.reports.Known(sym); ok && whole && after.AsOf > before.AsOf {
			failed = 0
		} else {
			failed++
		}
	}
}

func companyOf(sym string, r events.Reply, now time.Time) Company {
	c := Company{Symbol: sym, AsOf: r.AsOf}
	today := now.UTC().Format(time.DateOnly)
	for _, e := range slices.Backward(r.Events) {
		switch {
		case e.Kind == events.Split:
			c.Splits = append(c.Splits, e)
		case e.Kind == events.Earnings && e.Expected && e.Date >= today:
			c.Next = &Next{Date: e.Date, Forecast: e.Forecast}
		case e.Kind == events.Earnings && !e.Expected && e.Date <= today && len(c.Reports) < mostReports:
			c.Reports = append(c.Reports, e)
		}
	}
	if c.Next == nil {
		if d := guess(c.Reports); d >= today {
			c.Next = &Next{Date: d, Guessed: true}
		}
	}
	return c
}

// guess is when the next report may come by when that of the same quarter came
// a year ago, "" without it. 52 weeks keep the day of the week.
func guess(past []events.Event) string {
	if len(past) < 2 {
		return ""
	}
	last, err := time.Parse(time.DateOnly, past[0].Date)
	before, err2 := time.Parse(time.DateOnly, past[1].Date)
	if err != nil || err2 != nil {
		return ""
	}
	// About as long after the last as that was after the one before.
	most := last.Sub(before) + 45*dayHours
	for _, e := range slices.Backward(past) { // the oldest that would come after the last
		d, err := time.Parse(time.DateOnly, e.Date)
		if err != nil {
			continue
		}
		if d = d.AddDate(0, 0, 364); d.Sub(last) > 45*dayHours && d.Sub(last) <= most {
			return d.Format(time.DateOnly)
		}
	}
	return ""
}
