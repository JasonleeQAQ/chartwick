package portfolio

import (
	"context"
	"errors"
	"maps"
	"slices"
	"sync"
	"time"
)

const (
	loadFor = 90 * time.Second // one symbol
	atOnce  = 3
	// lingers is how long a price is still wanted after the last question for
	// it had to be answered without: the page asks again within seconds.
	lingers = 15 * time.Second
	// A portfolio of many symbols is asked for less often, so that all of them
	// together stay below thirty questions a minute.
	freshFor  = 50 * time.Second // the store of the bars has them for longer
	freshEach = 2 * time.Second
	eventsFor = 10 * time.Minute // their store asks twice a day
	failedFor = 5 * time.Minute
	// After this long closes are due though nobody traded: a source puts right
	// what it had wrong.
	mostAge = 6 * time.Hour
	// One portfolio needs up to two of each symbol and a dozen more.
	mostQueued = 2*MaxSymbols + 50
	mostKept   = mostQueued
)

type want struct {
	what   string // "closes", "total", "events", "older"
	symbol string
}

type entry struct {
	want
	done   chan struct{}
	closes Closes
	events Events
	older  map[string]Closes
	err    error
	from   int       // the first day it was asked for
	at     time.Time // when it came, zero while it is on its way
	prev   *entry    // what there was before, until this one is here

	waiting int                // questions that wait for it
	till    time.Time          // without any it is wanted until then
	cancel  context.CancelFunc // while its source is asked
}

func (e *entry) ready() bool { return !e.at.IsZero() }

var errDropped = errors.New("nobody waits for it any more")

// loader reads what reports need, a few at a time and one after the other. It
// goes on for a moment when nobody waits any more, as the next question comes
// soon, and leaves out what nobody came back for.
type loader struct {
	src  Source
	now  func() time.Time
	ctx  context.Context
	stop context.CancelFunc
	work sync.WaitGroup

	mu    sync.Mutex
	got   map[want]*entry
	queue []*entry
	busy  int
}

func newLoader(src Source) *loader {
	ctx, stop := context.WithCancel(context.Background())
	return &loader{src: src, now: time.Now, ctx: ctx, stop: stop, got: map[want]*entry{}}
}

// close ends all loading.
func (l *loader) close() {
	l.mu.Lock()
	l.stop()
	l.mu.Unlock()
	l.work.Wait()
}

// due is whether e has to be read again when n things are asked for at once.
func (l *loader) due(e *entry, now time.Time, n int) bool {
	age := now.Sub(e.at)
	switch {
	case e.err != nil:
		return age > failedFor
	case e.what == "events":
		return age > eventsFor
	case e.what == "older":
		return age > 24*time.Hour
	case age <= max(freshFor, time.Duration(n)*freshEach):
		return false
	}
	return age > mostAge || l.src.Traded == nil || l.src.Traded(e.symbol, e.at, now)
}

// need waits for all of list until ctx ends and gives what there is, prices
// from some days before the day from on.
func (l *loader) need(ctx context.Context, list []want, from int) map[want]answer {
	l.mu.Lock()
	now := l.now()
	l.sweep(now)
	l.forget(list)
	waits := make([]*entry, 0, len(list))
	for _, w := range list {
		e := l.got[w]
		if e == nil || e.from > from || e.ready() && l.due(e, now, len(list)) {
			if len(l.queue) >= mostQueued || l.ctx.Err() != nil {
				continue // it is told as pending, and the page asks again
			}
			next := &entry{want: w, done: make(chan struct{}), from: from}
			if e != nil && e.from <= from {
				next.prev = e.last()
			}
			l.got[w], e = next, next
			l.queue = append(l.queue, e)
		}
		e.waiting++
		waits = append(waits, e)
	}
	for n := len(l.queue); n > 0 && l.busy < atOnce; n-- {
		l.busy++
		l.work.Go(l.run)
	}
	l.mu.Unlock()
	for _, e := range waits {
		select {
		case <-e.done:
		case <-ctx.Done():
		}
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.left(waits, errors.Is(ctx.Err(), context.Canceled))
	out := make(map[want]answer, len(list))
	for _, e := range waits {
		// What came before is better than nothing: its last day is told with it.
		if have := e.last(); have != nil || e.ready() {
			out[e.want] = answer{have, e.ready() && e.err != nil}
		}
	}
	return out
}

// answer is the newest there is of something, nil for nothing, and whether its
// source has failed since.
type answer struct {
	*entry
	failed bool
}

// last is the newest that came, nil for none.
func (e *entry) last() *entry {
	switch {
	case e.ready() && e.err == nil:
		e.prev = nil
		return e
	case e.prev != nil:
		return e.prev
	}
	return nil
}

// left is called when a question has been answered. One that was given up
// takes with it what only it was waiting for.
func (l *loader) left(waits []*entry, gone bool) {
	now := l.now()
	for _, e := range waits {
		if e.waiting--; e.waiting > 0 || e.ready() {
			continue
		}
		if e.till = now.Add(lingers); e.cancel != nil {
			time.AfterFunc(lingers, func() {
				l.mu.Lock()
				defer l.mu.Unlock()
				if e.waiting == 0 && !e.ready() && e.cancel != nil && !l.now().Before(e.till) {
					e.cancel()
				}
			})
		} else if gone {
			e.till = now
		}
	}
	if gone {
		l.sweep(now)
	}
}

// sweep takes out of the queue what nobody wants any more.
func (l *loader) sweep(now time.Time) {
	l.queue = slices.DeleteFunc(l.queue, func(e *entry) bool { return l.dropped(e, now) })
}

// dropped ends an entry of the queue when nobody wants it any more.
func (l *loader) dropped(e *entry, now time.Time) bool {
	if e.waiting > 0 || now.Before(e.till) {
		return false
	}
	l.end(e, errDropped)
	return true
}

// end lets go of an entry that did not come, and puts back what was before.
func (l *loader) end(e *entry, err error) {
	if l.got[e.want] == e {
		if e.prev != nil {
			l.got[e.want] = e.prev
		} else {
			delete(l.got, e.want)
		}
	}
	e.err = err
	close(e.done)
}

// run reads what is in the queue until it is empty.
func (l *loader) run() {
	for {
		l.mu.Lock()
		now := l.now()
		var e *entry
		for e == nil && len(l.queue) > 0 {
			e, l.queue = l.queue[0], l.queue[1:]
			if l.ctx.Err() != nil {
				l.end(e, l.ctx.Err())
				e = nil
			} else if l.dropped(e, now) {
				e = nil
			}
		}
		if e == nil {
			l.busy--
			l.mu.Unlock()
			return
		}
		ctx, cancel := context.WithTimeout(l.ctx, loadFor)
		e.cancel = cancel
		l.mu.Unlock()
		l.load(ctx, e)
		cancel()
	}
}

func (l *loader) load(ctx context.Context, e *entry) {
	var closes Closes
	var events Events
	var older map[string]Closes
	var err error
	switch e.what {
	case "events":
		events = l.src.Events(ctx, e.symbol)
	case "older":
		older, err = l.src.Older(ctx, slices.Sorted(maps.Keys(pairs)))
	default:
		closes, err = l.src.Closes(ctx, e.symbol, e.what == "total")
		closes = closes.since(e.from - 2*staleAfter)
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	e.cancel = nil
	if errors.Is(ctx.Err(), context.Canceled) {
		l.end(e, errDropped) // given up, which says nothing about the source
		return
	}
	e.closes, e.events, e.older, e.err, e.at = closes, events, older, err, l.now()
	if err == nil {
		e.prev = nil
	}
	close(e.done)
}

// forget makes room: the oldest go first, none that is on its way or asked for.
func (l *loader) forget(asked []want) {
	if len(l.got)+len(asked) <= mostKept {
		return
	}
	wanted := make(map[want]bool, len(asked))
	for _, w := range asked {
		wanted[w] = true
	}
	var list []*entry
	for w, e := range l.got {
		if e.ready() && !wanted[w] {
			list = append(list, e)
		}
	}
	slices.SortFunc(list, func(a, b *entry) int { return a.at.Compare(b.at) })
	for _, e := range list[:min(len(list), len(l.got)+len(asked)-mostKept)] {
		delete(l.got, e.want)
	}
}
