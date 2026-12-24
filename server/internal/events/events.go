// Package events keeps what happened to a company by date: earnings,
// dividends and splits, and to a future: the change of its month, for the marks on a chart's time axis.
package events

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"log"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sync"
	"time"

	"chartwick/internal/fetch"
	"chartwick/internal/fsutil"
)

// Kinds of events.
const (
	Earnings = "earnings"
	Dividend = "dividend"
	Split    = "split"
	Roll     = "roll"
)

// Event is one of them. Which fields it has depends on its kind.
type Event struct {
	Kind string `json:"kind"`
	Date string `json:"date"` // YYYY-MM-DD; of a dividend the ex-date

	Period   string   `json:"period,omitempty"` // earnings: the quarter, "Sep 2026"
	EPS      *float64 `json:"eps,omitempty"`
	Forecast *float64 `json:"forecast,omitempty"`
	Surprise *float64 `json:"surprise,omitempty"` // percent
	YearEPS  *float64 `json:"yearEps,omitempty"`  // where only the whole year's is known
	// FiledAt is when the release of the results was filed with the SEC, Unix
	// seconds: the company may have told them earlier on that day.
	FiledAt int64 `json:"filedAt,omitempty"`
	// Expected is set while the date is a guess of the source's.
	Expected bool `json:"expected,omitempty"`

	Amount   float64 `json:"amount,omitempty"` // dividend, a share
	Currency string  `json:"currency,omitempty"`
	Declared string  `json:"declared,omitempty"`
	Record   string  `json:"record,omitempty"`
	Paid     string  `json:"paid,omitempty"`
	// Confirmed is set when a second source had this amount for the day. One that
	// is not does not take its place.
	Confirmed bool `json:"confirmed,omitempty"`

	Ratio string `json:"ratio,omitempty"` // split: "4:1" is four new shares for one

	// Of a roll: the contracts, "NQZ2026" and "NQH2027", and how much dearer the
	// new one was at the last close of the old one.
	From string  `json:"from,omitempty"`
	To   string  `json:"to,omitempty"`
	Gap  float64 `json:"gap,omitempty"`

	// Source is set where the event is not from the first choice and so has
	// less to say: "SEC" or "Sina".
	Source string `json:"source,omitempty"`

	filed string  // earnings of a filing: its day
	rows  []Event // dividend: what the source has for the day, when it is more than one row
}

// Found is what a Source has got.
type Found struct {
	Events  []Event
	Sources []string
	Lacks   []string // see Reply
	Counted Counted
	// Whole is set when Events has every dividend up to its last one.
	Whole bool
}

// Source asks for the events of a symbol. With some of them and an error it
// got only a part. Covers is false where a market has none to ask for.
type Source interface {
	Covers(symbol string) bool
	Events(ctx context.Context, symbol string) (Found, error)
}

// Reply is what the server knows of a symbol.
type Reply struct {
	Symbol string `json:"symbol"`
	// Status is "ok", "none" for a market without events, or "unavailable"
	// when the source gave nothing and nothing is known from before.
	Status  string   `json:"status"`
	Events  []Event  `json:"events"` // oldest first
	Sources []string `json:"sources"`
	// Lacks names what the sources in use do not tell: "estimates" (with the
	// dates to come), "earnings", "dividends", "splits".
	Lacks []string `json:"lacks,omitempty"`
	AsOf  int64    `json:"asOf"` // Unix seconds, 0 for never
}

const (
	maxAge    = 12 * time.Hour
	partAge   = time.Hour        // when a source failed for some of it
	retry     = 10 * time.Minute // when all of it failed
	askFor    = 60 * time.Second
	maxMemory = 500
)

type record struct {
	Reply
	Until int64 `json:"until"` // Unix seconds: ask again after it
}

// Store answers from memory and disk and asks the source when that is old.
type Store struct {
	src Source
	dir string
	now func() time.Time

	mu   sync.Mutex
	m    map[string]record
	busy map[string]chan struct{}
}

// NewStore keeps its files in dir; now is nil for the real clock.
func NewStore(src Source, dir string, now func() time.Time) (*Store, error) {
	if now == nil {
		now = time.Now
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	return &Store{src: src, dir: dir, now: now, m: map[string]record{}, busy: map[string]chan struct{}{}}, nil
}

var unsafeName = regexp.MustCompile(`[^A-Za-z0-9-]`)

func (s *Store) path(symbol string) string {
	return filepath.Join(s.dir, unsafeName.ReplaceAllString(symbol, "_")+".json")
}

// Get is what is known of symbol. It waits for the source only while there
// is nothing to show.
func (s *Store) Get(ctx context.Context, symbol string) Reply { return s.get(ctx, symbol, false, 0) }

// Refresh is Get that waits for the source when what is known is old.
func (s *Store) Refresh(ctx context.Context, symbol string) Reply { return s.get(ctx, symbol, true, 0) }

// After is Refresh for one who needs what the source says from a time on, as
// when a price has halved overnight. An answer from before has an older AsOf.
func (s *Store) After(ctx context.Context, symbol string, at time.Time) Reply {
	return s.get(ctx, symbol, true, at.Unix())
}

// Covers is false for what has no such events.
func (s *Store) Covers(symbol string) bool { return s.src.Covers(symbol) }

// Known is what there is of symbol without asking the source, false for
// nothing. It is whole when the last answer was.
func (s *Store) Known(symbol string) (r Reply, whole, ok bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.m[symbol]
	if !ok {
		if rec, ok = s.read(symbol); ok {
			s.put(symbol, rec)
		}
	}
	return rec.Reply, rec.Until-rec.AsOf >= int64(maxAge/time.Second), ok
}

func (s *Store) get(ctx context.Context, symbol string, wait bool, after int64) Reply {
	if !s.src.Covers(symbol) {
		return Reply{Symbol: symbol, Status: "none", Events: []Event{}, Sources: []string{}}
	}
	s.mu.Lock()
	rec, ok := s.m[symbol]
	if !ok {
		rec, ok = s.read(symbol)
		if ok {
			s.put(symbol, rec)
		}
	}
	if ok && s.now().Unix() < rec.Until && rec.AsOf >= after {
		s.mu.Unlock()
		return rec.Reply
	}
	done := s.busy[symbol]
	if done == nil {
		done = make(chan struct{})
		s.busy[symbol] = done
		go s.refresh(symbol, rec, done)
	}
	s.mu.Unlock()
	if ok && len(rec.Events) > 0 && !wait {
		return rec.Reply
	}
	select {
	case <-done:
	case <-ctx.Done():
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if rec, ok = s.m[symbol]; ok {
		return rec.Reply
	}
	return Reply{Symbol: symbol, Status: "unavailable", Events: []Event{}, Sources: []string{}}
}

func (s *Store) put(symbol string, rec record) {
	if len(s.m) >= maxMemory {
		clear(s.m)
	}
	s.m[symbol] = rec
}

func (s *Store) read(symbol string) (record, bool) {
	var rec record
	data, err := os.ReadFile(s.path(symbol))
	if err != nil || json.Unmarshal(data, &rec) != nil || rec.Symbol != symbol {
		return record{}, false
	}
	return rec, true
}

func (s *Store) refresh(symbol string, old record, done chan struct{}) {
	ctx, cancel := context.WithTimeout(context.Background(), askFor)
	defer cancel()
	found, err := s.src.Events(ctx, symbol)
	list := found.Events
	now := s.now()
	rec := record{Reply: Reply{Symbol: symbol, Status: "ok", Events: merge(found.over(old.divided(list, found.Counted)), list, now), Sources: found.Sources, Lacks: found.Lacks, AsOf: now.Unix()}}
	switch {
	case err == nil:
		rec.Until = now.Add(maxAge).Unix()
	case len(list) > 0:
		rec.Until = now.Add(partAge).Unix()
	default:
		rec.Until, rec.AsOf, rec.Sources = now.Add(retry).Unix(), old.AsOf, old.Sources
		if len(rec.Events) == 0 {
			rec.Status = "unavailable"
		}
	}
	if errors.Is(err, fetch.ErrBusy) { // not all was asked for
		rec.Until = now.Add(time.Minute).Unix()
	}
	if err != nil {
		log.Printf("events symbol=%s err=%v", symbol, err)
	}
	if rec.Sources == nil {
		rec.Sources = []string{}
	}
	if data, merr := json.Marshal(rec); merr == nil {
		if werr := fsutil.WriteFileAtomic(s.path(symbol), data); werr != nil && !errors.Is(werr, os.ErrNotExist) {
			log.Printf("warn write events err=%v", werr)
		}
	}
	s.mu.Lock()
	s.put(symbol, rec)
	delete(s.busy, symbol)
	s.mu.Unlock()
	close(done)
}

// fill puts into e what an earlier source knew of the same event and this one
// does not tell.
func (e Event) fill(old Event, splits []Division) Event {
	if e.Date == old.Date {
		e.FiledAt = cmp.Or(e.FiledAt, old.FiledAt)
		if old.Confirmed && !e.Confirmed {
			if !e.converted(old, splits) {
				e.Amount, e.Currency = old.Amount, cmp.Or(old.Currency, e.Currency)
			}
			e.Confirmed = true
		}
	}
	if e.Source == "" || old.Expected || old.Source != "" {
		return e
	}
	if old.EPS != nil {
		e.EPS, e.YearEPS = old.EPS, nil
	}
	e.Forecast, e.Surprise = cmp.Or(e.Forecast, old.Forecast), cmp.Or(e.Surprise, old.Surprise)
	e.Declared, e.Record, e.Paid = cmp.Or(e.Declared, old.Declared), cmp.Or(e.Record, old.Record), cmp.Or(e.Paid, old.Paid)
	e.Currency, e.Source = cmp.Or(e.Currency, old.Currency), ""
	return e
}

// converted is whether e has the amount of old in the shares there are since
// one of the splits after its day, or since several.
func (e Event) converted(old Event, splits []Division) bool {
	factor := 1.0
	for _, d := range splits { // in the order of days
		if d.Date <= e.Date {
			continue
		}
		if factor *= d.Factor(); factor != 1 && math.Abs(e.Amount*factor/old.Amount-1) < 0.01 {
			return true
		}
	}
	return false
}

// merge adds to what is known already: sources only tell of the last year's
// earnings. A date that was a guess goes once it is over or a source gives
// another.
func merge(old, got []Event, now time.Time) []Event {
	type id struct{ kind, date string }
	seen := map[id]int{}
	out := []Event{}
	splits := divisions(slices.Concat(got, old))
	take := func(e Event) {
		k := id{e.Kind, e.Date}
		if e.Kind == Earnings && e.Period != "" {
			k.date = e.Period
		}
		if i, ok := seen[k]; ok {
			out[i] = out[i].fill(e, splits)
			return
		}
		seen[k] = len(out)
		out = append(out, e)
	}
	for _, e := range got {
		take(e)
	}
	today := now.UTC().Format(time.DateOnly)
	near := around(slices.DeleteFunc(slices.Clone(got), func(e Event) bool { return e.Kind != Dividend || e.Source != "" }))
	guessed := slices.ContainsFunc(got, func(e Event) bool { return e.Expected })
	for _, e := range old {
		if e.Expected && (guessed || e.Date < today) {
			continue
		}
		if e.Kind == Roll && len(got) > 0 { // those of another source of the bars are on other days
			continue
		}
		// Its ex-date was put right. A paper account could take the two for two dividends.
		if _, told := seen[id{e.Kind, e.Date}]; e.Kind == Dividend && !told && near[e.Date] {
			continue
		}
		take(e)
	}
	slices.SortStableFunc(out, func(a, b Event) int { return cmp.Or(cmp.Compare(a.Date, b.Date), cmp.Compare(a.Kind, b.Kind)) })
	return withoutSpinOffs(out)
}
