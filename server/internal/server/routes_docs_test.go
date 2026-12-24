package server_test

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// call sends an authenticated same-origin request and decodes the reply.
func (e *testEnv) call(t *testing.T, cookie *http.Cookie, method, path, body string, out any) int {
	t.Helper()
	req, err := http.NewRequest(method, e.ts.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.AddCookie(cookie)
	req.Header.Set("Origin", e.ts.URL)
	req.Header.Set("X-Client-Id", "tab-1")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if out != nil {
		if err := json.Unmarshal(b, out); err != nil {
			t.Fatalf("%s %s: %d %v in %.200q", method, path, resp.StatusCode, err, b)
		}
	}
	return resp.StatusCode
}

func (e *testEnv) dial(t *testing.T, ctx context.Context, cookie *http.Cookie) *websocket.Conn {
	t.Helper()
	c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(e.ts.URL, "http")+"/ws", &websocket.DialOptions{
		HTTPHeader: http.Header{"Cookie": {cookie.String()}, "Origin": {e.ts.URL}},
	})
	if err != nil {
		t.Fatalf("ws dial: %v", err)
	}
	c.SetReadLimit(16 << 20)
	t.Cleanup(func() { _ = c.CloseNow() })
	return c
}

// patience is how long a test waits for what should come at once: a busy
// machine is no failure.
const patience = 30 * time.Second

// settled waits until the server has registered the connections and dealt with
// everything sent on them so far. What came in meanwhile is dropped.
func settled(t *testing.T, ctx context.Context, conns ...*websocket.Conn) {
	t.Helper()
	for _, c := range conns {
		if err := c.Write(ctx, websocket.MessageText, []byte(`{"type":"ping"}`)); err != nil {
			t.Fatalf("ping: %v", err)
		}
		for {
			_, data, err := c.Read(ctx)
			if err != nil {
				t.Fatalf("waiting for the pong: %v", err)
			}
			if strings.Contains(string(data), `"type":"pong"`) {
				break
			}
		}
	}
}

type docReply struct {
	ID    string          `json:"id"`
	Rev   int64           `json:"rev"`
	Data  json.RawMessage `json:"data"`
	Error string          `json:"error"`
	Doc   *docReply       `json:"doc"`
	Docs  []docReply      `json:"docs"`
}

func TestDocsRoutes(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	ws := env.dial(t, ctx, cookie)
	settled(t, ctx, ws)

	const path = "/api/docs/drawings/default~BITSTAMP:BTCUSD"
	expect := func(method, path, body string, status int) docReply {
		t.Helper()
		var out docReply
		if got := env.call(t, cookie, method, path, body, &out); got != status {
			t.Fatalf("%s %s = %d (%s), want %d", method, path, got, out.Error, status)
		}
		return out
	}
	changed := func(rev int64, deleted bool) {
		t.Helper()
		_, b, err := ws.Read(ctx)
		want := fmt.Sprintf(`{"clientId":"tab-1","deleted":%v,"id":"default~BITSTAMP:BTCUSD","kind":"drawings","rev":%d,"type":"doc_changed"}`, deleted, rev)
		if err != nil || string(b) != want {
			t.Fatalf("push %s (%v), want %s", b, err, want)
		}
	}

	expect("GET", path, "", 404)
	if d := expect("PUT", path, `{"rev":0,"data":{"items":[1]}}`, 200); d.Rev != 1 {
		t.Fatalf("%+v", d)
	}
	changed(1, false)
	if d := expect("PUT", path, `{"rev":0,"data":{"items":[]}}`, 409); d.Doc == nil || d.Doc.Rev != 1 || string(d.Doc.Data) != `{"items":[1]}` {
		t.Fatalf("conflict reply %+v", d)
	}
	expect("PUT", path, `{"rev":1,"data":{"items":[1,2]}}`, 200)
	changed(2, false)
	if d := expect("GET", path, "", 200); d.Rev != 2 || string(d.Data) != `{"items":[1,2]}` {
		t.Fatalf("%+v", d)
	}
	if l := expect("GET", "/api/docs/drawings", "", 200); len(l.Docs) != 1 || l.Docs[0].Rev != 2 || l.Docs[0].Data != nil {
		t.Fatalf("%+v", l)
	}
	if l := expect("GET", "/api/docs/drawings?full=1", "", 200); len(l.Docs) != 1 || string(l.Docs[0].Data) != `{"items":[1,2]}` {
		t.Fatalf("%+v", l)
	}

	// Errors: unknown kind, bad ids however they are written, bad bodies.
	expect("GET", "/api/docs/passwords", "", 404)
	expect("PUT", "/api/docs/passwords/a", `{"rev":0,"data":{}}`, 404)
	for _, id := range []string{"%2e%2e%2fstate", "a%2Fb", "a%20b", "a%00b", strings.Repeat("x", 161)} {
		expect("GET", "/api/docs/note/"+id, "", 400)
		expect("PUT", "/api/docs/note/"+id, `{"rev":0,"data":{}}`, 400)
	}
	expect("PUT", "/api/docs/note/a", `{"rev":0,"data":3}`, 400)
	expect("PUT", "/api/docs/note/a", `{"rev":0,`, 400)
	expect("PUT", "/api/docs/note/a", `{"rev":0,"data":{"a":`+strings.Repeat("[", 40)+strings.Repeat("]", 40)+`}}`, 400)

	// The body limit follows the kind.
	big := func(n int) string { return `{"rev":0,"data":{"a":"` + strings.Repeat("x", n) + `"}}` }
	expect("PUT", "/api/docs/note/big", big(100<<10), 413)
	expect("PUT", "/api/docs/layout/big", big(100<<10), 200)
	expect("PUT", "/api/docs/drawings/big", big(1_980_000), 200)
	expect("PUT", "/api/docs/drawings/bigger", big(2_000_000), 413)

	// Both list forms come compressed.
	for _, q := range []string{"/api/docs/drawings/big", "/api/docs/drawings?full=1"} {
		req, _ := http.NewRequest("GET", env.ts.URL+q, nil)
		req.AddCookie(cookie)
		req.Header.Set("Accept-Encoding", "gzip")
		resp, err := http.DefaultTransport.RoundTrip(req)
		if err != nil {
			t.Fatal(err)
		}
		gz, err := gzip.NewReader(resp.Body)
		if err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		if b, err := io.ReadAll(gz); err != nil || !json.Valid(b) || len(b) < 1_900_000 {
			t.Fatalf("%s: %d bytes, %v", q, len(b), err)
		}
		resp.Body.Close()
	}

	for range 2 { // the pushes of the two big ones
		if _, _, err := ws.Read(ctx); err != nil {
			t.Fatal(err)
		}
	}
	expect("DELETE", path, "", 200)
	changed(3, true)
	expect("DELETE", path, "", 404)
	expect("GET", path, "", 404)
}

func TestDeletedPortfolioRoutes(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	var out struct {
		Deleted []struct{ Key, ID, Name string }
	}
	expect := func(method, path, body string, status int) {
		t.Helper()
		if got := env.call(t, cookie, method, path, body, &out); got != status {
			t.Fatalf("%s %s = %d, want %d", method, path, got, status)
		}
	}
	expect("PUT", "/api/docs/portfolio/p-a", `{"rev":0,"data":{"name":"Savings"}}`, 200)
	expect("DELETE", "/api/docs/portfolio/p-a", "", 200)
	expect("GET", "/api/deleted/portfolio", "", 200)
	if len(out.Deleted) != 1 || out.Deleted[0].ID != "p-a" || out.Deleted[0].Name != "Savings" {
		t.Fatalf("%+v", out)
	}
	back := "/api/deleted/portfolio/" + out.Deleted[0].Key
	expect("GET", "/api/deleted/note", "", 404)
	expect("POST", "/api/deleted/portfolio/a", "", 400)
	expect("POST", back, "", 200)
	expect("GET", "/api/docs/portfolio/p-a", "", 200)
	expect("POST", back, "", 404)
	if got := env.call(t, &http.Cookie{Name: "none", Value: "x"}, "GET", "/api/deleted/portfolio", "", &out); got != 401 {
		t.Errorf("signed out: %d", got)
	}
}
