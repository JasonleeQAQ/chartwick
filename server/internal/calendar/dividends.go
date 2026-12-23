package calendar

import (
	"context"
	"slices"
	"time"
)

// Dividend of a US stock or fund.
type Dividend struct {
	Symbol   string  `json:"symbol"`
	Name     string  `json:"name"` // as the source has it, often in Chinese
	Ex       string  `json:"ex"`   // YYYY-MM-DD
	Record   string  `json:"record,omitempty"`
	Paid     string  `json:"paid,omitempty"`
	Declared string  `json:"declared,omitempty"`
	Amount   float64 `json:"amount,omitempty"` // a share, 0 for unknown
	Currency string  `json:"currency,omitempty"`
	Yearly   int     `json:"yearly,omitempty"` // how many of its kind there are in a year, 0 for unknown
	Special  bool    `json:"special,omitempty"`
}

type paid struct {
	AsOf int64      `json:"asOf"`
	List []Dividend `json:"list"`
}

const (
	paying12h    = 12 * time.Hour
	dividends    = "dividends"
	askedBack    = 7  // days: a month has 3,500 of them
	keptBack     = 31 // days
	dividendFile = dividends + ".json"
)

// DividendsReply is the dividends by their ex-date, the oldest first.
type DividendsReply struct {
	State
	List []Dividend `json:"list"`
}

// Dividends are all that are announced and those of the last days, up to a
// month of them. The first reading takes a while: until it is through, there
// is what has come so far, once that has something of the day or later.
func (s *Service) Dividends(ctx context.Context, day string) DividendsReply {
	s.mu.Lock()
	if s.paid == nil {
		var p paid
		if s.load(dividendFile, &p) {
			s.paid = &p
		}
	}
	var done chan struct{}
	if s.paid == nil || s.now().Sub(time.Unix(s.paid.AsOf, 0)) >= paying12h {
		done = s.begin(dividends, dividends, s.readDividends)
	}
	have := s.paid != nil
	s.mu.Unlock()
	if done != nil && !have {
		s.awaitDay(ctx, done, day)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	out := DividendsReply{State: s.state(dividends), List: []Dividend{}}
	out.More = s.busy[dividends] != nil
	if s.paid != nil {
		out.AsOf, out.List = s.paid.AsOf, s.paid.List
	} else if len(s.part) > 0 {
		out.AsOf, out.List = s.now().Unix(), s.part
	}
	return out
}

// awaitDay waits for a dividend of that day or a later one, or for the end of
// the reading.
func (s *Service) awaitDay(ctx context.Context, done chan struct{}, day string) {
	limit := time.After(firstWait)
	for {
		s.mu.Lock()
		there := len(s.part) > 0 && s.part[len(s.part)-1].Ex >= day
		grown := s.grown
		s.mu.Unlock()
		if there {
			return
		}
		select {
		case <-grown:
		case <-done:
			return
		case <-ctx.Done():
			return
		case <-limit:
			return
		}
	}
}

// arrived notes what the reading that goes on has so far.
func (s *Service) arrived(list []Dividend) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.part = slices.Clone(list)
	close(s.grown)
	s.grown = make(chan struct{})
}

func (s *Service) readDividends(ctx context.Context) error {
	now := s.now().UTC()
	from := now.AddDate(0, 0, -askedBack).Format(time.DateOnly)
	got, err := s.src.Dividends(ctx, from, s.arrived)
	if err != nil {
		// The days that are missing would look like days without any.
		s.mu.Lock()
		s.part = nil
		s.mu.Unlock()
		return err
	}
	p := &paid{AsOf: now.Unix(), List: []Dividend{}}
	s.mu.Lock()
	if s.paid != nil { // what was read earlier of the days before
		for _, d := range s.paid.List {
			if d.Ex < from && d.Ex >= now.AddDate(0, 0, -keptBack).Format(time.DateOnly) {
				p.List = append(p.List, d)
			}
		}
	}
	p.List = append(p.List, got...)
	s.paid, s.part = p, nil
	s.mu.Unlock()
	s.save(dividendFile, p)
	return nil
}
