package indicators

import (
	"context"
	"sync"

	"candle/market"
	"candle/pine"
)

// places are how many scripts run at once. One place is kept for alerts, and
// a script that waits for the bars it asked for gives its place to others:
// with a source that does not answer, a few such scripts would hold up every
// other for as long as they may wait.
type places struct {
	all  chan struct{}
	rest chan struct{} // those of all that are not for alerts only
	away chan struct{} // scripts that gave theirs up while they wait
}

// maxAway bounds the scripts that hold memory without a place.
const maxAway = 8

func newPlaces(n int) places {
	return places{all: make(chan struct{}, n), rest: make(chan struct{}, max(n-1, 1)), away: make(chan struct{}, maxAway)}
}

type forAlert struct{}

// ForAlert marks the runs under ctx as an alert's: they do not wait for the
// scripts of charts.
func ForAlert(ctx context.Context) context.Context { return context.WithValue(ctx, forAlert{}, true) }

func isForAlert(ctx context.Context) bool { return ctx.Value(forAlert{}) != nil }

// A turn is the place of one run.
type turn struct {
	p     *places
	ctx   context.Context
	alert bool

	mu      sync.Mutex
	held    bool
	away    bool
	fetches int
}

// take waits for a place, until ctx ends.
func (p *places) take(ctx context.Context) (*turn, error) {
	t := &turn{p: p, ctx: ctx, alert: isForAlert(ctx)}
	return t, t.take()
}

func (t *turn) take() error {
	if !t.alert {
		select {
		case t.p.rest <- struct{}{}:
		case <-t.ctx.Done():
			return t.ctx.Err()
		}
	}
	select {
	case t.p.all <- struct{}{}:
		t.held = true
		return nil
	case <-t.ctx.Done():
		if !t.alert {
			<-t.p.rest
		}
		return t.ctx.Err()
	}
}

func (t *turn) give() {
	if !t.held {
		return
	}
	t.held = false
	<-t.p.all
	if !t.alert {
		<-t.p.rest
	}
}

// done ends the run.
func (t *turn) done() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.give()
}

// fetch calls f, which waits for data, without the place where that is
// possible. Once ctx has ended the run does not get it back: it is over.
func (t *turn) fetch(f func()) {
	t.mu.Lock()
	if t.fetches++; t.fetches == 1 && t.held {
		select {
		case t.p.away <- struct{}{}:
			t.away = true
			t.give()
		default:
		}
	}
	t.mu.Unlock()
	defer func() {
		t.mu.Lock()
		defer t.mu.Unlock()
		if t.fetches--; t.fetches == 0 && t.away {
			_ = t.take()
			t.away = false
			<-t.p.away
		}
	}()
	f()
}

// turnData is Data fetched without the place of the run.
type turnData struct {
	pine.Data
	t *turn
}

func (d turnData) Bars(ctx context.Context, symbol, interval string, from, to int64, opt pine.BarOptions) (list []market.Bar, info pine.SymbolInfo, err error) {
	d.t.fetch(func() { list, info, err = d.Data.Bars(ctx, symbol, interval, from, to, opt) })
	return list, info, err
}

func (d turnData) Values(ctx context.Context, q pine.ValueQuery) (list []pine.Value, err error) {
	d.t.fetch(func() { list, err = d.Data.Values(ctx, q) })
	return list, err
}
