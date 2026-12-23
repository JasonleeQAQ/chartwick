package server_test

import (
	"context"
	"net/http"
	"testing"

	"chartwick/internal/logos"
)

type pictures struct{}

func (pictures) Logo(_ context.Context, symbol string) logos.Answer {
	switch symbol {
	case "US:MU", "US:BRK-B", "HKEX:00700":
		return logos.Answer{State: logos.Found, PNG: []byte("\x89PNG" + symbol), Tag: "abc"}
	case "US:LATE":
		return logos.Answer{}
	}
	return logos.Answer{State: logos.None}
}

func TestLogoRoute(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	get := func(path, tag string, c *http.Cookie) *http.Response {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, env.ts.URL+path, nil)
		if c != nil {
			req.AddCookie(c)
		}
		if tag != "" {
			req.Header.Set("If-None-Match", tag)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		return resp
	}
	for _, c := range []struct {
		path, tag string
		status    int
		cache     string
	}{
		{"/api/logo/US:MU", "", 200, "private, max-age=604800"},
		{"/api/logo/US%3ABRK-B", "", 200, "private, max-age=604800"},
		{"/api/logo/HKEX:700", "", 200, "private, max-age=604800"},
		{"/api/logo/US:MU", `"abc"`, 304, "private, max-age=604800"},
		{"/api/logo/US:NONE", "", 204, "private, max-age=86400"},
		{"/api/logo/US:LATE", "", 204, "no-store"},
		{"/api/logo/BITSTAMP:BTCUSD", "", 204, "private, max-age=86400"},
		{"/api/logo/CME:NQ", "", 204, "private, max-age=86400"},
		{"/api/logo/TVC:SPX", "", 204, "private, max-age=86400"},
	} {
		r := get(c.path, c.tag, cookie)
		if r.StatusCode != c.status || r.Header.Get("Cache-Control") != c.cache {
			t.Errorf("%s %s = %d %q", c.path, c.tag, r.StatusCode, r.Header.Get("Cache-Control"))
		}
		if c.status == 200 && (r.Header.Get("Content-Type") != "image/png" || r.Header.Get("ETag") != `"abc"`) {
			t.Errorf("%s: %v", c.path, r.Header)
		}
	}
	if r := get("/api/logo/..%2F..%2Fx", "", cookie); r.StatusCode != 400 {
		t.Errorf("a path for a symbol = %d", r.StatusCode)
	}
	if r := get("/api/logo/US:MU", "", nil); r.StatusCode != 401 {
		t.Errorf("without a session = %d", r.StatusCode)
	}
}
