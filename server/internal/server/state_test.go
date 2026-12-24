package server_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"

	"chartwick/internal/state"
)

// Two devices that read the same state: the second save is refused, comes back
// with what is stored, and succeeds on that.
func TestPutStateOverOldState(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	send := func(method, base string, body any) (int, state.Tagged) {
		t.Helper()
		b, _ := json.Marshal(body)
		req, _ := http.NewRequest(method, env.ts.URL+"/api/state?base="+url.QueryEscape(base), strings.NewReader(string(b)))
		req.AddCookie(cookie)
		req.Header.Set("Origin", env.ts.URL)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		var ok state.Tagged
		var refused struct{ State state.Tagged }
		if resp.StatusCode == http.StatusConflict {
			if err := json.Unmarshal(raw, &refused); err != nil {
				t.Fatal(err)
			}
			return resp.StatusCode, refused.State
		}
		if err := json.Unmarshal(raw, &ok); err != nil {
			t.Fatalf("%v in %s", err, raw)
		}
		return resp.StatusCode, ok
	}
	_, first := send("GET", "", nil)
	if first.Tag == "" {
		t.Fatal("the state has no tag")
	}
	named := func(s state.Tagged, name string) state.State {
		s.State.Watchlists = append([]state.Watchlist{}, s.State.Watchlists...)
		s.State.Watchlists = append(s.State.Watchlists, state.Watchlist{ID: name, Name: name})
		return s.State
	}
	code, a := send("PUT", first.Tag, named(first, "a"))
	if code != 200 || a.Tag == first.Tag {
		t.Fatalf("first save: %d, tag %q after %q", code, a.Tag, first.Tag)
	}
	code, cur := send("PUT", first.Tag, named(first, "b"))
	if code != 409 || cur.Tag != a.Tag || len(cur.Watchlists) != len(a.Watchlists) {
		t.Fatalf("save on the old state: %d with tag %q, want 409 with %q", code, cur.Tag, a.Tag)
	}
	if code, _ = send("PUT", cur.Tag, named(cur, "b")); code != 200 {
		t.Fatalf("save on the new state: %d", code)
	}
	stored := func() []state.Watchlist {
		_, s := send("GET", "", nil)
		return s.Watchlists
	}
	if got := stored(); got[len(got)-1].ID != "b" || got[len(got)-2].ID != "a" {
		t.Fatalf("lists: %+v", got)
	}

	// Of many at once on one state exactly one is taken.
	_, now := send("GET", "", nil)
	var wg sync.WaitGroup
	codes := make([]int, 8)
	for i := range codes {
		wg.Go(func() { codes[i], _ = send("PUT", now.Tag, named(now, string(rune('p'+i)))) })
	}
	wg.Wait()
	taken := 0
	for _, c := range codes {
		if c == 200 {
			taken++
		}
	}
	if taken != 1 {
		t.Fatalf("%d saves on one state were taken: %v", taken, codes)
	}
}

// A page keeps what is refused and does not send it again before the next
// change; after a 5xx it goes on trying.
func TestAStateThatCannotBeWrittenIsNotRefused(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	if err := os.Chmod(env.dir, 0o500); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.Chmod(env.dir, 0o700) }()
	if f, err := os.Create(env.dir + "/x"); err == nil {
		f.Close()
		t.Skip("everything can be written, as for root")
	}
	req, _ := http.NewRequest("PUT", env.ts.URL+"/api/state", strings.NewReader(`{"version":2,"prefs":{"x":1}}`))
	req.AddCookie(cookie)
	req.Header.Set("Origin", env.ts.URL)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 500 || strings.Contains(string(body), env.dir) || !strings.Contains(string(body), `"disk":"readonly"`) {
		t.Errorf("%d %s", resp.StatusCode, body)
	}
}
