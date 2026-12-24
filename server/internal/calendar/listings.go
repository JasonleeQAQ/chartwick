package calendar

import (
	"cmp"
	"context"
	"slices"
	"time"
)

// Listing is a share that began to trade at an exchange in the United States.
// One that came from another exchange counts from its first day at this one.
type Listing struct {
	Symbol   string  `json:"symbol"`
	Name     string  `json:"name"`
	Date     string  `json:"date"`
	Exchange string  `json:"exchange,omitempty"`
	Kind     string  `json:"kind,omitempty"`   // "unit", "receipt", or "" for a share
	Price    float64 `json:"price,omitempty"`  // it was sold at, 0 for unknown or none sold
	Shares   float64 `json:"shares,omitempty"` // that were sold
	First    float64 `json:"first,omitempty"`  // percent, the first close against Price
	Shell    bool    `json:"shell,omitempty"`  // a company that is there to buy another one
}

type listed struct {
	AsOf int64     `json:"asOf"`
	All  int64     `json:"all"` // when all of them were read, not only the newest
	List []Listing `json:"list"`
}

const (
	listingsAge  = 12 * time.Hour
	listingsAll  = 30 * 24 * time.Hour
	listingsFile = listings + ".json"
	mostListings = 1500 // in an answer: the busiest year had some 1,100
)

// ListingsReply has the newest first.
type ListingsReply struct {
	State
	List []Listing `json:"list"`
	Cut  bool      `json:"cut,omitempty"` // there were more
}

// loadListings reads the file once; not under s.mu.
func (s *Service) loadListings() bool {
	var l listed
	return s.first(listings, &l, func() { s.setListed(&l) })
}

// wantListings has them read when they are old. The caller holds s.mu, and has
// called loadListings.
func (s *Service) wantListings() chan struct{} {
	if s.lists == nil || !s.loaded[listings] {
		return nil
	}
	if s.listed != nil && s.now().Sub(time.Unix(s.listed.AsOf, 0)) < listingsAge {
		return nil
	}
	return s.begin(listings, listings, s.readListings)
}

// setListed is the caller's under s.mu.
func (s *Service) setListed(l *listed) {
	s.listed, s.since = l, make(map[string]int, len(l.List))
	for i, x := range slices.Backward(l.List) { // the newest wins
		s.since[x.Symbol] = i
	}
}

// Listings are those of the days from one to another.
func (s *Service) Listings(ctx context.Context, from, to string) ListingsReply {
	s.loadListings()
	s.mu.Lock()
	done := s.wantListings()
	have := s.listed != nil
	s.mu.Unlock()
	if done != nil && !have {
		await(ctx, []chan struct{}{done})
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	out := ListingsReply{State: s.state(listings), List: []Listing{}}
	out.More = s.busy[listings] != nil
	if s.listed == nil {
		return out
	}
	out.AsOf = s.listed.AsOf
	for _, x := range s.listed.List {
		if x.Date < from || x.Date > to {
			continue
		}
		if out.Cut = len(out.List) == mostListings; out.Cut {
			break
		}
		out.List = append(out.List, x)
	}
	return out
}

// Listed is when a share began to trade at its exchange, false while that is
// not known. It is asked for in the background.
func (s *Service) Listed(symbol string) (Listing, bool) {
	s.loadListings()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.wantListings()
	if s.listed == nil {
		return Listing{}, false
	}
	i, ok := s.since[symbol]
	if !ok {
		return Listing{}, false
	}
	return s.listed.List[i], true
}

func (s *Service) readListings(ctx context.Context) error {
	now := s.now()
	s.mu.Lock()
	old := s.listed
	s.mu.Unlock()
	all := old == nil || now.Sub(time.Unix(old.All, 0)) >= listingsAll
	got, err := s.lists.Listings(ctx, all)
	if err != nil {
		return err
	}
	if len(got) == 0 {
		return errUnknown
	}
	l := &listed{AsOf: now.Unix(), All: now.Unix(), List: got}
	if !all {
		l.All = old.All
		oldest := slices.MinFunc(got, func(a, b Listing) int { return cmp.Compare(a.Date, b.Date) }).Date
		// Of the oldest day there may be more than what fitted into the answer.
		l.List = slices.DeleteFunc(l.List, func(x Listing) bool { return x.Date == oldest })
		for _, x := range old.List {
			if x.Date <= oldest {
				l.List = append(l.List, x)
			}
		}
		if len(l.List) == 0 {
			return errUnknown
		}
	}
	slices.SortStableFunc(l.List, func(a, b Listing) int {
		return cmp.Or(cmp.Compare(b.Date, a.Date), cmp.Compare(a.Symbol, b.Symbol))
	})
	s.mu.Lock()
	s.setListed(l)
	s.mu.Unlock()
	s.save(listingsFile, l)
	return nil
}
