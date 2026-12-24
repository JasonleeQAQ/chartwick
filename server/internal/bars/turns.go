package bars

import (
	"context"
	"fmt"
	"sync"
	"time"
)

const (
	turnPause  = 300 * time.Millisecond // after each question
	turnMinute = time.Minute
	turnMost   = 40 // in a minute
	turnWait   = time.Second
)

// A LaterError says that the source has been asked enough for small charts.
type LaterError struct{ After time.Duration }

func (e *LaterError) Error() string {
	return fmt.Sprintf("the source is asked slowly for small charts, again in %s", e.After.Round(100*time.Millisecond))
}

// turns let the questions for small charts to the source one at a time, for all
// pages and devices together: too many, and it refuses the charts and the alerts
// as well. The time is the real one, not the store's, which a test may stop.
type turns struct {
	place chan struct{} // holds one while somebody asks

	mu    sync.Mutex
	asked []time.Time // of the last minute, oldest first
	free  time.Time   // the end of the pause after the last question
}

func newTurns() *turns { return &turns{place: make(chan struct{}, 1)} }

// take waits for a turn a second at most; a longer wait is a LaterError.
func (t *turns) take(ctx context.Context) error {
	until := time.Now().Add(turnWait)
	timer := time.NewTimer(turnWait)
	defer timer.Stop()
	select {
	case t.place <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return &LaterError{turnWait}
	}
	now := time.Now()
	at := t.next(now)
	if at.After(until) {
		<-t.place
		return &LaterError{at.Sub(now)}
	}
	if at.After(now) {
		select {
		case <-ctx.Done():
			<-t.place
			return ctx.Err()
		case <-time.After(at.Sub(now)):
		}
	}
	t.mu.Lock()
	t.asked = append(t.asked, time.Now())
	t.mu.Unlock()
	return nil
}

// next is when the source may be asked again.
func (t *turns) next(now time.Time) time.Time {
	t.mu.Lock()
	defer t.mu.Unlock()
	for len(t.asked) > 0 && now.Sub(t.asked[0]) >= turnMinute {
		t.asked = t.asked[1:]
	}
	at := t.free
	if n := len(t.asked); n >= turnMost {
		if full := t.asked[n-turnMost].Add(turnMinute); full.After(at) {
			at = full
		}
	}
	return at
}

// unused gives the turn back that is held: nobody was asked.
func (t *turns) unused() {
	t.mu.Lock()
	t.asked = t.asked[:len(t.asked)-1]
	t.mu.Unlock()
}

func (t *turns) leave() {
	t.mu.Lock()
	t.free = time.Now().Add(turnPause)
	t.mu.Unlock()
	<-t.place
}
