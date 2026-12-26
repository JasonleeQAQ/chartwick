package app

import (
	"bytes"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"chartwick/internal/extras"
	"chartwick/internal/fixture"
	"chartwick/internal/provider"
)

// offline are the options of a server on made-up markets that asks nobody.
func offline(data string, folder *extras.Folder) Options {
	prov := fixture.New(fixture.DefaultNow, 0)
	stocks, dates, desk := fixture.StockSource{P: prov}, fixture.CalendarSource{P: prov}, &fixture.NewsDesk{P: prov}
	o := Options{
		DataDir: data, Extras: folder, Provider: func(string) provider.Provider { return prov }, Now: prov.Now, NoLogos: true, MarketsPause: -1,
		Events: fixture.EventSource{P: prov, Desk: desk}, Company: fixture.CompanySource{P: prov, Desk: desk}, News: desk, Economy: fixture.MacroSource{P: prov},
		Markets: stocks, Coins: stocks, Pools: stocks, Abroad: stocks, Calendar: dates, Yields: dates.Yields, World: fixture.WorldSource{P: prov},
		Options: fixture.OptionSource{P: prov}, OldRates: fixture.OldRates, Derivs: fixture.Derivs{},
	}
	o.Auth.ArgonTime, o.Auth.ArgonMemoryKiB = 1, 1024
	return o
}

// A folder that is not there, or none at all, is no reason not to start.
func TestStartsWithoutExtras(t *testing.T) {
	missing, err := extras.Open(filepath.Join(t.TempDir(), "missing"))
	if err == nil {
		t.Fatal("no error for a missing folder")
	}
	for name, folder := range map[string]*extras.Folder{"missing": missing, "nil": nil} {
		a, err := New(offline(t.TempDir(), folder))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		w := httptest.NewRecorder()
		a.Handler.ServeHTTP(w, httptest.NewRequest("GET", "/api/health", nil))
		if w.Code != 200 {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
		a.Close()
	}
}

// A site is a server on the sample folder with somebody signed in.
type site struct {
	t       *testing.T
	a       *App
	folder  *extras.Folder
	ts      *httptest.Server
	cookies []*http.Cookie
}

const samplePassword = "a-long-password-1"

func openSite(t *testing.T, data string) *site {
	t.Helper()
	folder, err := extras.Open(filepath.Join("..", "extras", "testdata", "sample"))
	if err != nil {
		t.Fatal(err)
	}
	a, err := New(offline(data, folder))
	if err != nil {
		t.Fatal(err)
	}
	s := &site{t: t, a: a, folder: folder, ts: httptest.NewServer(a.Handler)}
	path, body := "/api/login", map[string]string{"password": samplePassword}
	if a.Auth.NeedsSetup() {
		path, body = "/api/setup", map[string]string{"code": a.Auth.SetupCode(), "password": samplePassword}
	}
	resp, text := s.call("POST", path, body, nil)
	if s.cookies = resp.Cookies(); resp.StatusCode != 200 || len(s.cookies) == 0 {
		t.Fatalf("%s: %d %s", path, resp.StatusCode, text)
	}
	return s
}

func (s *site) close() {
	s.ts.Close()
	s.a.Close()
}

func (s *site) call(method, path string, in any, headers map[string]string) (*http.Response, string) {
	s.t.Helper()
	var body io.Reader
	if in != nil {
		data, _ := json.Marshal(in)
		body = bytes.NewReader(data)
	}
	req, _ := http.NewRequest(method, s.ts.URL+path, body)
	req.Header.Set("Origin", s.ts.URL)
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	for _, c := range s.cookies {
		req.AddCookie(c)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		s.t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	return resp, string(data)
}

func (s *site) read(path string, out any) {
	s.t.Helper()
	resp, text := s.call("GET", path, nil, nil)
	if err := json.Unmarshal([]byte(text), out); resp.StatusCode != 200 || err != nil {
		s.t.Fatalf("%s: %d %.300s %v", path, resp.StatusCode, text, err)
	}
}

type lists struct {
	Watchlists []struct {
		Name     string
		Sections []struct {
			Name    string
			Symbols []struct{ Symbol string }
		}
	}
}

type alertList struct {
	Alerts []struct{ ID, Symbol, Note, Name string }
}

func TestExtrasOfTheSample(t *testing.T) {
	data := t.TempDir()
	s := openSite(t, data)
	defer func() { s.close() }()

	var st lists
	s.read("/api/state", &st)
	if len(st.Watchlists) != 1 || st.Watchlists[0].Name != "Sample list" || len(st.Watchlists[0].Sections) != 2 || len(st.Watchlists[0].Sections[0].Symbols) != 4 ||
		st.Watchlists[0].Sections[1].Symbols[1].Symbol != "CME:NQ" {
		t.Errorf("the first list: %+v", st)
	}
	var al alertList
	s.read("/api/alerts", &al)
	if len(al.Alerts) != 1 || al.Alerts[0].Symbol != "US:AAPL" {
		t.Errorf("the first alerts: %+v", al)
	}

	var tags struct{ Pictures map[string]string }
	s.read("/api/logos", &tags)
	if got := slices.Sorted(maps.Keys(tags.Pictures)); !slices.Equal(got, []string{"BTC", "CME:NQ", "US:AAPL", "US:MSFT"}) {
		t.Errorf("pictures: %q", got)
	}
	// Fetching is off here, and they are shown all the same.
	for path, kind := range map[string]string{"/api/logo/US:AAPL": "image/svg+xml", "/api/logo/BTC?v=1": "image/svg+xml", "/api/logo/US%3AMSFT": "image/png", "/api/logo/CME:NQ": "image/svg+xml"} {
		resp, text := s.call("GET", path, nil, map[string]string{"Sec-Fetch-Dest": "image"})
		h := resp.Header
		if resp.StatusCode != 200 || h.Get("Content-Type") != kind || h.Get("X-Content-Type-Options") != "nosniff" || h.Get("ETag") == "" || text == "" {
			t.Errorf("%s: %d %v", path, resp.StatusCode, h)
		}
		again, _ := s.call("GET", path, nil, map[string]string{"Sec-Fetch-Dest": "image", "If-None-Match": h.Get("ETag")})
		if again.StatusCode != 304 {
			t.Errorf("%s again: %d", path, again.StatusCode)
		}
		if kind == "image/png" {
			continue
		}
		for _, h := range []http.Header{h, again.Header} {
			if csp := h.Get("Content-Security-Policy"); !strings.HasPrefix(csp, "default-src 'none'; ") || !strings.Contains(csp, "sandbox") || strings.Contains(csp, "script-src") || h.Get("Vary") == "" {
				t.Errorf("%s: a script could run: %v", path, h)
			}
		}
		for _, to := range []string{"document", "iframe", "object", "embed", "empty"} {
			if resp, text := s.call("GET", path, nil, map[string]string{"Sec-Fetch-Dest": to, "If-None-Match": h.Get("ETag")}); resp.StatusCode != 403 || strings.Contains(text, "<svg") {
				t.Errorf("%s as %s: %d", path, to, resp.StatusCode)
			}
		}
	}
	for _, path := range []string{"/api/logo/US:NVDA", "/api/logo/US:AMZN", "/api/logo/ETH"} {
		if resp, _ := s.call("GET", path, nil, nil); resp.StatusCode != 204 {
			t.Errorf("%s: %d", path, resp.StatusCode)
		}
	}

	var cat struct {
		Indicators []struct{ ID, Name, Kind, Error string }
	}
	s.read("/api/indicators", &cat)
	var ids []string
	for _, i := range cat.Indicators {
		if i.Kind == "extra" {
			ids = append(ids, i.ID+" "+i.Name)
			if (i.Error != "") != (i.ID == "extra:broken") {
				t.Errorf("%s: error %q", i.ID, i.Error)
			}
		}
	}
	if want := []string{"extra:broken broken", "extra:midline Midline of the sample", "extra:two-averages Two averages of the sample"}; !slices.Equal(ids, want) {
		t.Errorf("scripts: %q", ids)
	}
	for _, id := range []string{"extra:midline", "extra:two-averages", "extra:old-range"} {
		resp, text := s.call("POST", "/api/indicator/run", map[string]any{"id": id, "symbol": "US:AAPL", "tf": "1D"}, nil)
		if resp.StatusCode != 200 || !strings.Contains(text, `"inputs":[{`) {
			t.Errorf("%s: %d %.200s", id, resp.StatusCode, text)
		}
		var source struct{ Source string }
		if s.read("/api/indicators/"+id+"/source", &source); !strings.HasPrefix(source.Source, "//@version=6") {
			t.Errorf("%s: no source to copy", id)
		}
		on := map[string]any{"type": "plot", "indicatorId": id, "plot": 0}
		alert := map[string]any{"symbol": "US:AAPL", "tf": "1D", "trigger": "once", "name": "On " + id, "conditions": []any{map[string]any{"left": on, "op": "crossing", "right": map[string]any{"type": "value", "value": 1e6}}}}
		if resp, text := s.call("POST", "/api/alerts", alert, nil); resp.StatusCode/100 != 2 {
			t.Errorf("an alert on %s: %d %s", id, resp.StatusCode, text)
		}
		// They are read only.
		if resp, _ := s.call("PUT", "/api/scripts/"+id, map[string]string{"name": "x", "source": "plot(close)"}, nil); resp.StatusCode != 404 {
			t.Errorf("%s can be written: %d", id, resp.StatusCode)
		}
		if resp, _ := s.call("DELETE", "/api/scripts/"+id, nil, nil); resp.StatusCode != 404 {
			t.Errorf("%s can be deleted: %d", id, resp.StatusCode)
		}
	}

	problems := strings.Join(s.folder.Problems(), "\n")
	for _, want := range []string{
		"logos/US_NVDA.svg: ", "logos/US_AMZN.png: ", "logos/no name for a symbol.svg: ", "indicators/a name with spaces.pine: ", "indicators/broken.pine: does not compile, line 3: ",
		"seed/watchlist.txt: no symbol, left out: line 11", "seed/alerts.json: alert 2 left out, ",
	} {
		if !strings.Contains(problems, want) {
			t.Errorf("no %q in\n%s", want, problems)
		}
	}

	// What was changed since stays: the folder gives nothing twice.
	var state map[string]any
	s.read("/api/state", &state)
	state["watchlists"].([]any)[0].(map[string]any)["name"] = "Changed"
	if resp, text := s.call("PUT", "/api/state", state, nil); resp.StatusCode != 200 {
		t.Fatalf("saving: %d %s", resp.StatusCode, text)
	}
	if resp, _ := s.call("DELETE", "/api/alerts/"+al.Alerts[0].ID, nil, nil); resp.StatusCode != 200 {
		t.Fatalf("deleting: %d", resp.StatusCode)
	}
	s.close()
	s = openSite(t, data)
	s.read("/api/state", &st)
	s.read("/api/alerts", &al)
	if len(st.Watchlists) != 1 || st.Watchlists[0].Name != "Changed" || len(al.Alerts) != 3 {
		t.Errorf("after a new start: %+v %+v", st, al)
	}
}

// Where there is any data the folder adds nothing to it, also where one of the
// two files is not there.
func TestExtrasNeverTouchData(t *testing.T) {
	for _, kept := range []string{"state.json", "alerts.json"} {
		data := t.TempDir()
		a, err := New(offline(data, nil))
		if err != nil {
			t.Fatal(err)
		}
		a.Close()
		for _, name := range []string{"state.json", "alerts.json"} {
			if name != kept {
				if err := os.Remove(filepath.Join(data, name)); err != nil {
					t.Fatal(err)
				}
			}
		}
		before, err := os.ReadFile(filepath.Join(data, kept))
		if err != nil {
			t.Fatal(err)
		}
		s := openSite(t, data)
		var st lists
		var al alertList
		s.read("/api/state", &st)
		s.read("/api/alerts", &al)
		s.close()
		if len(al.Alerts) != 0 || len(st.Watchlists) != 1 || st.Watchlists[0].Name == "Sample list" {
			t.Errorf("with %s: %+v %+v", kept, st, al)
		}
		after, err := os.ReadFile(filepath.Join(data, kept))
		if err != nil || kept == "alerts.json" && !bytes.Equal(before, after) {
			t.Errorf("%s was written: %v\n%s\n%s", kept, err, before, after)
		}
	}
}
