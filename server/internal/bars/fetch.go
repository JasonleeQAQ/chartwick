package bars

import (
	"context"
	"errors"
	"slices"
	"sort"
	"time"

	"chartwick/internal/provider"
)

// A Query asks for bars of a series: the newest, or with To those up to a
// time, or with From those from a time on. Times are Unix ms, 0 for unset,
// and bars opening at them are included.
type Query struct {
	Symbol   string
	Interval string // a provider.Series' Interval
	From, To int64
	Limit    int // with From, of the first bars; otherwise of the last
}

// Result is the answer to a Query.
type Result struct {
	Bars  []provider.Bar // the caller's own, oldest first
	More  bool           // there may be older bars
	Newer bool           // there are newer ones
}

// Get returns up to limit of the newest bars, or of those opening strictly
// before beforeSec (Unix seconds) if it is set, and whether there may be
// older ones.
func (s *Store) Get(ctx context.Context, symbol, interval string, beforeSec int64, limit int) ([]provider.Bar, bool, error) {
	q := Query{Symbol: symbol, Interval: interval, Limit: limit}
	if beforeSec > 0 {
		q.To = beforeSec*1000 - 1
	}
	r, err := s.Fetch(ctx, q)
	return r.Bars, r.More, err
}

// Fetch answers q from memory or disk where it can, and from the source
// where it must.
func (s *Store) Fetch(ctx context.Context, q Query) (Result, error) {
	if q.Limit <= 0 {
		q.Limit = DefaultLimit
	}
	q.Limit = min(q.Limit, MaxLimit)
	key := cacheKey{symbol: q.Symbol, interval: q.Interval}
	lk := s.lockKey(key)
	lk.Lock()
	defer lk.Unlock()

	now := s.now().UnixMilli()
	size := max(provider.IntervalMs(q.Interval), 1000)
	if q.From == 0 && q.To >= now {
		q.To = 0
	}
	if q.To == 0 && q.From == 0 {
		e, err := s.latest(ctx, key, q.Limit)
		if err != nil {
			return Result{}, err
		}
		return e.upTo(len(e.bars), q.Limit), nil
	}

	// Near the newest bars it is the main run that answers, grown if needed.
	main := s.loadEntry(key)
	have := main != nil && len(main.bars) > 0
	var near bool
	switch reach := int64(q.Limit) * size; {
	case !have:
		near = max(q.From, q.To) >= now-reach
	case q.From > 0:
		near = main.bars[0].T <= q.From
	default:
		near = main.bars[0].T-reach <= q.To
	}
	if near {
		if !have || q.To == 0 || q.To >= lastT(main) {
			var err error
			if main, err = s.latest(ctx, key, DefaultLimit); err != nil {
				return Result{}, err
			}
		}
		if len(main.bars) == 0 {
			return Result{}, nil
		}
		if q.From > 0 && main.bars[0].T <= q.From {
			return main.from(q.From, q.To, q.Limit), nil
		}
		if q.From == 0 {
			n := main.count(q.To)
			for range 4 { // the first may only close the gap up to q.To
				if n >= q.Limit || main.atStart {
					break
				}
				if err := s.extend(ctx, main, q.Limit-n); err != nil {
					if n == 0 {
						return Result{}, err
					}
					break
				}
				n = main.count(q.To)
			}
			if n > 0 || main.atStart {
				return main.upTo(n, q.Limit), nil
			}
		}
	}
	if q.From > 0 {
		return s.windowFrom(ctx, key, q, now, size)
	}
	return s.windowTo(ctx, key, q)
}

func lastT(e *cacheEntry) int64 {
	if e == nil || len(e.bars) == 0 {
		return 0
	}
	return e.bars[len(e.bars)-1].T
}

// count is how many of e's bars open at or before t.
func (e *cacheEntry) count(t int64) int {
	return sort.Search(len(e.bars), func(i int) bool { return e.bars[i].T > t })
}

// upTo is the last limit of e's first n bars.
func (e *cacheEntry) upTo(n, limit int) Result {
	start := max(n-limit, 0)
	return Result{
		Bars:  slices.Clone(e.bars[start:n]),
		More:  start > 0 || !e.atStart,
		Newer: n < len(e.bars) || e.key.window,
	}
}

// from is the first limit of e's bars in [from, to], to 0 for no end.
func (e *cacheEntry) from(from, to int64, limit int) Result {
	start, end := e.count(from-1), len(e.bars)
	if to > 0 {
		end = max(e.count(to), start)
	}
	end = min(end, start+limit)
	return Result{
		Bars:  slices.Clone(e.bars[start:end]),
		More:  start > 0 || !e.atStart,
		Newer: end < len(e.bars) || e.key.window,
	}
}

// latest is the main run, brought up to date, with limit bars or all there
// are.
func (s *Store) latest(ctx context.Context, key cacheKey, limit int) (*cacheEntry, error) {
	now := s.now()
	e := s.loadEntry(key)
	if e == nil || len(e.bars) == 0 {
		return s.loadLatest(ctx, key, limit)
	}
	if now.Sub(e.updatedAt) >= refreshTTL(key.interval) || now.Sub(e.fetchedAt) >= recheck {
		last := lastT(e)
		ask := estimateDeltaLimit(key.interval, now.UnixMilli()-last)
		if now.Sub(e.fetchedAt) >= recheck && provider.PaysDividends(key.symbol) {
			ask = max(ask, DefaultLimit) // to see what became of the older ones too
		}
		got, err := s.prov.Klines(ctx, key.symbol, key.interval, 0, ask)
		if err == nil {
			got = sortAndDedupe(got)
			if len(got) >= ask && got[0].T > last { // too far behind to catch up
				return s.loadLatest(ctx, key, limit)
			}
			if rebased(e.bars, got) {
				return s.reload(ctx, e, limit)
			}
			e.bars = mergeBars(e.bars, got)
			e.updatedAt, e.fetchedAt, e.diskAt = now, now, now
			s.putEntry(e, true)
		} else {
			e.fetchedAt = now.Add(5*time.Minute - recheck)
		}
	}
	if len(e.bars) < limit && !e.atStart {
		_ = s.extend(ctx, e, limit-len(e.bars)) // what there is will do
	}
	return e, nil
}

func (s *Store) loadLatest(ctx context.Context, key cacheKey, limit int) (*cacheEntry, error) {
	now := s.now()
	ask := max(limit, DefaultLimit)
	got, err := s.prov.Klines(ctx, key.symbol, key.interval, 0, ask)
	if err != nil {
		return nil, err
	}
	e := &cacheEntry{key: key, bars: sortAndDedupe(got), atStart: len(got) < ask, updatedAt: now, fetchedAt: now, diskAt: now}
	s.putEntry(e, true)
	return e, nil
}

// reload is loadLatest for a series whose older bars have other prices now. Of
// minutes the source has only the last weeks: those from before are kept.
func (s *Store) reload(ctx context.Context, old *cacheEntry, limit int) (*cacheEntry, error) {
	key, before, atStart := old.key, slices.Clone(old.bars), old.atStart
	window := key
	window.window = true
	s.dropEntry(window)
	e, err := s.loadLatest(ctx, key, limit)
	if err != nil || provider.IntervalMs(key.interval) >= 86_400_000 {
		return e, err
	}
	if older := moved(before, e.bars); len(older) > 0 {
		e.bars, e.atStart = mergeBars(older, e.bars), atStart
		s.putEntry(e, true)
	}
	return e, nil
}

// extend loads need or more bars before e's first.
func (s *Store) extend(ctx context.Context, e *cacheEntry, need int) error {
	if len(e.bars) == 0 || len(e.bars) >= maxEntryBars {
		return nil
	}
	need = min(max(need, DefaultLimit), maxEntryBars-len(e.bars))
	got, err := s.prov.Klines(ctx, e.key.symbol, e.key.interval, e.bars[0].T-1, need)
	if err != nil {
		return err
	}
	if len(got) < need {
		e.atStart = true
	}
	e.bars = mergeBars(got, e.bars)
	e.diskAt = s.now()
	s.putEntry(e, true)
	return nil
}

// windowTo answers a query for bars up to a time long before the main run.
func (s *Store) windowTo(ctx context.Context, key cacheKey, q Query) (Result, error) {
	key.window = true
	w := s.loadEntry(key)
	// A window that is full cannot grow: another begins where it ends.
	if w == nil || len(w.bars) == 0 || q.To > w.to || q.To < w.bars[0].T-1 || q.To < w.bars[0].T && len(w.bars) >= maxEntryBars {
		ask := max(q.Limit, DefaultLimit)
		got, err := s.prov.Klines(ctx, key.symbol, key.interval, q.To, ask)
		if err != nil {
			return Result{}, err
		}
		if len(got) == 0 {
			return Result{Newer: true}, nil
		}
		w = &cacheEntry{key: key, bars: sortAndDedupe(got), atStart: len(got) < ask, to: q.To}
		s.putEntry(w, false)
	}
	n := w.count(q.To)
	if n < q.Limit && !w.atStart {
		if err := s.extend(ctx, w, q.Limit-n); err != nil && n == 0 {
			return Result{}, err
		}
		n = w.count(q.To)
	}
	r := w.upTo(n, q.Limit)
	s.joinWindow(w)
	return r, nil
}

// windowFrom answers a query for bars from a time long before the main run.
// Sources only take an end, so it goes forward in steps guessed from how many
// bars the market makes.
func (s *Store) windowFrom(ctx context.Context, key cacheKey, q Query, now, size int64) (Result, error) {
	key.window = true
	w := s.loadEntry(key)
	if w == nil || len(w.bars) == 0 || q.From < w.bars[0].T || q.From > w.to+1 {
		w = &cacheEntry{key: key, to: q.From - 1}
	}
	limitT := now
	if q.To > 0 {
		limitT = min(q.To, now)
	}
	density := provider.Density(key.symbol, key.interval)
	for range 16 {
		need := q.Limit - (len(w.bars) - w.count(q.From-1))
		if need <= 0 || w.to >= limitT {
			break
		}
		step := max(int64(float64(need)*float64(size)/density), 4*size)
		to := min(w.to+step, limitT)
		err := s.fill(ctx, w, to, density, size)
		if errors.Is(err, errCrowded) && density < 1 { // a market that began meanwhile: look less far
			density = min(4*density, 1)
			continue
		}
		if err != nil {
			if len(w.bars) > w.count(q.From-1) {
				break
			}
			return Result{}, err
		}
		// Nothing may trade for days: look further each time.
		density = max(density/2, 0.01)
	}
	r := w.from(q.From, q.To, q.Limit)
	r.Newer = len(r.Bars) > 0 && r.Bars[len(r.Bars)-1].T < lastT(w) || w.to < now
	if len(w.bars) > 0 {
		if w.to >= now-2*size { // the newest bar is still being made
			w.to = min(w.to, lastT(w)-1)
		}
		s.putEntry(w, false)
		s.joinWindow(w)
	}
	return r, nil
}

// errCrowded is more bars than there can be, or than are kept.
var errCrowded = errors.New("the source gave more bars than fit in that time")

// fill adds every bar after w.to up to to, or none: a source whose bars lie too
// close together would keep it reading for ever.
func (s *Store) fill(ctx context.Context, w *cacheEntry, to int64, density float64, size int64) error {
	ask := min(max(int(float64(to-w.to)/float64(size)*density*1.1)+10, 50), 5000)
	var add []provider.Bar
	pages := 2*int((to-w.to)/size)/ask + 4 // the last bar of a day may be a short one
	for end := to; end > w.to; pages-- {
		if pages == 0 || len(add) > maxEntryBars {
			return errCrowded
		}
		got, err := s.prov.Klines(ctx, w.key.symbol, w.key.interval, end, ask)
		if err != nil {
			return err
		}
		got = sortAndDedupe(got)
		if len(got) < ask && len(w.bars) == 0 && (len(got) == 0 || got[0].T > w.to) {
			w.atStart = true
		}
		if len(got) == 0 {
			break
		}
		add = mergeBars(got, add)
		if len(got) < ask {
			break
		}
		if got[0].T > end { // the source took no notice of end
			break
		}
		end = got[0].T - 1
	}
	i := sort.Search(len(add), func(i int) bool { return add[i].T > w.to })
	if i > 0 && len(w.bars) == 0 {
		w.atStart = false
	}
	w.bars = mergeBars(w.bars, add[i:])
	w.to = to
	return nil
}

// joinWindow makes the window part of the main run once they meet.
func (s *Store) joinWindow(w *cacheEntry) {
	key := w.key
	key.window = false
	main := s.loadEntry(key)
	if main == nil || len(main.bars) == 0 || max(w.to+1, lastT(w)) < main.bars[0].T ||
		len(w.bars)+len(main.bars) > maxEntryBars {
		return
	}
	main.bars = mergeBars(w.bars, main.bars)
	main.atStart = w.atStart
	main.diskAt = s.now()
	s.putEntry(main, true)
	s.dropEntry(w.key)
}

// MergeLive folds a live bar update from the WebSocket stream into the cache
// so subsequent HTTP reads see the latest bar immediately. It is false when
// the cached run is too old for the bar to follow on it, or when the source
// may have adjusted the older bars since: then the caller should Get the
// newest bars.
func (s *Store) MergeLive(symbol, interval string, bar provider.Bar, closed bool) bool {
	key := cacheKey{symbol: symbol, interval: interval}
	lk := s.lockKey(key)
	lk.Lock()
	defer lk.Unlock()

	e := s.loadEntry(key)
	if e == nil || len(e.bars) == 0 {
		return true
	}
	now := s.now()
	n := e.count(bar.T)
	isNew := n == 0 || e.bars[n-1].T != bar.T
	if isNew && n < len(e.bars) {
		return true // a bar the source left out of its history
	}
	if isNew && now.Sub(e.updatedAt) > max(time.Minute, time.Duration(provider.IntervalMs(interval))*time.Millisecond) {
		return false
	}
	// In place: readers have copies, and all of this is under the key's lock.
	if isNew {
		if n > 0 && bar.T-e.bars[n-1].T >= dayGap { // stocks are adjusted for a dividend or a split as its day opens
			e.fetchedAt = time.Time{}
		}
		e.bars = append(e.bars, bar)
	} else {
		e.bars[n-1] = bar
	}
	e.updatedAt = now
	// Persist when a bar closes, a new bar opens, or 30s since last disk write.
	flushDisk := closed || isNew || now.Sub(e.diskAt) >= 30*time.Second
	if flushDisk {
		e.diskAt = now
	}
	s.putEntry(e, flushDisk)
	return now.Sub(e.fetchedAt) < recheck
}
