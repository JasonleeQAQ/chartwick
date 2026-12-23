// Package yields keeps the yields of government bonds by day, as the treasury or
// the central bank of a country publishes them, those of the United States since
// 1990. A year is one file here; those that are over are read once.
package yields

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"sync"
	"time"

	"chartwick/internal/fetch"
	"chartwick/internal/fsutil"
)

// Terms are the lengths of the loans to the United States, the shortest first.
var Terms = []string{"1M", "1.5M", "2M", "3M", "4M", "6M", "1Y", "2Y", "3Y", "5Y", "7Y", "10Y", "20Y", "30Y"}

// Day is the yields of a day in percent, by the terms of its market; nil where there was none.
type Day struct {
	Date   string     `json:"date"`
	Values []*float64 `json:"values"`
}

// Source reads the days of a year, in any order. It may give more than was asked
// for: whole years that lie in the same file. After is the last day of the year
// that is known, "" for none; what comes before need not be given again.
type Source interface {
	Year(ctx context.Context, year int, after string) ([]Day, error)
}

const (
	// FirstYear is the first the Treasury has.
	FirstYear = 1990
	firstWait = 15 * time.Second
	askFor    = 4 * time.Minute
)

type year struct {
	Year int   `json:"year"`
	AsOf int64 `json:"asOf"` // Unix seconds
	Days []Day `json:"days"` // the oldest first
}

// Store answers from memory and disk and reads what is missing when somebody
// looks.
type Store struct {
	m    Market
	src  Source
	dir  string
	now  func() time.Time
	wait time.Duration // for what is not there yet

	ctx  context.Context
	stop context.CancelFunc
	wg   sync.WaitGroup

	mu      sync.Mutex
	years   map[int]*year // one is never changed once it is there
	looked  map[int]bool  // on the disk
	busy    chan struct{} // closed when the year that is being read is there
	resting fetch.Rests   // of the office, and of single years
}

// open keeps its files in dir; now is nil for the real clock.
func open(m Market, src Source, dir string, now func() time.Time) (*Store, error) {
	if now == nil {
		now = time.Now
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	ctx, stop := context.WithCancel(context.Background())
	return &Store{m: m, src: src, dir: dir, now: now, wait: firstWait, ctx: ctx, stop: stop, years: map[int]*year{}, looked: map[int]bool{}}, nil
}

// Close ends what is running.
func (s *Store) Close() {
	s.stop()
	s.wg.Wait()
}

func (s *Store) path(y int) string { return filepath.Join(s.dir, fmt.Sprintf("%d.json", y)) }

// load brings those that are only on the disk into memory, without the lock
// while it reads. Whoever asks for a year has loaded it before.
func (s *Store) load(list []int) {
	for _, y := range list {
		s.mu.Lock()
		done := s.looked[y]
		s.mu.Unlock()
		if done {
			continue
		}
		got := s.fromDisk(y)
		s.mu.Lock()
		s.looked[y] = true
		if got != nil && s.years[y] == nil {
			s.years[y] = got
		}
		s.mu.Unlock()
	}
}

func (s *Store) fromDisk(y int) *year {
	var got year
	data, err := os.ReadFile(s.path(y))
	if err == nil {
		err = json.Unmarshal(data, &got)
	}
	if err == nil && slices.ContainsFunc(got.Days, func(d Day) bool { return len(d.Values) != len(s.m.Terms) }) {
		err = errors.New("not the terms of now")
	}
	if err != nil || got.Year != y {
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			log.Printf("warn read yields %d err=%v: begins anew", y, err)
		}
		return nil
	}
	got.Days = slices.DeleteFunc(got.Days, s.early)
	return &got
}

// early is whether a day has not come yet in the country.
func (s *Store) early(d Day) bool { return d.Date > s.now().In(s.m.loc).Format(time.DateOnly) }

// due is whether the days of y may be more than what is known. The caller holds
// s.mu, as for all that follow.
func (s *Store) due(y int) bool {
	have := s.years[y]
	if have == nil {
		return true
	}
	now := s.now()
	read := time.Unix(have.AsOf, 0)
	if at := read.In(s.m.loc); at.Year() > y && at.YearDay() > 10 {
		return false
	}
	day, out := s.m.newest(now)
	if read.Before(out) {
		return true
	}
	// Not there yet, or a holiday: looked for until the next morning.
	return day[:4] == fmt.Sprint(y) && have.last() < day && now.Sub(out) < 18*time.Hour && now.Sub(read) >= s.m.patience
}

// closed is until when y is not asked for.
func (s *Store) closed(y int) time.Time { return s.resting.Until(s.m.Code, strconv.Itoa(y)) }

func (y *year) last() string {
	if n := len(y.Days); n > 0 {
		return y.Days[n-1].Date
	}
	return ""
}

// this is the year it is in the country.
func (s *Store) this() int { return s.now().In(s.m.loc).Year() }

// look reads one year in the background when it is due. The caller holds s.mu.
func (s *Store) look(y int) {
	if s.busy != nil || s.ctx.Err() != nil || !s.due(y) || s.now().Before(s.closed(y)) {
		return
	}
	done := make(chan struct{})
	s.busy = done
	after := ""
	if have := s.years[y]; have != nil {
		after = have.last()
	}
	s.wg.Go(func() {
		ctx, cancel := context.WithTimeout(s.ctx, askFor)
		defer cancel()
		days, err := s.src.Year(ctx, y, after)
		if errors.Is(err, fetch.ErrNotFound) && y == s.this() {
			days, err = nil, nil // the first days of January
		}
		var fresh []*year
		if err == nil {
			fresh, err = s.take(y, days)
		}
		// Before another year is begun, so that no older file is written over a newer.
		for _, one := range fresh {
			s.keep(one)
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if err == nil {
			s.resting.Worked(s.now(), s.m.Code, strconv.Itoa(y))
		} else if s.ctx.Err() == nil {
			s.resting.Fail(s.now(), s.m.Code, strconv.Itoa(y), err)
			log.Printf("yields %s %d err=%v", s.m.Code, y, err)
		}
		s.busy = nil
		close(done)
	})
}

// take puts the days of y, and other years that came with them and are over,
// into memory. It gives what is to be written. The caller does not hold s.mu.
func (s *Store) take(y int, days []Day) ([]*year, error) {
	by := map[int][]Day{}
	for _, d := range days {
		if at, err := time.Parse(time.DateOnly, d.Date); err == nil && s.m.sound(d) && !s.early(d) {
			by[at.Year()] = append(by[at.Year()], d)
		}
	}
	this := s.this()
	var others []int
	for of := range by {
		if of != y && (of >= this || of < s.m.First) {
			delete(by, of)
		} else if of != y {
			others = append(others, of)
		}
	}
	s.load(others)
	s.mu.Lock()
	defer s.mu.Unlock()
	if have := s.years[y]; have != nil { // a new value stands for the old one of a day
		by[y] = append(by[y], have.Days...)
	} else if len(by[y]) == 0 && y < this {
		return nil, fetch.Broken("no days")
	}
	if by[y] == nil {
		by[y] = []Day{}
	}
	var out []*year
	for of, list := range by {
		if of != y && s.years[of] != nil {
			continue
		}
		slices.SortStableFunc(list, func(a, b Day) int { return cmp.Compare(a.Date, b.Date) })
		one := &year{Year: of, AsOf: s.now().Unix(), Days: slices.CompactFunc(list, func(a, b Day) bool { return a.Date == b.Date })}
		s.years[of] = one
		out = append(out, one)
	}
	return out, nil
}

func (s *Store) keep(got *year) {
	if data, err := json.Marshal(got); err == nil {
		if err = fsutil.WriteFileAtomic(s.path(got.Year), data); err != nil {
			log.Printf("warn write yields err=%v", err)
		}
	}
}

// State is how it stands with the source.
type State struct {
	State string `json:"state"`          // "ok" or "unavailable"
	Next  int64  `json:"next,omitempty"` // Unix seconds, when it is asked again
	More  bool   `json:"more,omitempty"` // something is being read
	AsOf  int64  `json:"asOf"`           // Unix seconds, when the newest were read
}

// Curve is the yields of the last day that is not after the one asked for.
type Curve struct {
	Asked string `json:"asked"`
	Day
}

// CurvesReply is a curve for each day that was asked for and is known.
type CurvesReply struct {
	State
	Country string   `json:"country"`
	Terms   []string `json:"terms"`
	Latest  string   `json:"latest,omitempty"` // the newest day there is
	Curves  []Curve  `json:"curves"`
}

// Curves are those of today and of the days asked for.
func (s *Store) Curves(ctx context.Context, dates []string) CurvesReply {
	today := s.now().In(s.m.loc)
	years := []int{today.Year(), today.Year() - 1}
	for _, d := range dates {
		if t, err := time.Parse(time.DateOnly, d); err == nil && t.Year() >= s.m.First && t.Year() <= today.Year() {
			years = append(years, t.Year())
			if t.YearDay() < 7 && t.Year() > s.m.First { // the first days may be holidays
				years = append(years, t.Year()-1)
			}
		}
	}
	slices.SortFunc(years, func(a, b int) int { return b - a })
	years = slices.Compact(years)
	s.load(years)
	for _, d := range dates { // the last day before one may lie in the year before
		if t, err := time.Parse(time.DateOnly, d); err == nil && slices.Contains(years, t.Year()) && t.YearDay() <= 10 {
			s.load([]int{t.Year() - 1})
		}
	}
	limit := time.After(s.wait)
	s.mu.Lock()
	defer s.mu.Unlock()
	over := false
	for _, y := range years {
		s.look(y)
		for !over && s.years[y] == nil && s.busy != nil { // another may be read just now
			done := s.busy
			s.mu.Unlock()
			select {
			case <-done:
			case <-ctx.Done():
				over = true
			case <-limit: // for all of them together
				over = true
			}
			s.mu.Lock()
			s.look(y)
		}
	}
	out := CurvesReply{State: s.state(years), Country: s.m.Code, Terms: s.m.Terms, Curves: []Curve{}}
	for _, d := range append([]string{today.Format(time.DateOnly)}, dates...) {
		if day := s.upTo(d); day != nil {
			out.Curves = append(out.Curves, Curve{Asked: d, Day: *day})
		}
	}
	if len(out.Curves) > 0 {
		out.Latest = out.Curves[0].Date
	}
	return out
}

// upTo is the last day until date, of at most ten days before.
func (s *Store) upTo(date string) *Day {
	t, err := time.Parse(time.DateOnly, date)
	if err != nil {
		return nil
	}
	for _, y := range []int{t.Year(), t.Year() - 1} {
		have := s.years[y]
		if have == nil {
			continue
		}
		for i := len(have.Days) - 1; i >= 0; i-- {
			if d := &have.Days[i]; d.Date <= date {
				if at, err := time.Parse(time.DateOnly, d.Date); err != nil || t.Sub(at) > 10*24*time.Hour {
					return nil
				}
				return d
			}
		}
	}
	return nil
}

// state is how it stands with these years, the newest first. The caller holds s.mu.
func (s *Store) state(years []int) State {
	out := State{State: "ok", More: s.busy != nil}
	for _, y := range years {
		if until := s.closed(y); s.now().Before(until) && s.due(y) && (out.Next == 0 || until.Unix() < out.Next) {
			out.State, out.Next = "unavailable", until.Unix()
		}
	}
	if y := s.years[years[0]]; y != nil {
		out.AsOf = y.AsOf
	}
	return out
}

// SpreadReply is two terms side by side on the days that have both, the oldest
// first.
type SpreadReply struct {
	State
	Country string    `json:"country"`
	Of      [2]string `json:"of"`
	Dates   []string  `json:"dates"`
	A       []float64 `json:"a"`
	B       []float64 `json:"b"`
	Missing int       `json:"missing,omitempty"` // years still to be read
}

// Spread is all that is known of two terms. Years that are missing are read
// one at a time, the newest first, while it is asked for.
func (s *Store) Spread(a, b string) (SpreadReply, bool) {
	i, j := slices.Index(s.m.Terms, a), slices.Index(s.m.Terms, b)
	if i < 0 || j < 0 {
		return SpreadReply{}, false
	}
	out := SpreadReply{Country: s.m.Code, Of: [2]string{a, b}, Dates: []string{}, A: []float64{}, B: []float64{}}
	var years []int
	for y := s.this(); y >= s.m.First; y-- {
		years = append(years, y)
	}
	s.load(years)
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, y := range years {
		s.look(y)
		if s.years[y] == nil {
			out.Missing++
		}
	}
	for _, y := range slices.Backward(years) {
		have := s.years[y]
		if have == nil {
			continue
		}
		for _, d := range have.Days {
			if d.Values[i] != nil && d.Values[j] != nil {
				out.Dates, out.A, out.B = append(out.Dates, d.Date), append(out.A, *d.Values[i]), append(out.B, *d.Values[j])
			}
		}
	}
	if out.State = s.state(years); out.More { // one that rests does not stop the others
		out.State.State, out.Next = "ok", 0
	}
	return out, true
}
