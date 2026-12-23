package calendar

import (
	"cmp"
	"context"
	"errors"
	"regexp"
	"slices"
	"time"
)

// Event is a figure about the economy, announced or still to come. Texts are
// those of its source.
type Event struct {
	ID      string `json:"id"`
	At      int64  `json:"at"`            // Unix seconds
	Country string `json:"country"`       // ISO 3166, "EU" for the euro area, "" for unknown
	Key     string `json:"key,omitempty"` // names the series, see History
	Title   string `json:"title"`
	Name    string `json:"name"`             // the title without what it is of
	Period  string `json:"period,omitempty"` // "week", "month", "quarter"
	Of      string `json:"of,omitempty"`     // the day the period begins, of a week the last
	Stage   string `json:"stage,omitempty"`  // "first", "second" or "final" of the same figure
	Level   int    `json:"level"`            // 1 to 3, how much it matters
	Topic   string `json:"topic"`            // see topics
	Unit    string `json:"unit,omitempty"`
	// Figures as they are written, "" for not known. Revised is what became of
	// Previous.
	Actual   string `json:"actual,omitempty"`
	Forecast string `json:"forecast,omitempty"`
	Previous string `json:"previous,omitempty"`
	Revised  string `json:"revised,omitempty"`
}

// month is a calendar month in UTC.
type month struct {
	Month  string  `json:"month"` // "2026-11"
	AsOf   int64   `json:"asOf"`  // Unix seconds, when all of it was read
	Asked  int64   `json:"asked"` // when only what came out lately was
	Events []Event `json:"events"`
}

// week is what the other source has while the first fails.
type week struct {
	AsOf   int64   `json:"asOf"`
	Events []Event `json:"events"`
}

const (
	economic   = "economic"
	backup     = "week"
	monthOnly  = "2006-01"
	settled    = 10 * 24 * time.Hour // after it a month does not change any more
	soon       = 6 * time.Hour       // how old this month and the next may be
	far        = 24 * time.Hour
	weekAge    = time.Hour
	releasedBy = 24 * time.Hour // a figure that is later than that is not waited for
	// MostDays is how long a time may be asked for at once.
	MostDays = 130
)

func bounds(name string) (from, to time.Time) {
	from, _ = time.Parse(monthOnly, name)
	return from, from.AddDate(0, 1, 0)
}

func monthsOf(from, to time.Time) []string {
	from = from.UTC()
	var out []string
	for m := time.Date(from.Year(), from.Month(), 1, 0, 0, 0, 0, time.UTC); m.Before(to); m = m.AddDate(0, 1, 0) {
		out = append(out, m.Format(monthOnly))
	}
	return out
}

// due is what of a month to read now: all of it, or only what came out since
// it was read. A figure is asked for more and more rarely while it is late.
func (m *month) due(name string, now time.Time) (from, to time.Time, ok bool) {
	from, to = bounds(name)
	if m == nil {
		return from, to, true
	}
	read := time.Unix(m.AsOf, 0)
	if !read.Before(to.Add(settled)) {
		return from, to, false
	}
	age := soon
	if now.After(to) || now.Before(from.AddDate(0, 0, -7)) {
		age = far
	}
	if now.Sub(read) >= age {
		return from, to, true
	}
	var first, last int64
	for _, e := range m.Events {
		if e.Actual == "" && e.At <= now.Unix() && now.Unix()-e.At < int64(releasedBy/time.Second) {
			first, last = cmp.Or(first, e.At), e.At
		}
	}
	if first == 0 {
		return from, to, false
	}
	gap := min(max(now.Sub(time.Unix(last, 0))/3, time.Minute), time.Hour)
	return time.Unix(first, 0), now.Add(time.Minute), now.Sub(time.Unix(max(m.AsOf, m.Asked), 0)) >= gap
}

// month is what is known of one. The caller holds s.mu.
func (s *Service) month(name string) *month {
	if m := s.months[name]; m != nil {
		return m
	}
	var m month
	if !s.load(economic+"-"+name+".json", &m) || m.Month != name {
		return nil
	}
	s.keep(&m)
	return &m
}

func (s *Service) keep(m *month) {
	if len(s.months) >= mostKept {
		clear(s.months)
	}
	s.months[m.Month] = m
}

// look has a month read when it is due. The caller holds s.mu.
func (s *Service) look(name string) (m *month, done chan struct{}) {
	m = s.month(name)
	from, to, due := m.due(name, s.now())
	if !due {
		return m, s.busy[name]
	}
	return m, s.begin(name, economic, func(ctx context.Context) error { return s.readMonth(ctx, name, from, to) })
}

func (s *Service) readMonth(ctx context.Context, name string, from, to time.Time) error {
	begin, end := bounds(name)
	whole := from.Equal(begin) && to.Equal(end)
	got, err := s.src.Economic(ctx, from, to)
	if err != nil {
		return err
	}
	now := s.now().Unix()
	s.mu.Lock()
	old := s.month(name)
	if whole && len(got) == 0 && old != nil && len(old.Events) > 0 {
		s.mu.Unlock()
		return errors.New("an empty month where there was something")
	}
	m := &month{Month: name, AsOf: now, Asked: now}
	at := map[string]int{}
	take := func(list []Event) {
		for _, e := range list {
			if e.At < begin.Unix() || e.At >= end.Unix() {
				continue
			}
			if i, ok := at[e.ID]; ok {
				m.Events[i] = e
				continue
			}
			at[e.ID] = len(m.Events)
			m.Events = append(m.Events, e)
		}
	}
	if !whole && old != nil {
		m.AsOf = old.AsOf
		take(old.Events)
	}
	take(got)
	slices.SortStableFunc(m.Events, func(a, b Event) int { return cmp.Compare(a.At, b.At) })
	s.keep(m)
	s.mu.Unlock()
	s.save(economic+"-"+name+".json", m)
	return nil
}

// Query is what is wanted of the figures; zero values leave nothing out.
type Query struct {
	From, To  time.Time
	Countries []string
	Level     int
}

// EconomicReply is the figures of a time, the oldest first.
type EconomicReply struct {
	State
	Source string  `json:"source"`
	Events []Event `json:"events"`
}

// Economic waits only for a month of which nothing is known.
func (s *Service) Economic(ctx context.Context, q Query) EconomicReply {
	names := monthsOf(q.From, q.To)
	var wait []chan struct{}
	s.mu.Lock()
	for _, name := range names {
		if m, done := s.look(name); m == nil && done != nil {
			wait = append(wait, done)
		}
	}
	s.mu.Unlock()
	await(ctx, wait)

	s.mu.Lock()
	missing := false
	for _, name := range names {
		missing = missing || s.month(name) == nil
	}
	var second chan struct{}
	if missing && s.now().Before(s.retry[economic]) {
		second = s.lookWeek()
	}
	s.mu.Unlock()
	if second != nil {
		await(ctx, []chan struct{}{second})
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	out := EconomicReply{State: s.state(economic), Source: "wallstreetcn", Events: []Event{}}
	wants := func(e Event) bool {
		return e.At >= q.From.Unix() && e.At < q.To.Unix() && e.Level >= q.Level && (len(q.Countries) == 0 || slices.Contains(q.Countries, e.Country))
	}
	for _, name := range names {
		out.More = out.More || s.busy[name] != nil
		m := s.month(name)
		if m == nil {
			continue
		}
		if read := max(m.AsOf, m.Asked); out.AsOf == 0 || read < out.AsOf {
			out.AsOf = read
		}
		for _, e := range m.Events {
			if wants(e) {
				out.Events = append(out.Events, e)
			}
		}
	}
	if missing && out.AsOf == 0 && s.week != nil {
		out.Source, out.AsOf = "ForexFactory", s.week.AsOf
		for _, e := range s.week.Events {
			if wants(e) {
				out.Events = append(out.Events, e)
			}
		}
	}
	return out
}

// lookWeek asks the other source, once an hour at most. The caller holds s.mu.
func (s *Service) lookWeek() chan struct{} {
	const file = economic + "-week.json"
	if s.week == nil {
		var w week
		if s.load(file, &w) {
			s.week = &w
		}
	}
	if s.week != nil && s.now().Unix()-s.week.AsOf < int64(weekAge/time.Second) {
		return nil
	}
	return s.begin(backup, backup, func(ctx context.Context) error {
		got, err := s.src.ThisWeek(ctx)
		if err != nil {
			return err
		}
		w := &week{AsOf: s.now().Unix(), Events: got}
		s.mu.Lock()
		s.week = w
		s.mu.Unlock()
		s.save(file, w)
		return nil
	})
}

// Past is one figure of a series.
type Past struct {
	At       int64  `json:"at"`
	Of       string `json:"of,omitempty"`
	Stage    string `json:"stage,omitempty"`
	Actual   string `json:"actual"`
	Forecast string `json:"forecast,omitempty"`
	Previous string `json:"previous,omitempty"`
	Revised  string `json:"revised,omitempty"`
}

// HistoryReply is a series over the last year, the oldest first.
type HistoryReply struct {
	State
	Key    string `json:"key"`
	Values []Past `json:"values"`
	// Missing is how many months are still to be read.
	Missing int `json:"missing,omitempty"`
}

const yearBack = 12 // months before this one

var seriesKey = regexp.MustCompile(`^[A-Za-z0-9]{2,24}$`)

// IsSeries is whether key can be the Key of an Event.
func IsSeries(key string) bool { return seriesKey.MatchString(key) }

// History is what came out of a series. Months nobody has looked at yet are
// read one after the other meanwhile, the newest first.
func (s *Service) History(key string) HistoryReply {
	now := s.now().UTC()
	names := monthsOf(now.AddDate(0, 0, 1-now.Day()).AddDate(0, -yearBack, 0), now)
	slices.Reverse(names)
	out := HistoryReply{Key: key, Values: []Past{}}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, name := range names {
		m := s.month(name)
		if m == nil {
			out.Missing++
			if out.Missing == 1 {
				_, _ = s.look(name) // the rest when it is asked for again
			}
			continue
		}
		if out.AsOf == 0 {
			out.AsOf = max(m.AsOf, m.Asked)
		}
		for _, e := range m.Events {
			if e.Key == key && e.Actual != "" {
				out.Values = append(out.Values, Past{At: e.At, Of: e.Of, Stage: e.Stage, Actual: e.Actual, Forecast: e.Forecast, Previous: e.Previous, Revised: e.Revised})
			}
		}
	}
	slices.SortStableFunc(out.Values, func(a, b Past) int { return cmp.Compare(a.At, b.At) })
	asOf := out.AsOf
	out.State = s.state(economic)
	out.AsOf, out.More = asOf, out.Missing > 0 && out.State.State == "ok"
	return out
}
