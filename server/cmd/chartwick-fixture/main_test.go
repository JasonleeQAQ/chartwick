package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"chartwick/internal/auth"
)

// TestDrive builds the program and uses it as a page does.
func TestDrive(t *testing.T) {
	dir := t.TempDir()
	bin, data, web := filepath.Join(dir, "fixture"), filepath.Join(dir, "data"), filepath.Join(dir, "web")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	_ = os.Mkdir(web, 0o755)
	_ = os.WriteFile(filepath.Join(web, "index.html"), []byte("<!doctype html>mine"), 0o644)
	cmd := exec.Command(bin, "-data", data, "-web", web, "-tick", "100ms")
	cmd.Dir = "../.." // where the indicators are found when they are not embedded
	stdout, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = cmd.Process.Signal(os.Interrupt)
		if err := cmd.Wait(); err != nil {
			t.Errorf("exit: %v", err)
		}
	}()
	line, err := bufio.NewReader(stdout).ReadString('\n')
	url, ok := strings.CutPrefix(strings.TrimSpace(line), "LISTENING ")
	if !ok {
		t.Fatalf("%q %v", line, err)
	}

	var cookie *http.Cookie
	call := func(method, path, body string, out any) int {
		t.Helper()
		req, _ := http.NewRequest(method, url+path, strings.NewReader(body))
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Origin", url)
		}
		if cookie != nil {
			req.AddCookie(cookie)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		for _, c := range res.Cookies() {
			if c.Value != "" && c.Name == auth.CookieName {
				cookie = c
			}
		}
		b, _ := io.ReadAll(res.Body)
		if s, ok := out.(*string); ok {
			*s = string(b)
		} else if out != nil {
			if err := json.Unmarshal(b, out); err != nil {
				t.Fatalf("%s: %v: %.200s", path, err, b)
			}
		}
		return res.StatusCode
	}
	var page string
	if call("GET", "/", "", &page); !strings.HasSuffix(page, "mine") {
		t.Fatalf("page %q", page)
	}
	if s := call("GET", "/api/bars?symbol=US:TEST&tf=1D", "", nil); s != 401 {
		t.Fatalf("without a session: %d", s)
	}
	code, err := os.ReadFile(filepath.Join(data, "setup-code"))
	if err != nil {
		t.Fatal(err)
	}
	if s := call("POST", "/api/setup", fmt.Sprintf(`{"code":%q,"password":"Fixture-Pass-2026!"}`, bytes.TrimSpace(code)), nil); s != 200 || cookie == nil {
		t.Fatalf("setup = %d", s)
	}
	for _, sym := range []string{"US:TEST", "US:AAPL", "US:MSFT", "US:NVDA", "TVC:SPX", "CBOE:VIX", "CME:NQ", "BITSTAMP:BTCUSD"} {
		for _, tf := range []string{"1m", "2h", "1D", "3M"} {
			var r struct {
				T []int64 `json:"t"`
			}
			if s := call("GET", "/api/bars?limit=500&symbol="+sym+"&tf="+tf, "", &r); s != 200 || len(r.T) < 30 {
				t.Errorf("%s %s = %d, %d bars", sym, tf, s, len(r.T))
			}
		}
	}
	var found struct {
		Results []struct{ Symbol string }
	}
	if call("GET", "/api/search?q=nvid", "", &found); len(found.Results) != 1 || found.Results[0].Symbol != "US:NVDA" {
		t.Errorf("search: %+v", found)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(url, "http")+"/ws", &websocket.DialOptions{
		HTTPHeader: http.Header{"Cookie": {cookie.Name + "=" + cookie.Value}, "Origin": {url}}})
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	ws.SetReadLimit(8 << 20)
	for _, m := range []string{
		`{"type":"sub_chart","chart":"a","symbol":"US:TEST","tf":"1m"}`,
		`{"type":"sub_chart","chart":"b","symbol":"CME:NQ","tf":"5m"}`,
		`{"type":"sub_indicators","chart":"b","indicators":[{"key":"e","id":"lib:supertrend"}]}`,
		`{"type":"sub_quotes","symbols":["US:AAPL","BITSTAMP:BTCUSD"]}`,
	} {
		if err := ws.Write(ctx, websocket.MessageText, []byte(m)); err != nil {
			t.Fatal(err)
		}
	}
	want := map[string]bool{"bar US:TEST": true, "bar CME:NQ": true, "indicator_update CME:NQ": true, "quote": true}
	for len(want) > 0 {
		_, b, err := ws.Read(ctx)
		if err != nil {
			t.Fatalf("still missing %v: %v", want, err)
		}
		var m struct{ Type, Symbol string }
		_ = json.Unmarshal(b, &m)
		delete(want, strings.TrimSpace(m.Type+" "+m.Symbol))
		if strings.HasPrefix(m.Type, "quote") {
			delete(want, "quote")
		}
	}

	// An alert, set off by a pushed price.
	if s := call("POST", "/__fixture/price", `{"symbol":"US:TEST","price":100}`, nil); s != 200 {
		t.Fatalf("push = %d", s)
	}
	if s := call("POST", "/api/alerts", `{"symbol":"US:TEST","conditions":[{"left":{"type":"price"},"op":"crossing_up","right":{"type":"value","value":120}}],
		"message":"{{ticker}} {{close}}","notify":{"popup":true,"webhook":{"url":"http://hooks.example.com/a"}}}`, nil); s != 201 {
		t.Fatalf("alert = %d", s)
	}
	time.Sleep(500 * time.Millisecond) // the feed begins with the 100
	call("POST", "/__fixture/price", `{"symbol":"US:TEST","price":130}`, nil)
	var got struct{ Hooks []hook }
	for deadline := time.Now().Add(5 * time.Second); len(got.Hooks) == 0 && time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
		call("GET", "/__fixture/hooks", "", &got)
	}
	if len(got.Hooks) != 1 || got.Hooks[0].Body != "TEST 130" || got.Hooks[0].URL != "http://hooks.example.com/a" {
		t.Errorf("hooks: %+v", got.Hooks)
	}
}
