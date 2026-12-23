package news

import (
	"cmp"
	"context"
	"errors"
	"log"
	"slices"
	"strings"
	"time"

	"chartwick/internal/company"
)

// key names a feed.
type key struct {
	kind   string // market, symbol, filings
	of     string // the market or the symbol
	source string // of a market
	zh     bool
}

// lane is which feeds wait for each other: those that ask the same host.
func (k key) lane() string {
	switch k.kind {
	case "filings":
		return "SEC"
	case "symbol":
		return googleNews
	}
	return k.source
}

type feed struct {
	list   []Story
	asOf   int64     // when it was last answered, Unix seconds
	asked  time.Time // when it was last asked, whatever came
	used   time.Time
	failed bool
	none   bool // there is nothing of the kind for the symbol
	due    bool // it waits to be asked, or is being asked
	asking bool
	count  int // which answer of the service's its last one was
}

// lane is what is asked one after the other.
type lane struct {
	wanted []key
	busy   bool
}

// ask puts what is old in front of what waits already.
func (s *Service) ask(wants []want) {
	now := s.c.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx.Err() != nil {
		return
	}
	old := map[string][]key{}
	for _, w := range wants {
		f := s.feeds[w.key]
		if f == nil {
			if !s.makeRoom(now) {
				continue
			}
			f = &feed{}
			s.feeds[w.key] = f
		}
		f.used = now
		age := w.age
		if f.failed {
			again := s.c.Ages.Failed
			if s.held[w.key] && w.lane() == googleNews {
				again = max(again, s.pace)
			}
			age = min(age, again)
		}
		if f.none {
			age = max(age, 12*time.Hour)
		}
		if !f.asking && (f.asked.IsZero() || now.Sub(f.asked) >= age) {
			f.due = true
			old[w.lane()] = append(old[w.lane()], w.key)
		}
	}
	for name, keys := range old {
		l := s.lanes[name]
		if l == nil {
			l = &lane{}
			s.lanes[name] = l
		}
		for _, k := range l.wanted {
			if !slices.Contains(keys, k) {
				keys = append(keys, k)
			}
		}
		l.wanted = keys
		if !l.busy {
			l.busy = true
			s.wg.Go(func() { s.work(l) })
		}
	}
}

// makeRoom forgets the feed nobody has looked at for the longest time, but
// none that an alert needs, that is waited for or that this very question is
// about. The caller holds s.mu.
func (s *Service) makeRoom(now time.Time) bool {
	if len(s.feeds) < mostFeeds {
		return true
	}
	var last key
	var at time.Time
	for k, f := range s.feeds {
		if !s.held[k] && !f.due && f.used.Before(now) && (at.IsZero() || f.used.Before(at)) {
			last, at = k, f.used
		}
	}
	if at.IsZero() {
		return false
	}
	delete(s.feeds, last)
	return true
}

// work asks for what a lane wants until there is nothing left.
func (s *Service) work(l *lane) {
	for {
		s.mu.Lock()
		if len(l.wanted) == 0 || s.ctx.Err() != nil {
			l.wanted, l.busy = nil, false
			s.mu.Unlock()
			return
		}
		k := l.wanted[0]
		l.wanted = l.wanted[1:]
		if f := s.feeds[k]; f != nil {
			f.asking = true
		}
		s.mu.Unlock()

		ctx, cancel := context.WithTimeout(s.ctx, askFor)
		list, none, err := s.read(ctx, k)
		cancel()
		if s.ctx.Err() != nil {
			continue
		}
		if err != nil {
			log.Printf("news %s %s err=%.200v", k.kind, k.lane(), err) // not of which symbol
		}
		now := s.c.Now()
		s.mu.Lock()
		if f := s.feeds[k]; f != nil {
			s.count++
			f.asked, f.failed, f.none, f.due, f.asking, f.count = now, err != nil, none, false, false, s.count
			if err == nil {
				f.asOf = now.Unix()
				f.list = renew(f.list, list, now)
			}
		}
		close(s.grown)
		s.grown = make(chan struct{})
		s.mu.Unlock()
	}
}

// renew puts what is new to what is known, as a source gives only the newest
// or what it likes best.
func renew(old, list []Story, now time.Time) []Story {
	have := map[string]bool{}
	out := make([]Story, 0, len(list)+len(old))
	for _, x := range slices.Concat(list, old) {
		if have[x.URL] || x.Kind != "filing" && x.Time < now.Add(-keep).Unix() {
			continue
		}
		have[x.URL] = true
		out = append(out, x)
	}
	slices.SortStableFunc(out, func(a, b Story) int { return cmp.Compare(b.Time, a.Time) })
	return slices.Clip(out[:min(len(out), mostStories)])
}

var errSilent = errors.New("no answer")

// read asks for one feed; none is for a symbol there is nothing of.
func (s *Service) read(ctx context.Context, k key) (list []Story, none bool, err error) {
	switch k.kind {
	case "market":
		got, err := s.c.Source.Market(ctx, k.source, k.of, k.zh)
		return stories(got, k, nil, strings.Split(k.of, ",")), false, err
	case "filings":
		code := company.Code(k.of)
		got, err := s.c.Source.Filings(ctx, code)
		if errors.Is(err, company.ErrNone) {
			return nil, true, nil
		}
		return filed(got, k.of), false, err
	}
	sub, ok := s.c.About(ctx, k.of)
	if !ok {
		return nil, true, nil
	}
	r := s.c.Symbol(ctx, sub, k.zh)
	switch {
	case r.Status == "none" || r.Status == "off":
		return nil, true, nil
	case r.Data == nil || r.AsOf > 0 && s.c.Now().Unix()-r.AsOf > int64(15*time.Minute/time.Second): // it was refused
		return nil, false, errSilent
	}
	return stories(*r.Data, k, []string{k.of}, []string{marketOf(sub.Kind, sub.Code)}), false, nil
}

func stories(got []company.Headline, k key, symbols, markets []string) []Story {
	lang := "en"
	if k.zh {
		lang = "zh"
	}
	out := make([]Story, 0, len(got))
	for _, h := range got {
		out = append(out, Story{ID: idOf(h.URL), Kind: "news", Title: h.Title, URL: h.URL, Paper: h.Paper, Time: h.Time, Source: h.Source, Lang: lang, Symbols: symbols, Markets: markets})
	}
	return out
}

func filed(got []company.Filing, symbol string) []Story {
	out := []Story{}
	for _, f := range got[:min(len(got), 100)] {
		x := Story{ID: idOf(f.URL), Kind: "filing", Title: f.Title, URL: f.URL, Time: f.At, Source: "SEC", Symbols: []string{symbol}, Markets: []string{"stocks"}, Form: f.Form, Items: f.Items, Of: f.Of}
		if x.Time == 0 {
			day, err := time.Parse(time.DateOnly, f.Filed)
			if err != nil {
				continue
			}
			x.Time, x.DayOnly = day.Unix(), true
		}
		out = append(out, x)
	}
	return out
}
