package fetch

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestHowLongAnOfficeRests(t *testing.T) {
	now := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	in := func(r *Rests, page string) time.Duration { return max(0, r.Until("office", page).Sub(now)) }
	r := &Rests{}
	refused := fmt.Errorf("x: %w", Status(http.StatusBadGateway))
	for _, want := range []time.Duration{1, 2, 4, 8, 16, 24, 24} {
		r.Fail(now, "office", "a", refused)
		if got := in(r, "b"); got != want*time.Hour {
			t.Fatalf("rests %v, want %d h", got, want)
		}
		now = now.Add(want * time.Hour)
	}
	// One good answer between two refusals does not begin it anew.
	r.Worked(now, "office", "a")
	r.Fail(now, "office", "a", refused)
	if got := in(r, "a"); got != 24*time.Hour {
		t.Errorf("rests %v after a good answer", got)
	}
	now = now.Add(49 * time.Hour)
	r.Worked(now, "office", "a")
	r.Fail(now, "office", "a", refused)
	if got := in(r, "a"); got != time.Hour {
		t.Errorf("rests %v after it was well for long", got)
	}
}

func TestOnePageRestsAlone(t *testing.T) {
	now := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	for _, x := range []struct {
		err  error
		long time.Duration
	}{{ErrNotFound, time.Hour}, {Broken("x"), time.Hour}, {Status(http.StatusBadRequest), time.Hour}, {context.DeadlineExceeded, 15 * time.Minute}} {
		r := &Rests{}
		r.Fail(now, "office", "a", fmt.Errorf("x: %w", x.err))
		if got := r.Until("office", "a").Sub(now); got != x.long || !r.Failed("a") || r.Until("office", "b").After(now) {
			t.Errorf("%v: %v", x.err, got)
		}
	}
	for _, err := range []error{Status(403), Status(429), Status(500), Status(503), errors.New("connection refused")} {
		r := &Rests{}
		r.Fail(now, "office", "a", err)
		if !r.Until("office", "b").After(now) {
			t.Errorf("%v: the office does not rest", err)
		}
	}
	// A host that was not asked has not refused.
	waits := &Rests{}
	for range 5 {
		waits.Fail(now, "office", "a", fmt.Errorf("x: %w", ErrResting))
	}
	if got := waits.Until("office", "a").Sub(now); got != 15*time.Minute || waits.Until("office", "b").After(now) {
		t.Errorf("not asked at all: %v", got)
	}
	waits.Fail(now, "office", "a", Status(502))
	if got := waits.Until("office", "b").Sub(now); got != time.Hour {
		t.Errorf("the first refusal: %v", got)
	}
	// A page that asks for a click instead of each table is the office.
	r := &Rests{}
	for i := range inARow {
		if r.Until("office", "z").After(now) {
			t.Errorf("rests after %d", i)
		}
		r.Fail(now, "office", fmt.Sprint(i), Broken("x"))
	}
	if !r.Until("office", "z").After(now) {
		t.Error("asked on and on")
	}
}

func TestWhatAnErrorSays(t *testing.T) {
	code := http.StatusBadGateway
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(code)
		_, _ = w.Write([]byte("0123456789"))
	}))
	defer srv.Close()
	h := New(srv.URL, 0, time.Hour)
	if _, err := h.Get(t.Context(), "/", 100); !errors.Is(err, Status(502)) || ofPage(err) {
		t.Error(err)
	}
	if _, err := h.Get(t.Context(), "/", 100); !errors.Is(err, ErrResting) { // a 502 is a refusal
		t.Error(err)
	}
	code, h = http.StatusOK, New(srv.URL, 0, time.Hour)
	if _, err := h.Get(t.Context(), "/", 5); !errors.Is(err, ErrForm) {
		t.Error(err)
	}
}
