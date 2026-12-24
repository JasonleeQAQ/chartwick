package bars

import (
	"cmp"
	"context"
	"errors"
	"log"
	"slices"
	"time"

	venues "candle/market"
	"chartwick/internal/provider"
)

// The free sources have the bars of a minute for a few days only, and none of
// them again later. So one series of minutes of each such symbol is kept for
// good: Collect fetches what is new once a day, and all other sizes that end
// at the first bar of the source go on with bars put together from it.

// lookAgain is how long a series rests that nothing older was found for.
const lookAgain = 10 * time.Minute

// minutesOf is the interval in which a symbol's minutes are kept, "" where the
// source has them all, or where the symbol is worked out from others.
func minutesOf(symbol string) string {
	if !provider.Collected(symbol) {
		return ""
	}
	if slices.Contains(provider.Sessions(symbol), provider.SessionETH) && provider.DefaultSession(symbol) != provider.SessionETH {
		return "1m+" + provider.SessionETH
	}
	return "1m"
}

func (k cacheKey) isMinutes() bool { return !k.window && k.interval == minutesOf(k.symbol) }

// reloadMinutes asks for all the minutes the source has and joins them to those
// kept, which are put at its prices if a split or a dividend has moved them.
// Nothing kept is dropped where the two do not overlap: a hole is noted.
func (s *Store) reloadMinutes(ctx context.Context, e *cacheEntry) (*cacheEntry, error) {
	now := s.now()
	got, err := s.prov.Klines(ctx, e.key.symbol, e.key.interval, 0, PageLimit(e.key.interval))
	if err != nil {
		e.fetchedAt = now.Add(5*time.Minute - recheck)
		return e, nil
	}
	if got = sortAndDedupe(got); len(got) > 0 {
		if got[0].T > lastT(e) || e.solidFrom > lastT(e) {
			e.solidFrom = got[0].T
		}
		older := e.bars
		if rebased(older, got) {
			older = moved(older, got)
		}
		e.bars, e.gotAt = mergeBars(older, got), now
	}
	e.updatedAt, e.fetchedAt = now, now
	s.putEntry(e, true)
	return e, nil
}

// grow adds bars made of the minutes kept to e where the source has none any
// more: before its first, and where e was not asked for in a while. Those of US
// shares that are there get the opens, highs and lows of the minutes. The caller
// holds e's lock.
func (s *Store) grow(e *cacheEntry) {
	size := provider.IntervalMs(e.key.interval)
	more := e.atStart && !provider.SplitsOnly(e.key.interval)
	share := venues.IsUSStock(e.key.symbol)
	if len(e.bars) == 0 || !more && !share || e.key.window || e.key.isMinutes() || size < 60_000 || size >= 86_400_000 ||
		provider.BackAdjusted(e.key.interval) || s.now().Sub(e.grownAt) < lookAgain {
		return
	}
	interval := minutesOf(e.key.symbol)
	if interval == "" {
		return
	}
	key := cacheKey{symbol: e.key.symbol, interval: interval}
	lk := s.lockKey(key)
	if !lk.TryLock() { // being fetched, which can take long: next time
		return
	}
	var src []provider.Bar
	if kept := s.loadEntry(key); kept != nil {
		src = slices.Clone(kept.bars[kept.count(kept.solidFrom-1):])
	}
	lk.Unlock()
	e.grownAt = s.now()
	made := madeOf(src, e, size)
	changed := share && keepTrades(e.bars, made)
	if more {
		if grown := grownFrom(made, e); len(grown) > len(e.bars) {
			e.bars, changed = grown, true
		}
	}
	if changed {
		s.putEntry(e, true)
	}
}

// MinutesFrom is when the minutes kept of a symbol begin, those with none
// missing since, 0 without any.
func (s *Store) MinutesFrom(symbol string) int64 {
	interval := minutesOf(symbol)
	if interval == "" {
		return 0
	}
	key := cacheKey{symbol: symbol, interval: interval}
	lk := s.lockKey(key)
	lk.Lock()
	defer lk.Unlock()
	e := s.loadEntry(key)
	if e == nil || len(e.bars) == 0 {
		return 0
	}
	return max(e.bars[0].T, e.solidFrom)
}

// madeOf are bars of e's size and session made of minutes, all but one that may
// not be over and one whose first minutes are missing.
func madeOf(src []provider.Bar, e *cacheEntry, size int64) []provider.Bar {
	_, session := provider.SplitInterval(e.key.interval)
	switch stock := venues.IsUSStock(e.key.symbol); {
	case stock && session != provider.SessionETH:
		src = slices.DeleteFunc(src, func(b provider.Bar) bool {
			open, closes, ok := venues.USSessionOf(b.T)
			return !ok || b.T < open || b.T >= closes
		})
	case !stock && session == provider.SessionRTH:
		src = slices.DeleteFunc(src, func(b provider.Bar) bool { return !venues.InRTH(b.T) })
	}
	start := provider.DayStart(e.key.symbol, e.key.interval)
	if len(src) == 0 || start == nil {
		return nil
	}
	first := src[0].T
	made := provider.GroupBars(src, size, start)
	if made[0].T < first { // the first of its minutes are missing
		made = made[1:]
	}
	for len(made) > 0 && made[len(made)-1].T >= lastT(e) { // it may not be over
		made = made[:len(made)-1]
	}
	return made
}

// grownFrom are e's bars with those made of minutes, nil if the two do not
// meet: what lies between would be missing unseen otherwise.
func grownFrom(made []provider.Bar, e *cacheEntry) []provider.Bar {
	if movedBy(made, e.bars).bars < 2 {
		return nil
	}
	if _, ok := slices.BinarySearchFunc(made, e.bars[0].T, func(b provider.Bar, t int64) int { return cmp.Compare(b.T, t) }); !ok && made[0].T < e.bars[0].T {
		return nil
	}
	if rebased(made, e.bars) { // a split or a dividend since
		made = moved(made, e.bars)
	}
	return mergeBars(made, e.bars)
}

// A Collector keeps the minutes of the watchlists' symbols up to date.
type Collector struct {
	Store   *Store
	Symbols func() []string
	Pause   time.Duration // between two symbols
	Now     func() time.Time
}

var newYork = func() *time.Location {
	if l, err := time.LoadLocation("America/New_York"); err == nil {
		return l
	}
	return time.UTC
}()

const (
	collectTries = 3 // for one symbol, each time it is due
	collectEvery = 30 * time.Minute
)

// Run looks every half hour which symbols are due, until ctx is done.
func (c *Collector) Run(ctx context.Context) {
	tries := map[string]int{}
	var last time.Time
	for {
		if due := collectDue(c.Now(), false); !due.Equal(last) {
			clear(tries)
			last = due
		}
		c.round(ctx, tries)
		select {
		case <-ctx.Done():
			return
		case <-time.After(collectEvery):
		}
	}
}

// round fetches the minutes of every symbol that is due, one after the other.
func (c *Collector) round(ctx context.Context, tries map[string]int) (asked int) {
	failed := 0
	defer func() {
		if asked > 0 {
			log.Printf("minutes collected symbols=%d failed=%d", asked-failed, failed)
		}
	}()
	for _, symbol := range c.Symbols() {
		if minutesOf(symbol) == "" {
			continue
		}
		if key := (cacheKey{symbol: symbol, interval: minutesOf(symbol)}); c.Store.minutes != c.Store.cached && !c.Store.minutes.takes(fileName(key), func() bool { return true }) {
			continue // there is no room for more symbols
		}
		in, _ := venues.InstrumentOf(symbol)
		always := provider.Density(symbol, "1m") > 0.5 && !in.FX // what is missed today is gone tomorrow; of currencies the backup sources have no minutes
		due := collectDue(c.Now(), always)
		id := symbol + due.Format(time.RFC3339)
		if tries[id] >= collectTries && !always || !c.Store.minutesAt(symbol).Before(due) {
			continue
		}
		tries[id]++
		asked++
		one, cancel := context.WithTimeout(ctx, time.Minute)
		begun := time.Now()
		err := c.Store.collect(one, symbol)
		cancel()
		if err == nil && c.Store.minutesAt(symbol).Before(due) {
			err = errors.New("no answer") // what was there before stays
		}
		if err != nil {
			failed++
			log.Printf("warn minutes of %s: %v after %s", symbol, err, time.Since(begun).Round(time.Millisecond))
		}
		select {
		case <-ctx.Done():
			return asked
		case <-time.After(c.Pause):
		}
	}
	return asked
}

// collectDue is when minutes were last to be fetched: at 20:15 in New York on
// weekdays, after the late trading, and for markets open day and night at
// 8:15 too, as a source may give less than a day of theirs.
func collectDue(now time.Time, twice bool) time.Time {
	t := now.In(newYork)
	for back := range 5 {
		d := t.AddDate(0, 0, -back)
		if d.Weekday() == time.Saturday || d.Weekday() == time.Sunday {
			continue
		}
		for _, hour := range []int{20, 8} {
			due := time.Date(d.Year(), d.Month(), d.Day(), hour, 15, 0, 0, d.Location())
			if !due.After(t) && (hour == 20 || twice) {
				return due
			}
		}
	}
	return time.Time{}
}

// minutesAt is when the source last gave the minutes of a symbol, zero while
// they are among the other bars only, as after a chart of an earlier version.
func (s *Store) minutesAt(symbol string) time.Time {
	key := cacheKey{symbol: symbol, interval: minutesOf(symbol)}
	if s.minutes != s.cached && !s.minutes.has(fileName(key)) {
		return time.Time{}
	}
	lk := s.lockKey(key)
	lk.Lock()
	defer lk.Unlock()
	if e := s.loadEntry(key); e != nil {
		return e.gotAt
	}
	return time.Time{}
}

// collect asks the source for the minutes of a symbol since the last it has.
func (s *Store) collect(ctx context.Context, symbol string) error {
	key := cacheKey{symbol: symbol, interval: minutesOf(symbol)}
	lk := s.lockKey(key)
	lk.Lock()
	defer lk.Unlock()
	if e := s.loadEntry(key); e != nil && len(e.bars) > 0 {
		if s.minutes != s.cached && !s.minutes.has(fileName(key)) {
			_, err := s.reloadMinutes(ctx, e)
			return err
		}
		e.updatedAt = time.Time{}
	}
	_, err := s.latest(ctx, key, PageLimit(key.interval)) // all the source has
	return err
}
