package indicators

import (
	"sync"
	"time"

	"chartwick/internal/provider"
)

// A settler knows when the newest bar of a series is complete: as long after
// its end as the source its bars come from now may take for its last prices. A
// source may take over from another while a bar goes on: then the later of the
// two counts, and a bar once complete stays so.
type settler struct {
	late func(symbol, interval string) provider.Lateness

	mu   sync.Mutex
	bars map[seriesName]newestBar
}

type seriesName struct{ symbol, interval string }

// A newestBar is known by its end: sources disagree on where a day begins.
type newestBar struct {
	end, late int64
	over      bool
}

const (
	latest      = int64(time.Hour / time.Millisecond) // no source is later than that
	mostSettled = 1000                                // series remembered; those of bars long over go first
)

func newSettler(late func(symbol, interval string) provider.Lateness) *settler {
	if late == nil {
		late = func(symbol, interval string) provider.Lateness { return provider.LatenessOf(nil, symbol, interval) }
	}
	return &settler{late: late, bars: map[seriesName]newestBar{}}
}

// look is when the bar of a series that ends at end is complete, and whether
// it is at now, all in Unix ms. rest is what it takes at the least beside the
// delay of the source.
func (s *settler) look(symbol, interval string, end, rest, now int64) (due int64, over bool) {
	if now < end {
		return end + s.ask(symbol, interval, rest), false
	}
	if now >= end+latest {
		return end + rest, true
	}
	late := s.ask(symbol, interval, rest) // before the lock: the provider has locks of its own
	name := seriesName{symbol, interval}
	s.mu.Lock()
	defer s.mu.Unlock()
	b, known := s.bars[name]
	switch {
	case !known || b.end < end:
		b = newestBar{end: end, late: late}
	case b.end > end: // newer ones have come
		return end + rest, true
	case b.over:
		return b.end + b.late, true
	default:
		b.late = max(b.late, late)
	}
	due = end + b.late
	b.over = now >= due
	if !known && len(s.bars) >= mostSettled {
		s.tidy(now)
	}
	s.bars[name] = b
	return due, b.over
}

func (s *settler) ask(symbol, interval string, rest int64) int64 {
	l := s.late(symbol, interval)
	return min(max(l.Source.Milliseconds(), 0)+max(l.Most.Milliseconds(), rest), latest)
}

func (s *settler) tidy(now int64) {
	for name, b := range s.bars {
		if now >= b.end+latest || len(s.bars) >= 2*mostSettled {
			delete(s.bars, name)
		}
	}
}

// rest is how long after the end of a bar its last prices are in, beside the
// lateness of the source: a minute for a day that ends with a close.
func rest(symbol, interval string) int64 {
	size, _ := provider.SplitInterval(interval)
	if provider.IntervalMs(size) < dayMs {
		return 0
	}
	if info := symbolInfo(symbol, interval); info.Hours+info.Trades == "" {
		return 0
	}
	return 60_000
}

// Final is when a bar of a series that ends at end does not change any more
// though the next has begun, in Unix ms.
func (e *Engine) Final(symbol, interval string, end int64) int64 {
	return end + e.settler.late(symbol, interval).Least.Milliseconds()
}

// Settled is when the bar of a series that ends at end is complete with its
// last prices, and whether it is at now, all in Unix ms. One whose next has
// begun may be so sooner: see Final.
func (e *Engine) Settled(symbol, interval string, end, now int64) (due int64, over bool) {
	return e.settler.look(symbol, interval, end, rest(symbol, interval), now)
}
