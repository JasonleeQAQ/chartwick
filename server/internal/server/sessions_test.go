package server_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/cookiejar"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/coder/websocket"

	"chartwick/internal/auth"
)

const testAgent = "Mozilla/5.0 (Windows NT 10.0) Chrome/149.0 Safari/537.36"

// device is a browser of its own.
func (e *testEnv) device(t *testing.T, agent string) func(method, path, body string) (int, []byte) {
	t.Helper()
	jar, _ := cookiejar.New(nil)
	client := &http.Client{Jar: jar}
	return func(method, path, body string) (int, []byte) {
		t.Helper()
		req, _ := http.NewRequest(method, e.ts.URL+path, strings.NewReader(body))
		req.Header.Set("Origin", e.ts.URL)
		req.Header.Set("User-Agent", agent)
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, b
	}
}

func TestSessionsAreListedAndEnded(t *testing.T) {
	e := newTestEnv(t)
	first := e.device(t, testAgent)
	if code, b := first("POST", "/api/setup", `{"code":"`+e.auth.SetupCode()+`","password":"very-secure-password-123"}`); code != 200 {
		t.Fatalf("setup: %d %s", code, b)
	}
	second := e.device(t, "Phone\xe9"+strings.Repeat("x", 400))
	if code, b := second("POST", "/api/login", `{"password":"very-secure-password-123"}`); code != 200 {
		t.Fatalf("login: %d %s", code, b)
	}
	list := func(from func(string, string, string) (int, []byte)) []auth.Session {
		t.Helper()
		code, b := from("GET", "/api/sessions", "")
		if code != 200 {
			t.Fatalf("list: %d %s", code, b)
		}
		var out struct{ Sessions []auth.Session }
		if err := json.Unmarshal(b, &out); err != nil {
			t.Fatal(err)
		}
		// Neither a token nor the hash of one.
		file, _ := os.ReadFile(filepath.Join(e.dir, "sessions.json"))
		var stored struct {
			Sessions []struct{ TokenHash string }
		}
		_ = json.Unmarshal(file, &stored)
		for _, s := range stored.Sessions {
			if s.TokenHash == "" || bytes.Contains(b, []byte(s.TokenHash)) || bytes.Contains(b, []byte(s.TokenHash[:12])) {
				t.Fatalf("the answer has the hash of a session: %s", b)
			}
		}
		return out.Sessions
	}
	list(second)
	got := list(first)
	if len(got) != 2 || !got[0].Current || got[1].Current || got[0].Agent != testAgent || got[0].Address != "127.0.0.1" {
		t.Fatalf("sessions: %+v", got)
	}
	if a := got[1].Agent; len(a) != 300 || !strings.HasPrefix(a, "Phonexx") {
		t.Errorf("the agent of the second: %q", a)
	}
	if got[0].ID == got[1].ID || len(got[0].ID) != 16 {
		t.Errorf("ids %q, %q", got[0].ID, got[1].ID)
	}

	for _, id := range []string{"nope", "%20", got[1].ID + "0"} {
		if code, _ := first("DELETE", "/api/sessions/"+id, ""); code != 404 {
			t.Errorf("ending %q: %d", id, code)
		}
	}
	if code, _ := first("DELETE", "/api/sessions/"+got[1].ID, ""); code != 200 {
		t.Fatalf("ending the second: %d", code)
	}
	if code, _ := second("GET", "/api/state", ""); code != 401 {
		t.Errorf("the second is still in: %d", code)
	}
	if now := list(first); len(now) != 1 || now[0].ID != got[0].ID {
		t.Errorf("left: %+v", now)
	}
	if code, _ := first("DELETE", "/api/sessions/"+got[0].ID, ""); code != 200 {
		t.Errorf("ending the own one: %d", code)
	}
	if code, _ := first("GET", "/api/state", ""); code != 401 {
		t.Errorf("still in after ending the own one: %d", code)
	}
}

// The new password counts, but the disk does not take the new session: the
// page is told so, and nothing of the old sessions stays open.
func TestANewPasswordWithoutANewSession(t *testing.T) {
	e := newTestEnv(t)
	cookie := e.setupAndCookie(t)
	page := e.dial(t, context.Background(), cookie)
	// A directory in its place: nothing can be renamed over it, not even by root.
	file := filepath.Join(e.dir, "sessions.json")
	if err := errors.Join(os.Remove(file), os.MkdirAll(filepath.Join(file, "x"), 0o700)); err != nil {
		t.Fatal(err)
	}
	const next = "another-Horse-Battery-9"
	var said struct {
		Error   string
		Changed bool
	}
	code := e.call(t, cookie, "POST", "/api/password", `{"currentPassword":"very-secure-password-123","newPassword":"`+next+`"}`, &said)
	if code != 500 || !said.Changed || !strings.Contains(said.Error, "was changed") {
		t.Errorf("%d %+v", code, said)
	}
	ctx, cancel := context.WithTimeout(context.Background(), patience)
	defer cancel()
	for err := error(nil); err == nil; {
		if _, _, err = page.Read(ctx); err != nil && websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
			t.Errorf("the page that was open: %v", err)
		}
	}
	if err := os.RemoveAll(file); err != nil {
		t.Fatal(err)
	}
	if code := e.call(t, cookie, "GET", "/api/state", "", nil); code != 401 {
		t.Errorf("the old session: %d", code)
	}
	browser := e.device(t, testAgent)
	if code, _ := browser("POST", "/api/login", `{"password":"very-secure-password-123"}`); code != 401 {
		t.Errorf("the old password: %d", code)
	}
	if code, b := browser("POST", "/api/login", `{"password":"`+next+`"}`); code != 200 {
		t.Errorf("the new password: %d %s", code, b)
	}
}
