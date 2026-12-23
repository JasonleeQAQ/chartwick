// Package bars caches market candles on disk (compact binary) and in an
// in-memory LRU, serves columnar JSON responses, refreshes incrementally, and
// loads older history on scroll and around a date.
package bars

import (
	"container/list"
	"fmt"
	"os"
	"slices"
	"strings"
	"sync"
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
	fileMagic           = "OBAR"
	fileVersion         = 2
	headerSize          = 20
	barRecordSize       = 48
)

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
	diskAt    time.Time
	bytes     int64
	elem      *list.Element
}

// Config configures the bar store.
type Config struct {
	Dir          string
	MaxBytes     int64
	MaxDiskFiles int
	Now          func() time.Time
}

// Store provides cached access to OHLCV bars backed by a Provider and disk.
type Store struct {
	prov         provider.Provider
	dir          string
	maxBytes     int64
	maxDiskFiles int
	now          func() time.Time

	mu        sync.Mutex
	entries   map[cacheKey]*cacheEntry
	lru       *list.List
	usedBytes int64
	keyLocks  map[cacheKey]*sync.Mutex
	diskFiles map[string]struct{}
}

// NewStore creates a Store backed by prov and persisting under cfg.Dir.
func NewStore(prov provider.Provider, cfg Config) (*Store, error) {
	diskFiles := map[string]struct{}{}
	if cfg.Dir != "" {
		if err := os.MkdirAll(cfg.Dir, 0o700); err != nil {
			return nil, fmt.Errorf("bars cache mkdir: %w", err)
		}
		if ents, err := os.ReadDir(cfg.Dir); err == nil {
			for _, ent := range ents {
				if !ent.IsDir() && strings.HasSuffix(ent.Name(), ".bin") {
					diskFiles[ent.Name()] = struct{}{}
				}
			}
		}
	}
	maxB := cfg.MaxBytes
	if maxB <= 0 {
		maxB = DefaultMaxBytes
	}
	maxDF := cfg.MaxDiskFiles
	if maxDF <= 0 {
		maxDF = DefaultMaxDiskFiles
	}
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	return &Store{
		prov:         prov,
		dir:          cfg.Dir,
		maxBytes:     maxB,
		maxDiskFiles: maxDF,
		now:          nowFn,
		entries:      map[cacheKey]*cacheEntry{},
		lru:          list.New(),
		keyLocks:     map[cacheKey]*sync.Mutex{},
		diskFiles:    diskFiles,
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
	e, err := readDiskFile(s.diskPath(key), key)
	if err != nil {
		return nil
	}
	s.putEntry(e, false)
	return e
}

func (s *Store) putEntry(e *cacheEntry, writeDisk bool) {
	if drop := len(e.bars) - maxEntryBars; drop > 0 {
		e.bars = slices.Clone(e.bars[drop:])
		e.atStart = false
	}
	if writeDisk && s.dir != "" && !e.key.window {
		_ = s.writeDisk(e.key, e)
	}
	newBytes := entrySize(e.bars)

	s.mu.Lock()
	defer s.mu.Unlock()
	if existing, ok := s.entries[e.key]; ok {
		s.usedBytes -= existing.bytes
		existing.bars = e.bars
		existing.atStart = e.atStart
		existing.to = e.to
		existing.updatedAt = e.updatedAt
		existing.fetchedAt = e.fetchedAt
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
