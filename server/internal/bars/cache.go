// Package bars caches market candles on disk (compact binary) and in an
// in-memory LRU, serves columnar JSON responses, refreshes incrementally, and
// loads older history on scroll and around a date.
package bars

import (
	"container/list"
	"slices"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	"chartwick/internal/provider"
)

const (
	DefaultLimit        = 500
	MaxLimit            = 20_000           // bars per reply
	maxEntryBars        = 60_000           // bars of one series in memory and on disk
	DefaultMaxBytes     = 64 * 1024 * 1024 // 64 MiB in-memory LRU cap
	DefaultMaxDiskFiles = 500              // cap total cached symbol+tf files on disk
	maxMinuteFiles      = 300              // symbols whose minutes are kept for good; what is more is among the others
	fileMagic           = "OBAR"
	fileVersion         = 3
	headerSize          = 20
	barRecordSize       = 48
)

// secondsAtOnce is how many bars of one second a page is made of at most: the
// exchange gives a thousand at a time, so 30 requests.
const secondsAtOnce = 30_000

// PageLimit is how many bars of a size the source is asked for at most to
// answer one question. Those of seconds are put together from bars of one
// second, and 20,000 of 30s would be 600 requests, with the series locked
// meanwhile. What is kept already comes on top of it, so whoever asks again,
// or for the page before, gets further.
func PageLimit(interval string) int {
	if !ofSeconds(interval) {
		return MaxLimit
	}
	return min(MaxLimit, int(secondsAtOnce*1000/provider.IntervalMs(interval)))
}

func ofSeconds(interval string) bool {
	ms := provider.IntervalMs(interval)
	return ms > 0 && ms < 60_000
}

type cacheKey struct {
	symbol   string
	interval string
	window   bool
}

// A cacheEntry is a run of bars with none missing in it. The one with window
// unset ends at the newest bar; the window is a run of older ones, from going
// to a date far back, kept in memory only until another replaces it or the
// two meet.
type cacheEntry struct {
	key       cacheKey
	bars      []provider.Bar // sorted oldest-first by T (Unix ms)
	atStart   bool           // history begins with the first
	to        int64          // a window's end: every bar up to here is known
	updatedAt time.Time
	fetchedAt time.Time // when the source last had a look at them, zero to ask it again
	gotAt     time.Time // when the source last answered; fetchedAt says so too when it did not
	diskAt    time.Time
	inShares  bool      // the volumes before a split are in the shares of today
	solidFrom int64     // the first bar after the last hole among minutes kept, 0 if there is none
	grownAt   time.Time // when older bars were last looked for among the minutes kept
	// The bars from heldFrom to heldTo take no more ranges of the minutes kept, see
	// hold; ungrown is whether none were looked for yet since all were loaded.
	heldFrom, heldTo int64
	ungrown          bool
	bytes            int64
	elem             *list.Element
}

// Config configures the bar store.
type Config struct {
	Dir          string
	Minutes      string // where minutes are kept for good; empty: with the others
	MaxBytes     int64
	MaxDiskFiles int
	Now          func() time.Time
	// NoRanges keeps the bars of indices as their sources have them: the highs and
	// lows seen between the prices of their minutes are not put in. Noted are those
	// that were, by symbol: they are taken out.
	NoRanges bool
	Noted    map[string][]provider.Bar
}

// Store provides cached access to OHLCV bars backed by a Provider and disk.
type Store struct {
	prov     provider.Provider
	dir      string
	cached   *folder
	minutes  *folder
	maxBytes int64
	now      func() time.Time

	mu        sync.Mutex
	entries   map[cacheKey]*cacheEntry
	lru       *list.List
	usedBytes int64
	keyLocks  map[cacheKey]*sync.Mutex
	brief     map[cacheKey]briefRun
	boughtAt  map[cacheKey]time.Time // when bought volume was last asked for again
	turns     *turns
	listed    atomic.Pointer[func() []string]
	noRanges  bool                      // of Config
	noted     map[string][]provider.Bar // the same
}

// NewStore creates a Store backed by prov and persisting under cfg.Dir.
func NewStore(prov provider.Provider, cfg Config) (*Store, error) {
	maxB := cfg.MaxBytes
	if maxB <= 0 {
		maxB = DefaultMaxBytes
	}
	maxDF := cfg.MaxDiskFiles
	if maxDF <= 0 {
		maxDF = DefaultMaxDiskFiles
	}
	cached, err := openFolder(cfg.Dir, maxDF)
	if err != nil {
		return nil, err
	}
	minutes := cached
	if cfg.Dir != "" && cfg.Minutes != "" {
		if minutes, err = openFolder(cfg.Minutes, 0); err != nil {
			return nil, err
		}
	}
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	return &Store{
		prov:     prov,
		dir:      cfg.Dir,
		cached:   cached,
		minutes:  minutes,
		maxBytes: maxB,
		now:      nowFn,
		noRanges: cfg.NoRanges,
		noted:    cfg.Noted,
		entries:  map[cacheKey]*cacheEntry{},
		lru:      list.New(),
		keyLocks: map[cacheKey]*sync.Mutex{},
		brief:    map[cacheKey]briefRun{},
		boughtAt: map[cacheKey]time.Time{},
		turns:    newTurns(),
	}, nil
}

func (s *Store) lockKey(k cacheKey) *sync.Mutex {
	s.mu.Lock()
	defer s.mu.Unlock()
	lk, ok := s.keyLocks[k]
	if !ok {
		lk = &sync.Mutex{}
		s.keyLocks[k] = lk
	}
	return lk
}

// Cached returns up to limit already-cached bars for (symbol, interval) without
// hitting the upstream provider. Returns nil if not cached.
func (s *Store) Cached(symbol, interval string, limit int) []provider.Bar {
	if limit <= 0 {
		limit = DefaultLimit
	}
	if limit > MaxLimit {
		limit = MaxLimit
	}
	key := cacheKey{symbol: symbol, interval: interval}
	lk := s.lockKey(key)
	lk.Lock()
	defer lk.Unlock()

	entry := s.loadEntry(key)
	if entry == nil || len(entry.bars) == 0 {
		return nil
	}
	start := max(len(entry.bars)-limit, 0)
	return slices.Clone(entry.bars[start:])
}

// Newest is the last bar held in memory. It never waits: while the source is
// being asked for this run, none is known.
func (s *Store) Newest(symbol, interval string) (provider.Bar, bool) {
	key := cacheKey{symbol: symbol, interval: interval}
	lk := s.lockKey(key)
	if !lk.TryLock() {
		return provider.Bar{}, false
	}
	defer lk.Unlock()
	s.mu.Lock()
	e := s.entries[key]
	s.mu.Unlock()
	if e == nil || len(e.bars) == 0 {
		return provider.Bar{}, false
	}
	return e.bars[len(e.bars)-1], true
}

// UsedBytes returns the current memory footprint tracked by the LRU.
func (s *Store) UsedBytes() int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.usedBytes
}

// EntryCount returns the number of entries currently in the in-memory LRU.
func (s *Store) EntryCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.entries)
}

// Flush persists all dirty in-memory cache entries to disk (used on shutdown).
func (s *Store) Flush() {
	if s.dir == "" {
		return
	}
	s.mu.Lock()
	keys := make([]cacheKey, 0, len(s.entries))
	for k := range s.entries {
		keys = append(keys, k)
	}
	s.mu.Unlock()

	for _, k := range keys {
		lk := s.lockKey(k)
		lk.Lock()
		s.mu.Lock()
		e := s.entries[k]
		s.mu.Unlock()
		if e != nil && !k.window && len(e.bars) > 0 && e.updatedAt.After(e.diskAt) {
			_ = s.writeDisk(k, e)
			e.diskAt = e.updatedAt
		}
		lk.Unlock()
	}
}

func (s *Store) loadEntry(key cacheKey) *cacheEntry {
	s.mu.Lock()
	if e, ok := s.entries[key]; ok {
		s.lru.MoveToFront(e.elem)
		// Return a copy of struct metadata; bars slice is mutated only under keyLock.
		s.mu.Unlock()
		return e
	}
	s.mu.Unlock()

	if s.dir == "" || key.window {
		return nil
	}
	e, err := s.readDisk(key)
	if err != nil {
		return nil
	}
	if s.noRanges && key.isMinutes() && intradayOnePrice(key) {
		withoutRanges(e.bars, s.noted[key.symbol])
	}
	s.putEntry(e, false)
	return e
}

// writeRest is how long a run that is followed live rests between two writes.
// Its file is written whole and synced: with every bar that would be gigabytes
// an hour for a chart of seconds. What a crash loses the source gives again.
const writeRest = 5 * time.Minute

// mayWrite is false for a run written a moment ago. Flush writes what is left
// at the end.
func (e *cacheEntry) mayWrite(now time.Time) bool { return now.Sub(e.diskAt) >= writeRest }

func (s *Store) putEntry(e *cacheEntry, writeDisk bool) {
	if drop := len(e.bars) - maxEntryBars; drop > 0 {
		e.bars = slices.Clone(e.bars[drop:])
		e.atStart = false
	}
	if writeDisk && s.dir != "" && !e.key.window && s.writeDisk(e.key, e) == nil {
		e.diskAt = s.now()
	}
	newBytes := entrySize(e.bars)

	s.mu.Lock()
	defer s.mu.Unlock()
	if existing, ok := s.entries[e.key]; ok {
		s.usedBytes -= existing.bytes
		existing.bars = e.bars
		existing.atStart = e.atStart
		existing.to = e.to
		existing.solidFrom = e.solidFrom
		existing.updatedAt = e.updatedAt
		existing.fetchedAt = e.fetchedAt
		existing.ungrown = e.ungrown
		existing.gotAt = e.gotAt
		existing.diskAt = e.diskAt
		existing.bytes = newBytes
		s.usedBytes += newBytes
		s.lru.MoveToFront(existing.elem)
	} else {
		e.bytes = newBytes
		e.elem = s.lru.PushFront(e)
		s.entries[e.key] = e
		s.usedBytes += newBytes
	}
	for s.usedBytes > s.maxBytes && s.lru.Len() > 1 {
		back := s.lru.Back()
		if back == nil {
			break
		}
		ev := back.Value.(*cacheEntry)
		if ev.key == e.key {
			break
		}
		s.lru.Remove(back)
		delete(s.entries, ev.key)
		s.usedBytes -= ev.bytes
	}
}

func (s *Store) dropEntry(key cacheKey) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if e, ok := s.entries[key]; ok {
		s.lru.Remove(e.elem)
		delete(s.entries, key)
		s.usedBytes -= e.bytes
	}
}

func entrySize(bars []provider.Bar) int64 {
	return int64(len(bars))*int64(unsafe.Sizeof(provider.Bar{})) + 128
}
