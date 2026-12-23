package server_test

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// publicRoutes are the only patterns that may answer without a session.
var publicRoutes = []string{
	"GET /api/health", "GET /api/auth/status", "POST /api/setup", "POST /api/login", "/",
}

var allMethods = []string{http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete}

var wildcard = regexp.MustCompile(`\{[^}]*\}`)

// TestEveryRouteNeedsASessionAndAnOrigin walks every registered route: a new
// feature cannot forget the session or the Origin check.
func TestEveryRouteNeedsASessionAndAnOrigin(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)

	do := func(method, path, origin string, withCookie bool) int {
		t.Helper()
		req, err := http.NewRequest(method, env.ts.URL+path, strings.NewReader(`{}`))
		if err != nil {
			t.Fatal(err)
		}
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		if withCookie {
			req.AddCookie(cookie)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		return resp.StatusCode
	}

	routes := env.srv.Routes()
	if len(routes) < 25 {
		t.Fatalf("only %d routes registered", len(routes))
	}
	for _, rt := range routes {
		if rt.Public != slices.Contains(publicRoutes, rt.Pattern) {
			t.Errorf("%q: public=%v is not what publicRoutes says", rt.Pattern, rt.Public)
		}
		method, path, ok := strings.Cut(rt.Pattern, " ")
		methods := []string{method}
		if !ok {
			path, methods = rt.Pattern, allMethods
		}
		path = wildcard.ReplaceAllString(path, "x")
		for _, m := range methods {
			if !rt.Public {
				if got := do(m, path, env.ts.URL, false); got != http.StatusUnauthorized {
					t.Errorf("%s %s without a session = %d, want 401", m, path, got)
				}
			}
			if m == http.MethodGet && path != "/ws" {
				continue
			}
			if got := do(m, path, "https://evil.example", true); got != http.StatusForbidden {
				t.Errorf("%s %s from a foreign Origin = %d, want 403", m, path, got)
			}
		}
	}

	// Unregistered paths and methods, and paths the mux would clean, too.
	for _, p := range []string{"/api/nope", "/api/", "/api", "//api/state", "/x/../api/state", "/api/./state"} {
		for _, m := range allMethods {
			got := do(m, p, env.ts.URL, false)
			if got == http.StatusOK && p == "/api" {
				continue // the SPA's index page, no data
			}
			if got != http.StatusUnauthorized && got != http.StatusMethodNotAllowed {
				t.Errorf("%s %s without a session = %d", m, p, got)
			}
		}
	}
}

// TestRoutesOnlyThroughRegistration keeps every route in Routes(): only
// routes.go may touch the mux.
func TestRoutesOnlyThroughRegistration(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		if f == "routes.go" || strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(b), "mux.Handle") && !strings.Contains(string(b), "s.mux.Handler(r)") || strings.Contains(string(b), "mux.HandleFunc") {
			t.Errorf("%s registers a route past handle/handlePublic", f)
		}
	}
}

func TestEveryRouteIsDocumented(t *testing.T) {
	text, err := os.ReadFile("../../../docs/API.md")
	if err != nil {
		t.Skip(err)
	}
	for _, r := range newTestEnv(t).srv.Routes() {
		_, path, ok := strings.Cut(r.Pattern, " ")
		if ok && !strings.Contains(string(text), path) {
			t.Errorf("docs/API.md does not have %s", r.Pattern)
		}
	}
}
