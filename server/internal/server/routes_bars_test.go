package server_test

import (
	"fmt"
	"net/http"
	"testing"
)

// After 40 small charts in a minute the source rests, and the page is told until when.
func TestBriefBarsLater(t *testing.T) {
	if testing.Short() {
		t.Skip("takes 12 s")
	}
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	path := func(i int) string { return fmt.Sprintf("/api/bars?symbol=TSE:%d&tf=1D&limit=63&brief=1", 1000+i) }
	for i := range 40 {
		if s := env.call(t, cookie, "GET", path(i), "", nil); s != http.StatusOK {
			t.Fatalf("%d: %d", i, s)
		}
	}
	var got struct {
		Error   string
		RetryMs int64
	}
	if s := env.call(t, cookie, "GET", path(40), "", &got); s != http.StatusTooManyRequests || got.RetryMs < 1000 || got.RetryMs > 60_000 || got.Error == "" {
		t.Fatalf("%d %+v", s, got)
	}
	if s := env.call(t, cookie, "GET", path(3), "", nil); s != http.StatusOK {
		t.Fatalf("one that is kept: %d", s)
	}
}
