package fetch

import (
	"context"
	"errors"
	"net/http"
	"sync/atomic"
	"time"
)

// ErrElsewhere is what SameHost says: to a check, most likely.
var ErrElsewhere = errors.New("redirect to another host")

// SameHost is a CheckRedirect that stays at the host that was asked.
func SameHost(req *http.Request, via []*http.Request) error {
	if len(via) >= 4 || req.URL.Host != via[0].URL.Host || req.URL.Scheme != via[0].URL.Scheme {
		return ErrElsewhere
	}
	return nil
}

// ErrBusy is for a question too many that would wait for a host.
var ErrBusy = errors.New("too many questions are waiting")

const mostWaiting = 50

// Turns keeps the questions to a host apart. One that is given up while it
// waits takes no time of the others.
type Turns struct {
	turn    chan struct{} // held by the one that goes next
	next    time.Time     // of the holder
	waiting atomic.Int32
}

func NewTurns() *Turns { return &Turns{turn: make(chan struct{}, 1)} }

// Wait returns when it is the caller's turn, pause after the one before.
func (t *Turns) Wait(ctx context.Context, pause time.Duration) error {
	defer t.waiting.Add(-1)
	if t.waiting.Add(1) > mostWaiting {
		return ErrBusy
	}
	select {
	case t.turn <- struct{}{}:
		defer func() { <-t.turn }()
	case <-ctx.Done():
		return ctx.Err()
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	timer := time.NewTimer(time.Until(t.next))
	defer timer.Stop()
	select {
	case <-timer.C:
	case <-ctx.Done():
		return ctx.Err()
	}
	t.next = time.Now().Add(pause)
	return nil
}
