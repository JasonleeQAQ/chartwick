package server_test

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

// A strategy job is asked for with a session, and none outlives the sessions.
func TestStrategyJobsEndWithTheSessions(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	call := func(method, path, body string, c *http.Cookie) (int, map[string]any, []*http.Cookie) {
		t.Helper()
		req, _ := http.NewRequest(method, env.ts.URL+path, strings.NewReader(body))
		req.Header.Set("Origin", env.ts.URL)
		req.Header.Set("Content-Type", "application/json")
		if c != nil {
			req.AddCookie(c)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		var out map[string]any
		_ = json.Unmarshal(raw, &out)
		return resp.StatusCode, out, resp.Cookies()
	}
	start, _ := json.Marshal(map[string]any{"kind": "backtest", "run": map[string]any{"symbol": "US:SPY", "tf": "1D", "source": `//@version=6
strategy("x", overlay=true)
if bar_index % 10 == 0
    strategy.entry("L", strategy.long)
if bar_index % 10 == 5
    strategy.close("L")`}})

	if code, _, _ := call("POST", "/api/strategy/jobs", string(start), nil); code != http.StatusUnauthorized {
		t.Fatalf("without a session: %d", code)
	}
	begin := func(c *http.Cookie) string {
		t.Helper()
		code, job, _ := call("POST", "/api/strategy/jobs", string(start), c)
		id, _ := job["id"].(string)
		if code != http.StatusAccepted || id == "" {
			t.Fatalf("start: %d %v", code, job)
		}
		for t0 := time.Now(); job["state"] != "done"; {
			if time.Since(t0) > 10*time.Second || job["state"] == "failed" {
				t.Fatalf("the job: %v", job)
			}
			time.Sleep(20 * time.Millisecond)
			_, job, _ = call("GET", "/api/strategy/jobs/"+id, "", c)
		}
		return id
	}
	id := begin(cookie)
	if code, _, _ := call("GET", "/api/strategy/jobs/"+id, "", nil); code != http.StatusUnauthorized {
		t.Fatalf("a job without a session: %d", code)
	}

	const was, is = "very-secure-password-123", "another-secure-password-456"
	code, _, cookies := call("POST", "/api/password", `{"currentPassword":"`+was+`","newPassword":"`+is+`"}`, cookie)
	if code != http.StatusOK || len(cookies) == 0 {
		t.Fatalf("password: %d", code)
	}
	if code, _, _ = call("GET", "/api/strategy/jobs/"+id, "", cookies[0]); code != http.StatusNotFound {
		t.Errorf("a job after the password was changed: %d", code)
	}

	id = begin(cookies[0])
	if code, _, _ = call("POST", "/api/logout-all", "{}", cookies[0]); code != http.StatusOK {
		t.Fatalf("logout of all: %d", code)
	}
	if code, _, cookies = call("POST", "/api/login", `{"password":"`+is+`"}`, nil); code != http.StatusOK {
		t.Fatalf("login: %d", code)
	}
	if code, _, _ = call("GET", "/api/strategy/jobs/"+id, "", cookies[0]); code != http.StatusNotFound {
		t.Errorf("a job after the logout of all: %d", code)
	}
}
