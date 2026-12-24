// Package economy keeps figures of the economies of all countries: by the year
// from the World Bank, by the month or quarter from the OECD,
// Eurostat and the central banks. An indicator is one table with all countries. It is
// read when somebody looks, at most once a day, and kept on the disk.
package economy

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"chartwick/internal/fetch"
	"chartwick/internal/fsutil"
)

// Source reads a whole indicator.
type Source interface {
	Read(ctx context.Context, x Indicator) (Table, error)
}

const (
	freshYear  = 7 * 24 * time.Hour // figures by the year change a few times in one
	freshMonth = 24 * time.Hour
	freshPart  = 6 * time.Hour // when some of the offices did not answer
	firstWait  = 15 * time.Second
	askFor     = 3 * time.Minute
	mostFile   = 4 << 20
)

// errSecond is in the error of an indicator whose second office failed.
var errSecond = errors.New("the second office")

type kept struct {
	AsOf int64 `json:"asOf"` // Unix seconds
	Table
}

// Store answers from memory and disk; one indicator at a time is read.
type Store struct {
	src  Source
	dir  string
	now  func() time.Time
	wait time.Duration // for what is not there yet

	ctx  context.Context
	stop context.CancelFunc
	wg   sync.WaitGroup

	mu      sync.Mutex
	have    map[string]*kept
	looked  map[string]bool // on the disk
	queue   []string        // what is to be read, the first next
	busy    string          // what is being read
	resting fetch.Rests     // of offices, and of single indicators
	news    chan struct{}   // closed when something was read, or not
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
	return &Store{
		src: src, dir: dir, now: now, wait: firstWait, ctx: ctx, stop: stop,
		have: map[string]*kept{}, looked: map[string]bool{}, news: make(chan struct{}),
	}, nil
}

// Close ends what is running.
func (s *Store) Close() {
	s.mu.Lock()
	s.queue = nil
	s.mu.Unlock()
	s.stop()
	s.wg.Wait()
}

func (s *Store) path(id string) string { return filepath.Join(s.dir, id+".json") }

// load brings those that are only on the disk into memory, without the lock
// while it reads.
func (s *Store) load(list []Indicator) {
	for _, x := range list {
		s.mu.Lock()
		done := s.looked[x.ID]
		s.mu.Unlock()
		if done {
			continue
		}
		got := s.fromDisk(x)
		s.mu.Lock()
		if !s.looked[x.ID] {
			s.looked[x.ID] = true
			if got != nil && s.have[x.ID] == nil {
				s.have[x.ID] = got
			}
		}
		s.mu.Unlock()
	}
}

func (s *Store) fromDisk(x Indicator) *kept {
	info, err := os.Stat(s.path(x.ID))
	if err != nil || info.Size() > mostFile {
		return nil
	}
	data, err := os.ReadFile(s.path(x.ID))
	var got kept
	if err == nil {
		err = json.Unmarshal(data, &got)
	}
	if err != nil || !got.sound(x.Step) {
		log.Printf("warn read economy %s err=%v: begins anew", x.ID, err)
		return nil
	}
	return &got
}

// due is the caller's under s.mu.
func (s *Store) due(x Indicator) bool {
	k := s.have[x.ID]
	if k == nil {
		return true
	}
	age := s.now().Sub(time.Unix(k.AsOf, 0))
	if x.Step == Year {
		return age >= freshYear
	}
	if len(k.Missing) > 0 {
		return age >= freshPart
	}
	return age >= freshMonth
}

// closed is until when x is not asked for. The caller holds s.mu.
func (s *Store) closed(x Indicator) time.Time {
	until := s.resting.Until(x.Source, x.ID)
	if x.also != "" {
		if second := s.resting.Until(Eurostat, x.ID); second.After(until) {
			return second
		}
	}
	return until
}

// want puts those that are due into the queue, first means before the others.
// Those that failed the last time come after the others. The caller holds s.mu.
func (s *Store) want(list []Indicator, first bool) {
	if s.ctx.Err() != nil {
		return
	}
	list = slices.Clone(list)
	slices.SortStableFunc(list, func(a, b Indicator) int {
		return cmp.Compare(btoi(s.resting.Failed(a.ID)), btoi(s.resting.Failed(b.ID)))
	})
	for _, x := range list {
		if s.busy == x.ID || !s.due(x) || s.now().Before(s.closed(x)) {
			continue
		}
		at := slices.Index(s.queue, x.ID)
		if at >= 0 && !first {
			continue
		}
		if at >= 0 {
			s.queue = slices.Delete(s.queue, at, at+1)
		}
		if first {
			s.queue = slices.Insert(s.queue, 0, x.ID)
		} else {
			s.queue = append(s.queue, x.ID)
		}
	}
	if s.busy == "" && len(s.queue) > 0 {
		s.next()
		s.wg.Go(s.work)
	}
}

func btoi(b bool) int {
	if b {
		return 1
	}
	return 0
}

// next takes the first of the queue. The caller holds s.mu.
func (s *Store) next() {
	s.busy = ""
	for len(s.queue) > 0 && s.busy == "" {
		id := s.queue[0]
		s.queue = s.queue[1:]
		if x := byID[id]; s.due(*x) && !s.now().Before(s.closed(*x)) {
			s.busy = id
		}
	}
}

func (s *Store) work() {
	for {
		s.mu.Lock()
		id := s.busy
		s.mu.Unlock()
		if id == "" {
			return
		}
		s.read(*byID[id])
	}
}

func (s *Store) read(x Indicator) {
	ctx, cancel := context.WithTimeout(s.ctx, askFor)
	table, err := s.src.Read(ctx, x)
	cancel()
	if err == nil && !table.sound(x.Step) {
		err = fetch.Broken("not a table that can be used")
	}
	var got *kept
	if err == nil {
		s.mu.Lock()
		old := s.have[x.ID]
		s.mu.Unlock()
		if old != nil {
			table.keep(old.Table)
		}
		got = &kept{AsOf: s.now().Unix(), Table: table}
		if data, bad := json.Marshal(got); bad == nil && len(data) <= mostFile {
			if bad = fsutil.WriteFileAtomic(s.path(x.ID), data); bad != nil {
				log.Printf("warn write economy err=%v", bad)
			}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if got != nil {
		s.have[x.ID], s.looked[x.ID] = got, true
		s.resting.Worked(s.now(), x.Source, x.ID)
		if x.also != "" {
			s.resting.Worked(s.now(), Eurostat, x.ID)
		}
	} else if s.ctx.Err() == nil {
		who := x.Source
		if errors.Is(err, errSecond) { // the first one is not to blame
			who = Eurostat
		}
		s.resting.Fail(s.now(), who, x.ID, err)
		log.Printf("economy %s err=%v", x.ID, err)
	}
	s.next()
	close(s.news)
	s.news = make(chan struct{})
}

// State is how it stands with an office.
type State struct {
	State string `json:"state"`          // "ok" or "unavailable"
	Next  int64  `json:"next,omitempty"` // Unix seconds, when it is asked again
	More  bool   `json:"more,omitempty"` // it is being read, or will be next
	AsOf  int64  `json:"asOf"`           // Unix seconds, when it was read, 0 for never
}

// state is the caller's under s.mu.
func (s *Store) state(x Indicator) State {
	out := State{State: "ok", More: s.busy == x.ID || slices.Contains(s.queue, x.ID)}
	if until := s.closed(x); s.now().Before(until) && s.due(x) {
		out.State, out.Next = "unavailable", until.Unix()
	}
	if k := s.have[x.ID]; k != nil {
		out.AsOf = k.AsOf
	}
	return out
}

// get is an indicator, waited for when nothing is known of it.
func (s *Store) get(ctx context.Context, x Indicator) (*kept, State) {
	s.load([]Indicator{x})
	limit := time.NewTimer(s.wait)
	defer limit.Stop()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.want([]Indicator{x}, true)
	for s.have[x.ID] == nil && s.state(x).More {
		news := s.news
		s.mu.Unlock()
		over := false
		select {
		case <-news:
		case <-ctx.Done():
			over = true
		case <-limit.C:
			over = true
		}
		s.mu.Lock()
		if over {
			break
		}
	}
	return s.have[x.ID], s.state(x)
}
