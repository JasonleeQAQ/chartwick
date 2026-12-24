package calendar

import (
	"maps"
	"slices"
	"time"
)

// Outlook is what the analysts who follow a share expect of it, on a day.
type Outlook struct {
	Date     string  `json:"date"` // the day the source made it up
	Low      float64 `json:"low"`  // of the prices they expect
	Mean     float64 `json:"mean"`
	High     float64 `json:"high"`
	Currency string  `json:"currency,omitempty"`
	Rating   float64 `json:"rating,omitempty"` // 5 is a strong buy, 1 a strong sell, 0 unknown
}

// outlook is what is kept of a share: the source has only today's.
type outlook struct {
	AsOf   int64     `json:"asOf"`
	Points []Outlook `json:"points,omitempty"` // the oldest first
}

const (
	outlooksFile = outlooks + ".json"
	outlookAge   = 2 * dayHours
	noOutlookAge = 14 * dayHours // of a fund, or a share nobody follows
	mostPoints   = 160           // three years of weeks
	mostOutlooks = 1500
)

// Forecast is a share of the watchlists with what is expected of it.
type Forecast struct {
	Symbol string    `json:"symbol"`
	AsOf   int64     `json:"asOf"`
	Points []Outlook `json:"points"`
}

// ForecastsReply has only those that somebody follows.
type ForecastsReply struct {
	State
	List  []Forecast `json:"list"`
	Total int        `json:"total"`          // US shares and funds that were asked about
	Left  int        `json:"left,omitempty"` // of them still to be read
}

func (o *outlook) old(now time.Time) bool {
	age := now.Sub(time.Unix(o.AsOf, 0))
	if len(o.Points) == 0 {
		return age >= noOutlookAge
	}
	return age >= outlookAge
}

// Forecasts answers from what is known, and has the rest read meanwhile, one
// share at a time.
func (s *Service) Forecasts(symbols []string) ForecastsReply {
	ready := s.lists != nil && s.loadOutlooks()
	s.mu.Lock()
	defer s.mu.Unlock()
	out := ForecastsReply{List: []Forecast{}}
	if s.lists == nil {
		out.State = State{State: "ok"}
		return out
	}
	if !ready { // nothing is asked for that could not be kept
		out.State = s.state(outlooks)
		return out
	}
	now := s.now()
	var old []string
	for _, sym := range symbols {
		if out.Total >= mostCompanies || !s.reports.Covers(sym) {
			continue
		}
		out.Total++
		o := s.outlooks[sym]
		if (o == nil || o.old(now)) && now.Sub(s.expected.tried[sym]) >= restAfter {
			old = append(old, sym)
			if o == nil {
				out.Left++
			}
		}
		if o == nil || len(o.Points) == 0 {
			continue
		}
		if out.AsOf == 0 || o.AsOf < out.AsOf {
			out.AsOf = o.AsOf
		}
		out.List = append(out.List, Forecast{Symbol: sym, AsOf: o.AsOf, Points: o.Points})
	}
	asOf := out.AsOf
	out.State = s.state(outlooks)
	out.AsOf = asOf
	if len(old) > 0 && out.State.State == "ok" && s.ctx.Err() == nil {
		out.More = true
		s.expected.wanted = old
		if !s.expected.busy {
			s.expected.busy = true
			s.wg.Go(s.readOutlooks)
		}
	}
	return out
}

// loadOutlooks reads the file once; not under s.mu.
func (s *Service) loadOutlooks() bool {
	all := map[string]*outlook{}
	return s.first(outlooks, &all, func() {
		maps.DeleteFunc(all, func(_ string, o *outlook) bool { return o == nil })
		maps.Copy(s.outlooks, all)
	})
}

func (s *Service) readOutlooks() {
	for {
		s.mu.Lock()
		if len(s.expected.wanted) == 0 || s.now().Before(s.retry[outlooks]) || s.ctx.Err() != nil {
			s.expected.wanted, s.expected.busy = nil, false
			s.mu.Unlock()
			return
		}
		sym := s.expected.wanted[0]
		s.expected.wanted = s.expected.wanted[1:]
		if s.expected.tried == nil || len(s.expected.tried) > 4*mostCompanies {
			s.expected.tried = map[string]time.Time{}
		}
		s.expected.tried[sym] = s.now()
		skip := s.outlooks[sym] != nil && !s.outlooks[sym].old(s.now())
		s.mu.Unlock()
		if skip {
			continue
		}
		got, err := s.lists.Outlook(s.ctx, sym)
		if err != nil {
			s.mu.Lock()
			if s.ctx.Err() == nil && !errorOfForm(err) { // it is the source, not this share
				s.retry[outlooks] = s.now().Add(restAfter)
			}
			s.mu.Unlock()
			s.logFailed(outlooks+" "+sym, err)
			continue
		}
		s.mu.Lock()
		s.noteOutlook(sym, got)
		all := make(map[string]*outlook, len(s.outlooks))
		for k, v := range s.outlooks {
			all[k] = v // never changed once it is there
		}
		s.mu.Unlock()
		s.save(outlooksFile, all)
	}
}

// noteOutlook is the caller's under s.mu.
func (s *Service) noteOutlook(sym string, got *Outlook) {
	next := &outlook{AsOf: s.now().Unix()}
	if o := s.outlooks[sym]; o != nil {
		next.Points = o.Points
	}
	if got != nil {
		next.Points = append(slices.DeleteFunc(slices.Clone(next.Points), func(p Outlook) bool { return p.Date >= got.Date }), *got)
		next.Points = next.Points[max(0, len(next.Points)-mostPoints):]
	}
	if len(s.outlooks) >= mostOutlooks && s.outlooks[sym] == nil { // the one not looked at for longest goes
		last := ""
		for k, v := range s.outlooks {
			if last == "" || v.AsOf < s.outlooks[last].AsOf {
				last = k
			}
		}
		delete(s.outlooks, last)
	}
	s.outlooks[sym] = next
}
