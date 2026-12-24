package calendar

import (
	"slices"
	"time"

	"chartwick/internal/events"
)

const (
	// awaited is for how many days after a report its earnings a share are
	// asked for more often than those of others, and awaitedAge how often.
	awaited    = 4
	awaitedAge = 3 * time.Hour
)

// awaits is whether the newest report is out without its earnings a share.
func awaits(r events.Reply, now time.Time) bool {
	c := companyOf(r.Symbol, r, now)
	if len(c.Reports) == 0 {
		return false
	}
	e := c.Reports[0]
	return e.EPS == nil && e.YearEPS == nil && e.Date >= now.UTC().AddDate(0, 0, -awaited).Format(time.DateOnly)
}

// Known is what is known of a company, without having anything read; false
// when its reports never were.
func (s *Service) Known(symbol string) (Company, bool) {
	if !s.reports.Covers(symbol) {
		return Company{}, false
	}
	r, _, ok := s.reports.Known(symbol)
	if !ok || r.AsOf == 0 {
		return Company{}, false
	}
	return companyOf(symbol, r, s.now()), true
}

// LastReport is the day of the newest report of a company as far as is known:
// one that was announced for a day that is over counts, for nobody may have
// asked since. It is "" where nothing is known, and has nothing read.
func (s *Service) LastReport(symbol string) string {
	if !s.reports.Covers(symbol) {
		return ""
	}
	r, _, ok := s.reports.Known(symbol)
	if !ok || r.AsOf == 0 {
		return ""
	}
	today := s.now().UTC().Format(time.DateOnly)
	days := []string{""}
	then := companyOf(symbol, r, time.Unix(r.AsOf, 0))
	if then.Next != nil {
		days = append(days, then.Next.Date)
	}
	for _, e := range r.Events {
		if e.Kind == events.Earnings {
			days = append(days, e.Date)
		}
	}
	return slices.Max(slices.DeleteFunc(days, func(d string) bool { return d > today }))
}
