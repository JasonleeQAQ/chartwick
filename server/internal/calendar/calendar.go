// Package calendar knows what is announced by date: figures about the economy,
// dividends, and the results and splits of the companies in the watchlists.
// Each source is asked only when somebody looks, and what it gave is kept on
// the disk: it is still shown, with its age, when the source refuses.
package calendar

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"

	"chartwick/internal/events"
	"chartwick/internal/fetch"
	"chartwick/internal/fsutil"
)

// Source asks for the figures and dividends.
type Source interface {
	// Economic are the figures announced from one time to another.
	Economic(ctx context.Context, from, to time.Time) ([]Event, error)
	// ThisWeek are those of this week from another source, which knows less.
	ThisWeek(ctx context.Context) ([]Event, error)
	// Dividends are all US ones with an ex-date from that day on, the oldest
	// first. part gets what is there so far whenever there is more.
	Dividends(ctx context.Context, from string, part func([]Dividend)) ([]Dividend, error)
}

// Config says where things are from.
type Config struct {
	Source  Source
	Dir     string
	Now     func() time.Time // nil for the real clock
	Reports *events.Store    // of single companies
	Lists   Lists            // nil for the source, if it has them
}

const (
	again     = 10 * time.Minute // after a source failed
	firstWait = 15 * time.Second // while there is nothing to show
	askFor    = 3 * time.Minute  // with the pauses between requests in it
	mostKept  = 30               // months in memory
)

// Service answers from memory and disk.
type Service struct {
	src     Source
	dir     string
	now     func() time.Time
	reports *events.Store

	ctx  context.Context
	stop context.CancelFunc
	wg   sync.WaitGroup

	disk sync.Mutex // held while a file is written
	mu   sync.Mutex
	// what is being read: the channel is closed when it is there
	busy   map[string]chan struct{}
	months map[string]*month
	week   *week
	paid   *paid
	part   []Dividend           // of the first reading, while it goes on
	grown  chan struct{}        // closed when part has grown
	retry  map[string]time.Time // when a source that failed may be asked again
	filled fill

	lists    Lists // may be nil
	listed   *listed
	since    map[string]int // where a symbol is in listed
	splits   *notices
	outlooks map[string]*outlook
	expected fill
	loaded   map[string]bool // whether the file of a list was read, or is not there
	loading  sync.Mutex      // held while one is read, never with mu
}

// Open keeps its files in c.Dir.
func Open(c Config) (*Service, error) {
	if c.Now == nil {
		c.Now = time.Now
	}
	if err := os.MkdirAll(c.Dir, 0o700); err != nil {
		return nil, err
	}
	if c.Lists == nil {
		c.Lists, _ = c.Source.(Lists)
	}
	ctx, stop := context.WithCancel(context.Background())
	s := &Service{
		src: c.Source, dir: c.Dir, now: c.Now, reports: c.Reports, ctx: ctx, stop: stop,
		busy: map[string]chan struct{}{}, months: map[string]*month{}, retry: map[string]time.Time{},
		grown: make(chan struct{}), lists: c.Lists, loaded: map[string]bool{}, outlooks: map[string]*outlook{},
	}
	if s.lists != nil {
		s.wg.Go(s.keepUp)
	}
	return s, nil
}

// Close ends what is running.
func (s *Service) Close() {
	s.stop()
	s.wg.Wait()
}

// State is how it stands with a source.
type State struct {
	// State is "ok", or "unavailable" when the source did not answer: what is
	// shown is then from before.
	State string `json:"state"`
	Next  int64  `json:"next,omitempty"` // Unix seconds, when it is asked again
	More  bool   `json:"more,omitempty"` // newer ones are on their way
	AsOf  int64  `json:"asOf"`           // Unix seconds, 0 for never
}

// begin has read run in the background unless what is read already, or its
// source failed lately; nil then. The caller holds s.mu.
func (s *Service) begin(what, source string, read func(context.Context) error) chan struct{} {
	if done := s.busy[what]; done != nil {
		return done
	}
	if s.now().Before(s.retry[source]) || s.ctx.Err() != nil {
		return nil
	}
	done := make(chan struct{})
	s.busy[what] = done
	s.wg.Go(func() {
		ctx, cancel := context.WithTimeout(s.ctx, askFor)
		defer cancel()
		err := read(ctx)
		s.mu.Lock()
		if err == nil {
			delete(s.retry, source)
		} else if s.ctx.Err() == nil {
			s.retry[source] = s.now().Add(again)
			log.Printf("calendar %s err=%v", what, err)
		}
		delete(s.busy, what)
		close(done)
		s.mu.Unlock()
	})
	return done
}

func (s *Service) logFailed(what string, err error) {
	if s.ctx.Err() == nil {
		log.Printf("calendar %s err=%v", what, err)
	}
}

// errorOfForm is whether a source answered, but with what cannot be read, or
// that there is no such page.
func errorOfForm(err error) bool {
	return errors.Is(err, errUnknown) || errors.Is(err, fetch.ErrForm) || errors.Is(err, fetch.ErrNotFound)
}

// state is that of a source. The caller holds s.mu.
func (s *Service) state(source string) State {
	if at := s.retry[source]; s.now().Before(at) {
		return State{State: "unavailable", Next: at.Unix()}
	}
	return State{State: "ok"}
}

// await gives what was begun a while to come.
func await(ctx context.Context, all []chan struct{}) {
	limit := time.After(firstWait)
	for _, done := range all {
		select {
		case <-done:
		case <-ctx.Done():
			return
		case <-limit:
			return
		}
	}
}

func (s *Service) load(name string, v any) bool {
	data, err := os.ReadFile(filepath.Join(s.dir, name))
	if err == nil {
		err = json.Unmarshal(data, v)
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Printf("warn read calendar %s err=%v: begins anew", name, err)
	}
	return err == nil
}

func (s *Service) save(name string, v any) {
	data, err := json.Marshal(v)
	if err == nil {
		s.disk.Lock()
		err = fsutil.WriteFileAtomic(filepath.Join(s.dir, name), data)
		s.disk.Unlock()
	}
	if err != nil {
		log.Printf("warn write calendar %s err=%v", name, err)
	}
}
