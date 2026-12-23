package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestPlacesForLargeBodies(t *testing.T) {
	bodies := newPlaces(2)
	bodies.wait = 20 * time.Millisecond
	ask := func(body string) (int, *heldPlace) {
		held := &heldPlace{of: bodies}
		r := httptest.NewRequestWithContext(context.WithValue(context.Background(), heldKey{}, held), "PUT", "/", strings.NewReader(body))
		w := httptest.NewRecorder()
		var v any
		readJSON(w, r, maxAnyBody, &v, "invalid")
		return w.Code, held
	}
	many := "[" + strings.Repeat("1,", 20_000) + "1]"
	_, a := ask(many)
	_, b := ask(many)
	if !a.held || !b.held {
		t.Fatal("no place for the first two")
	}
	if code, c := ask(many); code != http.StatusTooManyRequests || c.held {
		t.Errorf("a third: %d", code)
	}
	if code, _ := ask(`["` + strings.Repeat("x,", 500_000) + `"]`); code != http.StatusOK {
		t.Errorf("a long text: %d", code)
	}
	a.free()
	a.free()
	if code, c := ask(many); code != http.StatusOK || !c.held || len(bodies.free) != 2 {
		t.Errorf("after one was done: %d", code)
	}
}

func TestPlacesForBackups(t *testing.T) {
	s := &Server{files: newPlaces(2)}
	s.files.wait = 20 * time.Millisecond
	in, out := make(chan bool), make(chan bool)
	h := s.withFile(func(http.ResponseWriter, *http.Request) { in <- true; <-out })
	ask := func() int {
		w := httptest.NewRecorder()
		h(w, httptest.NewRequest("GET", "/", nil))
		return w.Code
	}
	done := make(chan int)
	for range 2 {
		go func() { done <- ask() }()
		<-in
	}
	if code := ask(); code != http.StatusTooManyRequests {
		t.Errorf("a third: %d", code)
	}
	close(out)
	if <-done != 200 || <-done != 200 || len(s.files.free) != 0 {
		t.Error("the places are not given back")
	}
}
