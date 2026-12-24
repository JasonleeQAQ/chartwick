package calendar

import (
	"cmp"
	"context"
	"log"
	"slices"
	"time"
)

// Notice is an announcement of an exchange, as its list has it.
type Notice struct {
	ID    string // "ECA2026-983"
	Title string
	Stamp string // another one means that the text was changed
}

// Announced is a split that an exchange has announced.
type Announced struct {
	Symbol string `json:"symbol"`
	Name   string `json:"name"`
	Date   string `json:"date"`            // the first day of trading with the new shares
	Ratio  string `json:"ratio,omitempty"` // "1:8" is one new share for eight, "" for unknown
	To     string `json:"to,omitempty"`    // the code it has from then on, where that changes too
	Notice string `json:"notice"`
	Link   string `json:"link"`
}

type notices struct {
	AsOf  int64             `json:"asOf"`
	Since int64             `json:"since"` // when the first were read: earlier ones are not known
	Seen  map[string]string `json:"seen"`  // stamps by their IDs
	List  []Announced       `json:"list"`
}

const (
	noticesAge  = 4 * time.Hour
	noticesFile = announced + ".json"
	mostSeen    = 2000
	keptSplits  = 400  // days
	aheadSplits = 366  // days: none is announced for later
	mostSplits  = 1000 // a year had some 400
)

// AnnouncedReply has those to come first, then those that were, by their day.
type AnnouncedReply struct {
	State
	Since int64       `json:"since,omitempty"` // Unix seconds
	List  []Announced `json:"list"`
}

// loadSplits reads the file once; not under s.mu.
func (s *Service) loadSplits() bool {
	var n notices
	return s.first(announced, &n, func() {
		n.List = inBounds(n.List, s.now())
		s.splits = &n
	})
}

// inBounds leaves out what is long over or too far ahead, and the oldest of
// too many: the list goes out and to the disk as a whole.
func inBounds(list []Announced, now time.Time) []Announced {
	from, to := now.UTC().AddDate(0, 0, -keptSplits).Format(time.DateOnly), now.UTC().AddDate(0, 0, aheadSplits).Format(time.DateOnly)
	list = slices.DeleteFunc(list, func(a Announced) bool { return a.Date < from || a.Date > to })
	slices.SortStableFunc(list, func(a, b Announced) int { return cmp.Or(cmp.Compare(a.Date, b.Date), cmp.Compare(a.Symbol, b.Symbol)) })
	return list[max(0, len(list)-mostSplits):]
}

// AnnouncedSplits are those of all shares and funds of the exchange whose
// announcements are read.
func (s *Service) AnnouncedSplits(ctx context.Context) AnnouncedReply {
	s.loadSplits()
	s.mu.Lock()
	var done chan struct{}
	if s.lists != nil && s.loaded[announced] && (s.splits == nil || s.now().Sub(time.Unix(s.splits.AsOf, 0)) >= noticesAge) {
		done = s.begin(announced, announced, s.readSplits)
	}
	have := s.splits != nil
	s.mu.Unlock()
	if done != nil && !have {
		await(ctx, []chan struct{}{done})
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	out := AnnouncedReply{State: s.state(announced), List: []Announced{}}
	out.More = s.busy[announced] != nil
	if s.splits != nil {
		out.AsOf, out.Since = s.splits.AsOf, s.splits.Since
		if len(s.splits.List) > 0 { // never null, which is no list to a page
			out.List = s.splits.List
		}
	}
	return out
}

// readSplits reads the notices that are new, one by one, and keeps what there
// is after each: a refusal in the middle loses nothing.
func (s *Service) readSplits(ctx context.Context) error {
	now := s.now()
	list, err := s.lists.Notices(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	n := notices{Since: now.Unix(), Seen: map[string]string{}}
	if s.splits != nil {
		n = *s.splits
	}
	s.mu.Unlock()
	seen := make(map[string]string, len(n.Seen)+len(list))
	for id, stamp := range n.Seen {
		seen[id] = stamp
	}
	if len(seen) > mostSeen { // the source has only the last twenty
		clear(seen)
	}
	n.Seen, n.List = seen, inBounds(slices.Clone(n.List), now)
	keep := func(asOf int64) {
		k := notices{AsOf: asOf, Since: n.Since, Seen: make(map[string]string, len(seen)), List: slices.Clone(n.List)}
		for id, stamp := range seen {
			k.Seen[id] = stamp
		}
		s.mu.Lock()
		s.splits = &k
		s.mu.Unlock()
		s.save(noticesFile, &k)
	}
	for _, x := range list {
		if stamp, read := seen[x.ID]; read && stamp == x.Stamp {
			continue
		}
		got, err := s.lists.Announced(ctx, x)
		if err != nil {
			if !errorOfForm(err) {
				return err
			}
			log.Printf("calendar notice %s err=%v", x.ID, err)
		}
		seen[x.ID] = x.Stamp
		n.List = slices.DeleteFunc(n.List, func(a Announced) bool { return a.Notice == x.ID })
		n.List = inBounds(append(n.List, got...), now)
		keep(n.AsOf)
	}
	keep(now.Unix())
	return nil
}
