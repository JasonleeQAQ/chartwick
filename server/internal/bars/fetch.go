package bars

import (
	"context"
	"errors"
	"slices"
	"sort"
	"time"

	venues "candle/market"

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
	r, err := s.fetch(ctx, q)
	if err == nil && provider.TellsBought(q.Symbol) {
		s.fillBought(ctx, q, r.Bars)
	}
	return r, err
}

func (s *Store) fetch(ctx context.Context, q Query) (Result, error) {
	if q.Limit <= 0 {
		q.Limit = DefaultLimit
	}
	q.Limit = min(q.Limit, MaxLimit)
	key := cacheKey{symbol: q.Symbol, interval: q.Interval}
	lk := s.lockKey(key)
	lk.Lock()
	defer lk.Unlock()

	page := PageLimit(q.Interval)
	if q.Limit > page {
		q.Limit = min(q.Limit, s.kept(key, q)+page)
	}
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
	switch reach := int64(min(q.Limit, page)) * size; {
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
			main.hold()
			tries := 4 // the first may only close the gap up to q.To
			if ofSeconds(q.Interval) {
				tries = 1
			}
			for range tries {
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

// kept is how many bars for q are there without asking the source.
func (s *Store) kept(key cacheKey, q Query) int {
	for _, window := range []bool{false, true} {
		key.window = window
		e := s.loadEntry(key)
		if e == nil || len(e.bars) == 0 {
			continue
		}
		switch {
		case q.From > 0:
			if e.bars[0].T <= q.From && (!window || q.From <= e.to+1) {
				return len(e.bars) - e.count(q.From-1)
			}
		case q.To == 0:
			return len(e.bars)
		case !window || q.To <= e.to:
			if n := e.count(q.To); n > 0 {
				return n
			}
		}
	}
	return 0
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
	e.hold()
	if now.Sub(e.updatedAt) >= refreshTTL(key.interval) || now.Sub(e.fetchedAt) >= recheck {
		last := lastT(e)
		page := PageLimit(key.interval)
		ask := estimateDeltaLimit(key.interval, now.UnixMilli()-last)
		if ask > page && !key.isMinutes() { // too far behind to catch up
			if newer, err := s.loadLatest(ctx, key, limit); err == nil {
				return newer, nil
			}
			e.fetchedAt = now.Add(5*time.Minute - recheck)
			return e, nil
		}
		if now.Sub(e.fetchedAt) >= recheck && (provider.PaysDividends(key.symbol) || provider.BackAdjusted(key.interval)) {
			ask = max(ask, DefaultLimit) // to see what became of the older ones too
		}
		if !e.inShares && venues.IsUSStock(key.symbol) && !key.isMinutes() {
			ask = page // an older file: a split among them shows in the oldest
		}
		got, err := s.prov.Klines(ctx, key.symbol, key.interval, 0, min(ask, page))
		if err == nil {
			got = sortAndDedupe(got)
			// Not of days: theirs are the source's own, and what it corrects the next
			// morning is right. Nor those of an older file.
			if e.inShares && venues.IsUSStock(key.symbol) && provider.IntervalMs(key.interval) < 86_400_000 {
				keepTrades(got, e.bars)
			}
			s.keepSeen(key, got, e.bars, e.over(), e.updatedAt)
			if key.interval == "1d" && provider.Rolled(key.symbol) {
				keepOpens(got, e.bars)
			}
			if len(got) >= ask && got[0].T > last && !key.isMinutes() { // too far behind to catch up
				return s.loadLatest(ctx, key, limit)
			}
			if rebased(e.bars, got) {
				return s.reload(ctx, e, limit)
			}
			if key.isMinutes() && len(got) > 0 && got[0].T > last { // it may reach back further
				return s.reloadMinutes(ctx, e)
			}
			e.bars = mergeBars(withoutLeftOut(e.bars, got, key.interval), got)
			e.updatedAt, e.fetchedAt, e.inShares = now, now, true
			if len(got) > 0 {
				e.gotAt = now
			}
			s.putEntry(e, e.mayWrite(now))
		} else {
			e.fetchedAt = now.Add(5*time.Minute - recheck)
		}
		if ofSeconds(key.interval) {
			limit = min(limit, len(e.bars)+page-ask)
		}
	}
	if len(e.bars) < limit && !e.atStart {
		_ = s.extend(ctx, e, limit-len(e.bars)) // what there is will do
	}
	s.grow(e)
	return e, nil
}

func (s *Store) loadLatest(ctx context.Context, key cacheKey, limit int) (*cacheEntry, error) {
	now := s.now()
	ask := min(max(limit, DefaultLimit), PageLimit(key.interval))
	got, err := s.prov.Klines(ctx, key.symbol, key.interval, 0, ask)
	if err != nil {
		return nil, err
	}
	e := &cacheEntry{key: key, bars: sortAndDedupe(got), atStart: len(got) < ask, inShares: true, ungrown: true, updatedAt: now, fetchedAt: now, diskAt: now}
	if len(got) > 0 {
		e.gotAt = now
	}
	s.putEntry(e, true)
	s.grow(e)
	return e, nil
}

// reload is loadLatest for a series whose older bars have other prices now. Of
// minutes the source has only the last weeks: those from before are kept.
func (s *Store) reload(ctx context.Context, old *cacheEntry, limit int) (*cacheEntry, error) {
	key, before, over, asked, atStart, right := old.key, slices.Clone(old.bars), old.over(), old.updatedAt, old.atStart, old.inShares && venues.IsUSStock(old.key.symbol)
	if key.isMinutes() {
		return s.reloadMinutes(ctx, old)
	}
	window := key
	window.window = true
	s.dropEntry(window)
	e, err := s.loadLatest(ctx, key, limit)
	if err != nil || provider.IntervalMs(key.interval) >= 86_400_000 {
		return e, err
	}
	changed := right && keepTrades(e.bars, before) || s.keepSeen(key, e.bars, before, over, asked)
	if older := moved(key.symbol, before, e.bars); len(older) > 0 {
		e.bars, e.atStart, changed = mergeBars(older, e.bars), atStart, true
	}
	if changed {
		s.putEntry(e, true)
	}
	return e, nil
}

// extend loads need or more bars before e's first.
func (s *Store) extend(ctx context.Context, e *cacheEntry, need int) error {
	if len(e.bars) == 0 || len(e.bars) >= maxEntryBars {
		return nil
	}
	need = min(max(need, DefaultLimit), maxEntryBars-len(e.bars), PageLimit(e.key.interval))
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
	s.grow(e)
	return nil
}

// windowTo answers a query for bars up to a time long before the main run.
func (s *Store) windowTo(ctx context.Context, key cacheKey, q Query) (Result, error) {
	key.window = true
	w := s.loadEntry(key)
	// A window that is full cannot grow: another begins where it ends.
	if w == nil || len(w.bars) == 0 || q.To > w.to || q.To < w.bars[0].T-1 || q.To < w.bars[0].T && len(w.bars) >= maxEntryBars {
		ask := min(max(q.Limit, DefaultLimit), PageLimit(key.interval))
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
	page := PageLimit(key.interval)
	from := len(w.bars)
	for range 16 {
		need := min(q.Limit-(len(w.bars)-w.count(q.From-1)), page)
		if need <= 0 || w.to >= limitT || ofSeconds(key.interval) && len(w.bars)-from >= page/2 {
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
		// Nothing may trade for days: look further each time. Not so for bars of
		// seconds: all of those up to there would have to be read.
		if !ofSeconds(key.interval) {
			density = max(density/2, 0.01)
		}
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
	ask := min(max(int(float64(to-w.to)/float64(size)*density*1.1)+10, 50), 5000, PageLimit(w.key.interval))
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
func (s *Store) MergeLive(symbol, interval string, bar provider.Bar) bool {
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
	s.putEntry(e, e.mayWrite(now))
	return now.Sub(e.fetchedAt) < recheck
}
