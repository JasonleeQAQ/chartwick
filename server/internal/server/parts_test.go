package server_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"runtime"
	"strings"
	"testing"

	"chartwick/internal/state"
)

func (env *testEnv) send(t *testing.T, cookie *http.Cookie, method, path, body string) (int, string) {
	t.Helper()
	req, _ := http.NewRequest(method, env.ts.URL+path, strings.NewReader(body))
	req.AddCookie(cookie)
	req.Header.Set("Origin", env.ts.URL)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(raw)
}

func TestABodyOfEmptyPartsTakesNoMemory(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	fill := func(head, part, tail string) string {
		return head + strings.Repeat(part+",", (1_000_000-len(head)-len(tail))/(len(part)+1)-1) + part + tail
	}
	for name, x := range map[string][3]string{
		"lists":    {"PUT", "/api/state", fill(`{"version":2,"watchlists":[`, `{}`, `]}`)},
		"sections": {"PUT", "/api/state", fill(`{"version":2,"watchlists":[{"sections":[`, `{}`, `]}]}`)},
		"bars":     {"POST", "/api/paper/accounts/x/bars", fill(`{"bars":[`, `{}`, `]}`)},
		"inputs":   {"POST", "/api/indicator/run", fill(`{"inputs":{"a":[`, `{}`, `]}}`)[:300_000]},
	} {
		if name == "bars" && env.noPaper(t, cookie) {
			continue
		}
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		code, text := env.send(t, cookie, x[0], x[1], x[2])
		runtime.ReadMemStats(&after)
		if mb := (after.TotalAlloc - before.TotalAlloc) >> 20; code != http.StatusRequestEntityTooLarge || !strings.Contains(text, "too many entries") || mb > 12 {
			t.Errorf("%s: %d %.100s, %d MB", name, code, text, mb)
		}
	}
}

func (env *testEnv) noPaper(t *testing.T, cookie *http.Cookie) bool {
	code, _ := env.send(t, cookie, "GET", "/api/paper/accounts", "")
	return code != http.StatusOK
}

// The largest state there may be is still taken.
func TestAFullStateIsTaken(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	st := state.State{Version: state.CurrentVersion, ActiveWatchlist: "l0", ActiveLayout: "default", Prefs: state.Prefs{}}
	for i := range state.MaxWatchlists {
		l := state.Watchlist{ID: fmt.Sprintf("l%d", i), Name: fmt.Sprintf("List %d", i)}
		for j := range 100 {
			sec := state.Section{Name: fmt.Sprintf("Part %d", j)}
			for k := range state.MaxTotalSymbols / state.MaxWatchlists / 100 {
				sec.Symbols = append(sec.Symbols, state.WatchSymbol{Symbol: fmt.Sprintf("US:A%d", i*1000+j*10+k), Display: "A"})
			}
			l.Sections = append(l.Sections, sec)
		}
		st.Watchlists = append(st.Watchlists, l)
	}
	st.Prefs["x"] = json.RawMessage("[" + strings.Repeat("1,", 50_000) + "1]")
	body, err := json.Marshal(st)
	if err != nil {
		t.Fatal(err)
	}
	if code, text := env.send(t, cookie, "PUT", "/api/state", string(body)); code != http.StatusOK {
		t.Errorf("%d %.200s", code, text)
	}
}
