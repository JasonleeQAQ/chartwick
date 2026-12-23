package app

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"chartwick/internal/auth"
	"chartwick/internal/fixture"
	"chartwick/internal/provider"
)

// An order placed over the API fills from the fixture's ticks, without any
// browser open.
func TestPaperTradingWithoutABrowser(t *testing.T) {
	prov := fixture.New(fixture.DefaultNow, 5*time.Millisecond)
	a, err := New(Options{
		DataDir: t.TempDir(), Provider: func(string) provider.Provider { return prov },
		Auth: auth.Config{SecureCookies: false}, Now: prov.Now,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	ts := httptest.NewServer(a.Handler)
	defer ts.Close()

	var cookies []*http.Cookie
	call := func(method, path string, in, out any) int {
		t.Helper()
		body, _ := json.Marshal(in)
		req, _ := http.NewRequest(method, ts.URL+path, bytes.NewReader(body))
		req.Header.Set("Origin", ts.URL)
		for _, c := range cookies {
			req.AddCookie(c)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if len(resp.Cookies()) > 0 {
			cookies = resp.Cookies()
		}
		if out != nil {
			_ = json.NewDecoder(resp.Body).Decode(out)
		}
		return resp.StatusCode
	}
	if s := call("POST", "/api/setup", map[string]string{"code": a.Auth.SetupCode(), "password": "a-long-password-1"}, nil); s != 200 {
		t.Fatalf("setup %d", s)
	}
	type account struct {
		ID        string
		Positions map[string]struct{ Qty, Avg float64 }
		Orders    []struct{ ID, Role string }
		Marks     map[string]struct{ Price float64 }
	}
	var list struct{ Accounts []account }
	if s := call("GET", "/api/paper/accounts", nil, &list); s != 200 || len(list.Accounts) != 1 {
		t.Fatalf("%d %+v", s, list)
	}
	id := list.Accounts[0].ID
	path := "/api/paper/accounts/" + id
	type reply struct {
		Account account
		Order   struct {
			ID, Status, Reason string
			FillPrice          float64
		}
	}
	var r reply
	if s := call("POST", path+"/orders", map[string]any{"symbol": "US:TEST", "side": "buy", "type": "market", "qty": 10, "clientId": "1"}, &r); s != 200 || r.Order.Status != "filled" {
		t.Fatalf("%d %+v", s, r)
	}
	price := r.Order.FillPrice
	if s := call("POST", path+"/orders", map[string]any{"symbol": "US:TEST", "side": "sell", "type": "trailing", "qty": 4,
		"trail": map[string]any{"value": 1, "unit": "ticks"}}, &r); s != 200 || r.Order.Status != "working" {
		t.Fatalf("%d %+v", s, r)
	}
	for start := time.Now(); ; time.Sleep(20 * time.Millisecond) {
		var got struct{ Account account }
		call("GET", path, nil, &got)
		if p := got.Account.Positions["US:TEST"]; p.Qty == 6 && p.Avg == price {
			break
		}
		if time.Since(start) > 10*time.Second {
			t.Fatalf("the trailing stop did not fill: %+v", got)
		}
	}
	var about struct {
		Symbol string
		Open   bool
		Price  float64
		Facts  struct{ Tick float64 }
	}
	if s := call("GET", path+"/symbol?symbol=US:TEST", nil, &about); s != 200 || about.Symbol != "US:TEST" || !about.Open || about.Price <= 0 || about.Facts.Tick != 0.01 {
		t.Fatalf("symbol: %d %+v", s, about)
	}
	if s := call("GET", "/api/paper/accounts/nope/symbol?symbol=US:TEST", nil, nil); s != 404 {
		t.Fatalf("symbol of no account: %d", s)
	}
	r = reply{}
	if s := call("POST", path+"/close", map[string]any{"symbol": "US:TEST"}, &r); s != 200 || len(r.Account.Positions) != 0 {
		t.Fatalf("%d %+v", s, r)
	}
	if s := call("PATCH", path+"/orders/nope", map[string]any{}, nil); s != 404 {
		t.Fatalf("modify of nothing: %d", s)
	}
}

// A file of paper trading that cannot be read is left alone, and is no reason
// for the charts and alerts not to start.
func TestStartsWithoutPaperTrading(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "paper.json")
	if err := os.WriteFile(path, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	prov := fixture.New(fixture.DefaultNow, time.Hour)
	a, err := New(Options{DataDir: dir, Provider: func(string) provider.Provider { return prov }, Now: prov.Now})
	if err != nil {
		t.Fatal(err)
	}
	a.Close()
	if got, _ := os.ReadFile(path); string(got) != "{" {
		t.Errorf("the file is now %q", got)
	}
}
