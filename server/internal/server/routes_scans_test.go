package server_test

import (
	"fmt"
	"net/http"
	"testing"
)

func TestScanRoutes(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	if s := env.call(t, cookie, "GET", "/api/markets/stocks", "", nil); s != 200 { // has the table read
		t.Fatal(s)
	}
	const script = `"source":"//@version=6\nindicator(\"x\")\nplot(close, \"C\")"`
	type scan struct {
		ID, State, Kind, Error string
		Seq                    int64
		NoBars, Done, Total    int
		Rows                   []struct{ Symbol string }
	}
	for body, want := range map[string]int{
		`{"tf":"1D","first":3}`:                          400, // no script
		`{"tf":"1D","first":3,"id":"no-such"}`:           404,
		`{"tf":"1D",` + script + `}`:                     400, // of nothing
		`{"tf":"5m","first":3,` + script + `}`:           400,
		`{"tf":"1D","list":"nope",` + script + `}`:       400,
		`{"tf":"1D","first":3,"source":"indicator(\"x"}`: 400,
	} {
		if s := env.call(t, cookie, "POST", "/api/scans", body, nil); s != want {
			t.Errorf("%s = %d, want %d", body, s, want)
		}
	}
	var now scan
	if s := env.call(t, cookie, "POST", "/api/scans", `{"tf":"1D","first":3,`+script+`}`, &now); s != 202 || now.ID == "" {
		t.Fatalf("%d %+v", s, now)
	}
	id := now.ID
	for now.State == "queued" || now.State == "running" {
		if s := env.call(t, cookie, "GET", fmt.Sprintf("/api/scans/%s?since=%d&from=0", id, now.Seq), "", &now); s != 200 {
			t.Fatal(s)
		}
	}
	var cols struct{ Columns []struct{ Key, Kind string } }
	if s := env.call(t, cookie, "GET", "/api/scans/columns?id=lib:rsi", "", &cols); s != 200 || len(cols.Columns) == 0 || cols.Columns[0].Key != "p0" {
		t.Errorf("columns: %d %+v", s, cols)
	}
	if s := env.call(t, cookie, "GET", "/api/scans/columns?id=lib:none", "", nil); s != 404 {
		t.Errorf("columns of nothing: %d", s)
	}
	// This table has no days at hand.
	if now.State != "done" || now.Total != 3 || now.NoBars != 3 {
		t.Errorf("%+v", now)
	}
	if s := env.call(t, cookie, "DELETE", "/api/scans/"+id, "", nil); s != 200 {
		t.Error(s)
	}
	if s := env.call(t, cookie, "GET", "/api/scans/none", "", nil); s != 404 {
		t.Error(s)
	}
	if s := env.call(t, &http.Cookie{Name: "nobody", Value: "x"}, "POST", "/api/scans", `{}`, nil); s != 401 {
		t.Errorf("signed out: %d", s)
	}
}
