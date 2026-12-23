package server

import (
	"context"
	"net/http"
	"time"
)

// places are how many requests may do something heavy at once.
type places struct {
	free chan struct{}
	wait time.Duration // for one to become free
}

func newPlaces(n int) places { return places{make(chan struct{}, n), 10 * time.Second} }

// take holds a place, which the caller gives back with leave; false when none
// became free in time.
func (p places) take(ctx context.Context) bool {
	select {
	case p.free <- struct{}{}:
		return true
	default:
	}
	t := time.NewTimer(p.wait)
	defer t.Stop()
	select {
	case p.free <- struct{}{}:
		return true
	case <-t.C:
	case <-ctx.Done():
	}
	return false
}

func (p places) leave() { <-p.free }

// heldPlace is the place of a request, which it keeps until it is answered:
// what was decoded lives as long.
type heldPlace struct {
	of   places
	held bool
}

type heldKey struct{}

func (h *heldPlace) take(ctx context.Context) bool {
	h.held = h.held || h.of.take(ctx)
	return h.held
}

func (h *heldPlace) free() {
	if h.held {
		h.of.leave()
		h.held = false
	}
}

// takeBody is false when too many large requests are worked on.
func takeBody(r *http.Request) bool {
	h, ok := r.Context().Value(heldKey{}).(*heldPlace)
	return !ok || h.take(r.Context())
}

const busyMsg = "too much is being worked on, try again in a moment"

// withFile runs h, which reads or writes a whole backup, in one of the places
// for that.
func (s *Server) withFile(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !s.files.take(r.Context()) {
			writeError(w, http.StatusTooManyRequests, busyMsg)
			return
		}
		defer s.files.leave()
		h(w, r)
	}
}
