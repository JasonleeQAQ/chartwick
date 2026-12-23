package fetch

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestAHostIsAskedPolitely(t *testing.T) {
	asked := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked++
		if r.UserAgent() != userAgent || r.Header.Get("Cookie") != "" || r.Header.Get("Referer") != "" {
			t.Errorf("headers %v", r.Header)
		}
		switch r.URL.Path {
		case "/ok":
			_, _ = w.Write([]byte("hello"))
		case "/away":
			http.Redirect(w, r, "http://localhost:1/x", http.StatusFound)
		case "/gone":
			w.WriteHeader(http.StatusNotFound)
		default:
			w.WriteHeader(http.StatusForbidden)
		}
	}))
	defer srv.Close()
	ctx := context.Background()
	h := New(srv.URL, 40*time.Millisecond, time.Hour)
	if b, err := h.Get(ctx, "/ok", 5); err != nil || string(b) != "hello" {
		t.Fatalf("%q %v", b, err)
	}
	began := time.Now()
	if _, err := h.Get(ctx, "/ok", 4); err == nil || !strings.Contains(err.Error(), "longer") {
		t.Fatalf("a long answer: %v", err)
	}
	if time.Since(began) < 30*time.Millisecond {
		t.Error("no pause between two requests")
	}
	if _, err := h.Get(ctx, "/gone?secret", 9); !errors.Is(err, ErrNotFound) || strings.Contains(err.Error(), "secret") {
		t.Fatalf("not found: %v", err)
	}
	if _, err := h.Get(ctx, "/no", 9); err == nil || !strings.Contains(err.Error(), "403") {
		t.Fatalf("refused: %v", err)
	}
	was := asked
	if _, err := h.Get(ctx, "/ok", 9); !errors.Is(err, ErrResting) || asked != was {
		t.Fatalf("asked again after a refusal: %v", err)
	}

	other := New(srv.URL, 0, time.Hour)
	if _, err := other.Get(ctx, "/away?secret", 9); err == nil || strings.Contains(err.Error(), "secret") {
		t.Fatalf("a redirect to another host: %v", err)
	}
	if _, err := other.Get(ctx, "/ok", 9); !errors.Is(err, ErrResting) {
		t.Fatalf("asked again after it: %v", err)
	}
	stopped, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := New(srv.URL, 0, time.Hour).Get(stopped, "/ok", 9); !errors.Is(err, context.Canceled) {
		t.Fatalf("given up: %v", err)
	}
}

func TestLateAnswersAreBorne(t *testing.T) {
	var slow atomic.Bool
	slow.Store(true)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if slow.Load() {
			<-r.Context().Done()
		}
	}))
	defer srv.Close()
	h := New(srv.URL, 0, time.Hour)
	h.Client, h.Patience = &http.Client{Timeout: 50 * time.Millisecond}, 1
	late := func(want bool) {
		t.Helper()
		if _, err := h.Get(context.Background(), "/", 9); err == nil || errors.Is(err, ErrResting) == want {
			t.Fatalf("%v", err)
		}
	}
	late(true)
	slow.Store(false)
	if _, err := h.Get(context.Background(), "/", 9); err != nil {
		t.Fatalf("after one late answer: %v", err)
	}
	slow.Store(true)
	late(true)
	late(true)
	late(false)
}

func TestRefusalsRestLonger(t *testing.T) {
	h := New("http://127.0.0.1:1", 0, time.Hour)
	for _, want := range []time.Duration{time.Hour, time.Hour} { // as it always was
		h.refused()
		if got := time.Until(h.down).Round(time.Minute); got != want {
			t.Errorf("%v", got)
		}
	}
	h.no, h.Most = 0, 5*time.Hour
	for _, want := range []time.Duration{1, 2, 4, 5, 5} {
		h.refused()
		if got := time.Until(h.down).Round(time.Minute); got != want*time.Hour {
			t.Errorf("%v, want %d hours", got, want)
		}
	}
}
