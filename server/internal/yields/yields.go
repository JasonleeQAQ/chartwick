// Package yields keeps the yields of US Treasury securities by day, as the
// Treasury publishes them since 1990. A year is one file there and one here;
// those that are over are read once.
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
	"sync"
	"time"

	"chartwick/internal/fetch"
	"chartwick/internal/fsutil"
)

// Terms are the lengths of the loans, the shortest first.
var Terms = []string{"1M", "1.5M", "2M", "3M", "4M", "6M", "1Y", "2Y", "3Y", "5Y", "7Y", "10Y", "20Y", "30Y"}

// Day is the yields of a day in percent, by Terms; nil where there was none.
type Day struct {
	Date   string     `json:"date"`
	Values []*float64 `json:"values"`
}

// Source reads the days of a year, in any order.
type Source interface {
	Year(ctx context.Context, year int) ([]Day, error)
}

const (
	// FirstYear is the first the Treasury has.
	FirstYear = 1990
	again     = 15 * time.Minute // after a failure
	firstWait = 15 * time.Second
	askFor    = 2 * time.Minute
	hourly    = time.Hour // while the day's are awaited
)

type year struct {
	Year int   `json:"year"`
	AsOf int64 `json:"asOf"` // Unix seconds
	Days []Day `json:"days"` // the oldest first
}

// Store answers from memory and disk and reads what is missing when somebody
// looks.
type Store struct {
	src  Source
	dir  string
	now  func() time.Time
	wait time.Duration // for what is not there yet

	ctx  context.Context
	stop context.CancelFunc
	wg   sync.WaitGroup

	mu    sync.Mutex
	years map[int]*year
	gone  map[int]bool  // not on the disk
	busy  chan struct{} // closed when the year that is being read is there
	retry time.Time
}

// Open keeps its files in dir; now is nil for the real clock.
func Open(src Source, dir string, now func() time.Time) (*Store, error) {
	if now == nil {
		now = time.Now
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	ctx, stop := context.WithCancel(context.Background())
	return &Store{src: src, dir: dir, now: now, wait: firstWait, ctx: ctx, stop: stop, years: map[int]*year{}, gone: map[int]bool{}}, nil
}

// Close ends what is running.
func (s *Store) Close() {
	s.stop()
	s.wg.Wait()
}

func (s *Store) path(y int) string { return filepath.Join(s.dir, fmt.Sprintf("%d.json", y)) }

// year is what is known of one. The caller holds s.mu.
func (s *Store) year(y int) *year {
	if s.years[y] == nil && !s.gone[y] {
		var got year
		data, err := os.ReadFile(s.path(y))
		if err == nil {
			err = json.Unmarshal(data, &got)
		}
		if err == nil && slices.ContainsFunc(got.Days, func(d Day) bool { return len(d.Values) != len(Terms) }) {
			err = errors.New("not the terms of now")
		}
		if err != nil || got.Year != y {
			if err != nil && !errors.Is(err, os.ErrNotExist) {
				log.Printf("warn read yields %d err=%v: begins anew", y, err)
			}
			s.gone[y] = true
			return nil
		}
		s.years[y] = &got
	}
	return s.years[y]
}

var newYork = func() *time.Location {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		panic(err)
	}
	return loc
}()

// due is whether the days of y may be more than what is known. They come after
// 15:30 in New York on working days.
func (s *Store) due(y int) bool {
	have := s.year(y)
	if have == nil {
		return true
	}
	now := s.now().In(newYork)
	read := time.Unix(have.AsOf, 0).In(newYork)
	if read.Year() > y && read.YearDay() > 7 {
		return false
	}
	at := time.Date(now.Year(), now.Month(), now.Day(), 15, 30, 0, 0, newYork)
	if now.Before(at) {
		at = at.AddDate(0, 0, -1)
	}
	for at.Weekday() == time.Saturday || at.Weekday() == time.Sunday {
		at = at.AddDate(0, 0, -1)
	}
	if read.Before(at) {
		return true
	}
	last := ""
	if n := len(have.Days); n > 0 {
		last = have.Days[n-1].Date
	}
	// Not there yet, or a holiday: looked for until the next morning.
	return y == at.Year() && last < at.Format(time.DateOnly) && now.Sub(at) < 18*time.Hour && now.Sub(read) >= hourly
}

// look reads one year in the background when it is due. The caller holds s.mu.
func (s *Store) look(y int) {
	if s.busy != nil || s.now().Before(s.retry) || s.ctx.Err() != nil || !s.due(y) {
		return
	}
	done := make(chan struct{})
	s.busy = done
	s.wg.Go(func() {
		ctx, cancel := context.WithTimeout(s.ctx, askFor)
		defer cancel()
		days, err := s.src.Year(ctx, y)
		if errors.Is(err, fetch.ErrNotFound) && y == s.now().In(newYork).Year() {
			days, err = nil, nil // the first days of January
		}
		if err == nil {
			slices.SortFunc(days, func(a, b Day) int { return cmp.Compare(a.Date, b.Date) })
			days = slices.CompactFunc(days, func(a, b Day) bool { return a.Date == b.Date })
			days = slices.DeleteFunc(days, func(d Day) bool { return len(d.Values) != len(Terms) || d.Date[:4] != fmt.Sprint(y) })
			if len(days) == 0 && y < s.now().In(newYork).Year() {
				err = errors.New("no days")
			}
		}
		s.mu.Lock()
		if err != nil {
			if s.ctx.Err() == nil {
				s.retry = s.now().Add(again)
				log.Printf("yields %d err=%v", y, err)
			}
		} else {
			got := &year{Year: y, AsOf: s.now().Unix(), Days: days}
			s.years[y], s.retry = got, time.Time{}
			if data, err := json.Marshal(got); err == nil {
				if err = fsutil.WriteFileAtomic(s.path(y), data); err != nil {
					log.Printf("warn write yields err=%v", err)
				}
			}
		}
		s.busy = nil
		close(done)
		s.mu.Unlock()
	})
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
	Terms  []string `json:"terms"`
	Latest string   `json:"latest,omitempty"` // the newest day there is
	Curves []Curve  `json:"curves"`
}

// Curves are those of today and of the days asked for.
func (s *Store) Curves(ctx context.Context, dates []string) CurvesReply {
	today := s.now().In(newYork)
	years := []int{today.Year(), today.Year() - 1}
	for _, d := range dates {
		if t, err := time.Parse(time.DateOnly, d); err == nil && t.Year() >= FirstYear && t.Year() <= today.Year() {
			years = append(years, t.Year())
			if t.YearDay() < 7 && t.Year() > FirstYear { // the first days may be holidays
				years = append(years, t.Year()-1)
			}
		}
	}
	slices.SortFunc(years, func(a, b int) int { return b - a })
	years = slices.Compact(years)
	limit := time.After(s.wait)
	s.mu.Lock()
	defer s.mu.Unlock()
	over := false
	for _, y := range years {
		s.look(y)
		for !over && s.year(y) == nil && s.busy != nil { // another may be read just now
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
	out := CurvesReply{State: s.state(), Terms: Terms, Curves: []Curve{}}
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
		have := s.year(y)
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

// state is the caller's under s.mu.
func (s *Store) state() State {
	out := State{State: "ok", More: s.busy != nil}
	if s.now().Before(s.retry) {
		out.State, out.Next = "unavailable", s.retry.Unix()
	}
	if y := s.year(s.now().In(newYork).Year()); y != nil {
		out.AsOf = y.AsOf
	}
	return out
}

// SpreadReply is two terms side by side on the days that have both, the oldest
// first.
type SpreadReply struct {
	State
	Of      [2]string `json:"of"`
	Dates   []string  `json:"dates"`
	A       []float64 `json:"a"`
	B       []float64 `json:"b"`
	Missing int       `json:"missing,omitempty"` // years still to be read
}

// Spread is all that is known of two terms. Years that are missing are read
// one at a time, the newest first, while it is asked for.
func (s *Store) Spread(a, b string) (SpreadReply, bool) {
	i, j := slices.Index(Terms, a), slices.Index(Terms, b)
	if i < 0 || j < 0 {
		return SpreadReply{}, false
	}
	out := SpreadReply{Of: [2]string{a, b}, Dates: []string{}, A: []float64{}, B: []float64{}}
	s.mu.Lock()
	defer s.mu.Unlock()
	this := s.now().In(newYork).Year()
	for y := this; y >= FirstYear; y-- {
		s.look(y)
		if s.year(y) == nil {
			out.Missing++
		}
	}
	for y := FirstYear; y <= this; y++ {
		have := s.year(y)
		if have == nil {
			continue
		}
		for _, d := range have.Days {
			if d.Values[i] != nil && d.Values[j] != nil {
				out.Dates, out.A, out.B = append(out.Dates, d.Date), append(out.A, *d.Values[i]), append(out.B, *d.Values[j])
			}
		}
	}
	out.State = s.state()
	return out, true
}
