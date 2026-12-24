package events

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A host that refuses is left alone, longer each time; one that has a fault
// of its own, or answers again, is not.
func TestRestsAfterRefusals(t *testing.T) {
	var code, asked atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		if code.Load() == http.StatusFound {
			http.Redirect(w, r, "https://check.example/", http.StatusFound)
			return
		}
		w.WriteHeader(int(code.Load()))
		_, _ = w.Write([]byte("{}"))
	}))
	defer srv.Close()
	w := NewWeb()
	w.pause = 0
	host := strings.TrimPrefix(srv.URL, "http://")
	// ask is for how many hours the host rests after an answer with status.
	ask := func(status int) int {
		t.Helper()
		code.Store(int32(status))
		w.down[host] = time.Time{} // it has rested
		var into struct{}
		n := asked.Load()
		_ = w.get(t.Context(), srv.URL+"/a", &into)
		long := time.Until(w.down[host])
		if long < 0 {
			return 0
		}
		if _ = w.get(t.Context(), srv.URL+"/b", &into); asked.Load() != n+1 {
			t.Errorf("%d: the next company was asked for", status)
		}
		return int(long.Round(time.Hour).Hours())
	}
	for i, x := range []struct{ status, hours int }{
		{502, 3}, {403, 6}, {404, 0}, {500, 0}, {429, 12}, {200, 0},
		{302, 3}, {502, 6}, {502, 12}, {502, 24}, {502, 24},
	} {
		if got := ask(x.status); got != x.hours {
			t.Errorf("%d. status %d: rests %d hours, not %d", i, x.status, got, x.hours)
		}
	}
}
