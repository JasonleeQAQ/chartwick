package macro

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"chartwick/internal/fsutil"
)

const (
	monthForm = "2006-01"
	years     = 20            // that are kept
	fresh     = 6 * time.Hour // before the newest months are asked for again
	rest      = 6 * time.Hour // after a refusal
	askFor    = 90 * time.Second
)

// ErrNone says that there is no such figure here.
var ErrNone = errors.New("no such figure")

var errResting = errors.New("the source refused a while ago")

// Point is a value and the first moment at which it counts.
type Point struct {
	T int64 // milliseconds
	V float64
}

type figure struct {
	series string
	in     *release
	value  func(months map[string]float64, m time.Time) (float64, bool)
}

// figures by the names that scripts use for them, from the table of fields in
// the manual. The bureau answers for 25 series at once: more of them would
// double the requests.
var figures = map[string]figure{
	"CPI":   {"CUUR0000SA0", prices, level(1)},
	"CCPI":  {"CUUR0000SA0L1E", prices, level(1)},
	"CPIT":  {"CUUR0000SAT", prices, level(1)},
	"IRYY":  {"CUUR0000SA0", prices, change(12)},
	"CIR":   {"CUUR0000SA0L1E", prices, change(12)},
	"IRMM":  {"CUSR0000SA0", prices, change(1)},
	"PPI":   {"WPSFD4", makers, level(1)},
	"PPIMM": {"WPSFD4", makers, change(1)},
	"PPIYY": {"WPUFD4", makers, change(12)},
	"CPPI":  {"WPSFD49104", makers, level(1)},
	"IPRI":  {"EIUIR", trade, level(1)},
	"EP":    {"EIUIQ", trade, level(1)},
	"UR":    {"LNS14000000", jobs, level(1)},
	"YUR":   {"LNS14024887", jobs, level(1)},
	"LFPR":  {"LNS11300000", jobs, level(1)},
	"LPR":   {"LNS11300000", jobs, level(1)}, // what it was called here before the table was read
	"EMR":   {"LNS12300000", jobs, level(1)},
	"UP":    {"LNS13000000", jobs, level(1000)},
	"EMP":   {"LNS12000000", jobs, level(1000)},
	"NFP":   {"CES0000000001", jobs, added},
	"NPP":   {"CES0500000001", jobs, added},
	"MP":    {"CES3000000001", jobs, added},
	"GPA":   {"CES9000000001", jobs, added},
	"AWH":   {"CES0500000002", jobs, level(1)},
	"JO":    {"JTS000000000000000JOL", openings, level(1000)},
}

func level(unit float64) func(map[string]float64, time.Time) (float64, bool) {
	return func(months map[string]float64, m time.Time) (float64, bool) {
		v, ok := months[m.Format(monthForm)]
		return v * unit, ok
	}
}

// change is the rise over n months in percent, to one decimal as the bureau gives it.
func change(n int) func(map[string]float64, time.Time) (float64, bool) {
	return func(months map[string]float64, m time.Time) (float64, bool) {
		v, ok := months[m.Format(monthForm)]
		before, had := months[m.AddDate(0, -n, 0).Format(monthForm)]
		if !ok || !had || before <= 0 {
			return 0, false
		}
		return math.Round((v/before-1)*1000) / 10, true
	}
}

// added is by how many the thousands of jobs grew.
func added(months map[string]float64, m time.Time) (float64, bool) {
	v, ok := months[m.Format(monthForm)]
	before, had := months[m.AddDate(0, -1, 0).Format(monthForm)]
	return (v - before) * 1000, ok && had
}

// kept is what lies on disk.
type kept struct {
	Asked  time.Time                     `json:"asked"`
	Series map[string]map[string]float64 `json:"series"`
	// Seen has the moment at which a month was first there, when that was
	// before the day it is taken to be out in any case.
	Seen map[string]int64 `json:"seen"`
}

// Store keeps the figures and asks for new ones when somebody wants them.
type Store struct {
	src  Source
	path string
	now  func() time.Time
	zone *time.Location

	turn  chan struct{} // held while the source is asked
	mu    sync.Mutex
	have  kept
	until time.Time // not asked again before, after a refusal
}

func New(src Source, dir string, now func() time.Time) (*Store, error) {
	if now == nil {
		now = time.Now
	}
	zone, err := time.LoadLocation("America/New_York")
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	s := &Store{src: src, path: filepath.Join(dir, "us.json"), now: now, zone: zone, turn: make(chan struct{}, 1)}
	if b, err := os.ReadFile(s.path); err == nil {
		if err := json.Unmarshal(b, &s.have); err != nil {
			slog.Warn("macro: the kept figures cannot be read", "err", err)
			s.have = kept{}
		}
	}
	return s, nil
}

// Figure is a figure of a country, oldest first; ErrNone when nobody here has it.
func (s *Store) Figure(ctx context.Context, country, name string) ([]Point, error) {
	f, ok := figures[strings.ToUpper(strings.TrimSpace(name))]
	if !ok || !strings.EqualFold(strings.TrimSpace(country), "US") {
		return nil, ErrNone
	}
	err := s.refresh(ctx)
	s.mu.Lock()
	defer s.mu.Unlock()
	months := s.have.Series[f.series]
	if len(months) == 0 {
		return nil, cmp.Or(err, ErrNone)
	}
	out := make([]Point, 0, len(months))
	for _, name := range slices.Sorted(maps.Keys(months)) {
		m, err := time.Parse(monthForm, name)
		if err != nil {
			continue
		}
		if v, ok := f.value(months, m); ok && !math.IsInf(v, 0) {
			t := f.in.out(m, s.zone)
			if seen, ok := s.have.Seen[f.series+" "+name]; ok {
				t = min(t, seen)
			}
			out = append(out, Point{t, v})
		}
	}
	// A month that came late may be out on one day with the next.
	slices.SortStableFunc(out, func(a, b Point) int { return cmp.Compare(a.T, b.T) })
	return out, nil
}

// refresh asks for what is new, at most every few hours. The old figures stay
// when the source refuses.
func (s *Store) refresh(ctx context.Context) error {
	select {
	case s.turn <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	now := s.now()
	s.mu.Lock()
	first := s.lacks()
	idle, resting := now.Sub(s.have.Asked) < fresh && !first, now.Before(s.until)
	s.mu.Unlock()
	if idle || resting {
		<-s.turn
		if resting {
			return errResting
		}
		return nil
	}
	// It goes on when whoever asked is gone: the source has 25 answers a day,
	// and one that is dropped half way would be asked for again.
	done := make(chan error, 1)
	go func() {
		defer func() { <-s.turn }()
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), askFor)
		defer cancel()
		done <- s.ask(ctx, now, first)
	}()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

// lacks says whether a series was never asked for. One that the bureau does not
// have is there without months, and is not asked for again and again.
func (s *Store) lacks() bool {
	for _, f := range figures {
		if s.have.Series[f.series] == nil {
			return true
		}
	}
	return false
}

// ask reads the newest years, or all when a series is new.
func (s *Store) ask(ctx context.Context, now time.Time, all bool) error {
	ids := map[string]bool{}
	for _, f := range figures {
		ids[f.series] = true
	}
	got := map[string]map[string]float64{}
	to := now.Year()
	from := to - yearsAtOnce + 1
	if all {
		from = to - years + 1
	}
	for ; from <= to; from += yearsAtOnce {
		part, err := s.src.Months(ctx, slices.Sorted(maps.Keys(ids)), from, min(to, from+yearsAtOnce-1))
		if err != nil {
			slog.Warn("macro: no figures", "err", err)
			s.mu.Lock()
			s.until = now.Add(rest)
			s.mu.Unlock()
			return err
		}
		for id, months := range part {
			if got[id] == nil {
				got[id] = map[string]float64{}
			}
			maps.Copy(got[id], months)
		}
	}
	return s.take(got, now)
}

func (s *Store) take(got map[string]map[string]float64, now time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := kept{Asked: now, Series: map[string]map[string]float64{}, Seen: maps.Clone(s.have.Seen)}
	if next.Seen == nil {
		next.Seen = map[string]int64{}
	}
	oldest := time.Date(now.Year()-years+1, 1, 1, 0, 0, 0, 0, time.UTC).Format(monthForm)
	for _, f := range figures {
		if next.Series[f.series] != nil {
			continue
		}
		old := s.have.Series[f.series]
		months := maps.Clone(old)
		if months == nil {
			months = map[string]float64{}
		}
		maps.Copy(months, got[f.series])
		maps.DeleteFunc(months, func(m string, _ float64) bool { return m < oldest })
		next.Series[f.series] = months
		for name := range months {
			if _, had := old[name]; had {
				continue
			}
			if m, err := time.Parse(monthForm, name); err == nil && now.UnixMilli() < f.in.out(m, s.zone) {
				next.Seen[f.series+" "+name] = now.UnixMilli()
			}
		}
	}
	s.have = next
	b, err := json.Marshal(next)
	if err == nil {
		err = fsutil.WriteFileAtomic(s.path, b)
	}
	if err != nil {
		slog.Warn("macro: the figures are not kept", "err", err)
	}
	return nil
}
