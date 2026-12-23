package bars

import (
	"context"
	"slices"
	"time"

	"chartwick/internal/provider"
)

const (
	mostBrief = 300 // series, of some 250 bars
	briefBars = 520 // of one
	briefFor  = 30 * time.Minute
)

// A briefRun is a series somebody passed by, as a small chart in a long list.
type briefRun struct {
	bars []provider.Bar
	full bool // there are none before
	at   time.Time
}

// Brief has the newest bars of a series that is only passed by. What the cache
// has is taken from there; the others are kept for half an hour in memory, apart
// from the cache: a long list of small charts must not push out the histories of
// the charts that are really used.
func (s *Store) Brief(ctx context.Context, symbol, interval string, limit int) (Result, error) {
	limit = min(max(limit, 1), briefBars)
	key := cacheKey{symbol: symbol, interval: interval}
	if out, ok := s.briefKept(key, limit); ok {
		return out, nil
	}
	// The turn first, then the series: its chart must not wait for a turn.
	if err := s.turns.take(ctx); err != nil {
		return Result{}, err
	}
	defer s.turns.leave()
	if out, ok := s.briefKept(key, limit); ok { // somebody else asked in the meantime
		s.turns.unused()
		return out, nil
	}
	lk := s.lockKey(key)
	lk.Lock()
	defer lk.Unlock()
	if e := s.loadEntry(key); enough(e, limit) {
		e, err := s.latest(ctx, key, len(e.bars))
		if err != nil {
			return Result{}, err
		}
		return e.upTo(len(e.bars), limit), nil
	}
	now := s.now()
	got, err := s.prov.Klines(ctx, symbol, interval, 0, limit)
	if err != nil {
		return Result{}, err
	}
	got = sortAndDedupe(got)
	run := briefRun{bars: slices.Clone(got[max(len(got)-briefBars, 0):]), full: len(got) < limit, at: now}
	s.keepBrief(key, run)
	return run.last(limit), nil
}

func (r briefRun) last(limit int) Result {
	start := max(len(r.bars)-limit, 0)
	return Result{Bars: slices.Clone(r.bars[start:]), More: start > 0 || !r.full}
}

func enough(e *cacheEntry, limit int) bool {
	return e != nil && len(e.bars) > 0 && (len(e.bars) >= limit || e.atStart)
}

// briefKept is what is at hand and not older than half an hour. No source is asked.
func (s *Store) briefKept(key cacheKey, limit int) (Result, bool) {
	lk := s.lockKey(key)
	lk.Lock()
	defer lk.Unlock()
	now := s.now()
	if e := s.loadEntry(key); enough(e, limit) && now.Sub(e.updatedAt) < briefFor {
		return e.upTo(len(e.bars), limit), true
	}
	s.mu.Lock()
	run, ok := s.brief[key]
	s.mu.Unlock()
	if !ok || now.Sub(run.at) >= briefFor || len(run.bars) < limit && !run.full {
		return Result{}, false
	}
	return run.last(limit), true
}

func (s *Store) keepBrief(key cacheKey, run briefRun) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.brief[key]; !ok && len(s.brief) >= mostBrief {
		var oldest cacheKey
		for k, r := range s.brief {
			if oldest.symbol == "" || r.at.Before(s.brief[oldest].at) {
				oldest = k
			}
		}
		delete(s.brief, oldest)
	}
	s.brief[key] = run
}
