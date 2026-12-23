package logos

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"chartwick/internal/fetch"
)

// world is the outside as the tests have it.
type world struct {
	mu    sync.Mutex
	asked []string
	ts    *httptest.Server
	conf  Config
	clock time.Time
}

func (w *world) count() int {
	w.mu.Lock()
	defer w.mu.Unlock()
	return len(w.asked)
}

func newWorld(t *testing.T, answer http.HandlerFunc) *world {
	t.Helper()
	w := &world{clock: time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)}
	w.ts = httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		w.mu.Lock()
		w.asked = append(w.asked, r.URL.Path)
		w.mu.Unlock()
		answer(rw, r)
	}))
	t.Cleanup(w.ts.Close)
	host := func() *fetch.Host {
		h := fetch.New(w.ts.URL, 0, time.Hour)
		h.Client = client()
		return h
	}
	w.conf = Config{
		Dir: filepath.Join(t.TempDir(), "logos"), Now: func() time.Time { return w.clock }, hosts: map[string]*fetch.Host{iconsHost: host(), filesHost: host(), sites[0]: host()},
		Name: func(symbol string) (string, bool, error) {
			switch symbol {
			case "US:ZZFUND":
				return "iShares Something ETF", true, nil
			case "US:ZZOTHER":
				return "Nobody's ETF", true, nil
			case "US:ZZSHARE", "US:ZZWRONG":
				return "Example Widgets, Inc. - Class A Common Stock", false, nil
			case "US:ZZDOWN":
				return "", false, errors.New("no list")
			}
			return "", false, nil
		},
		Website: func(_ context.Context, symbol string) (string, string, error) {
			if symbol == "US:ZZWRONG" {
				return "Exemplary Gadgets Corp", "https://www.gadgets.example", nil
			}
			return "Example Widgets Inc", "https://ir.widgets.example/about", nil
		},
	}
	return w
}

func (w *world) open(t *testing.T) *Service {
	t.Helper()
	s, err := Open(w.conf)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

func ask(t *testing.T, s *Service, symbol string) Answer {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return s.Logo(ctx, symbol)
}

func TestLogoIsKept(t *testing.T) {
	picture := pngOf(t, paint(64, 64, red, white, 20))
	w := newWorld(t, func(rw http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/ip3/ishares.com") || r.URL.Path == "/ip3/www.widgets.example.ico" {
			_, _ = rw.Write(picture)
			return
		}
		http.NotFound(rw, r)
	})
	s := w.open(t)
	a := ask(t, s, "US:ZZFUND")
	if a.State != Found || len(a.PNG) == 0 || !fileName.MatchString(a.Tag) {
		t.Fatalf("a fund: %v, %d bytes, %q", a.State, len(a.PNG), a.Tag)
	}
	// ir., www.ir., widgets.example, www.widgets.example
	if a := ask(t, s, "US:ZZSHARE"); a.State != Found || w.count() != 5 {
		t.Fatalf("a share by its profile: %v after %v", a.State, w.asked)
	}
	for symbol, want := range map[string]State{
		"US:ZZWRONG": None, "US:ZZOTHER": None, "US:ZZNEVER": None, "KRX:999999": None, "US:ZZDOWN": Later,
	} {
		if a := ask(t, s, symbol); a.State != want {
			t.Errorf("%s: %v, want %v", symbol, a.State, want)
		}
	}
	if w.count() != 5 {
		t.Errorf("asked for what is not to be asked for: %v", w.asked)
	}
	s.Close()
	s = w.open(t)
	if a := ask(t, s, "US:ZZFUND"); a.State != Found || w.count() != 5 {
		t.Errorf("after a restart: %v, asked %d times", a.State, w.count())
	}
	if a := ask(t, s, "US:ZZWRONG"); a.State != None {
		t.Errorf("a miss after a restart: %v", a.State)
	}
	// An old picture is shown while it is asked for again.
	w.clock = w.clock.Add(foundAge + time.Hour)
	if a := ask(t, s, "US:ZZFUND"); a.State != Found {
		t.Errorf("an old one: %v", a.State)
	}
	for i := 0; i < 500 && w.count() < 6; i++ {
		time.Sleep(10 * time.Millisecond)
	}
	s.Close()
	if w.count() != 6 {
		t.Errorf("an old one was asked for %d times", w.count()-5)
	}
}

func TestLogoMissIsRemembered(t *testing.T) {
	w := newWorld(t, http.NotFound)
	s := w.open(t)
	for _, c := range []struct {
		wait time.Duration
		asks bool
		want State
	}{{0, true, Later}, {5 * time.Minute, false, Later}, {time.Hour, true, Later}, {time.Hour, false, Later}, {6 * time.Hour, true, Later}, {49 * time.Hour, true, None}, {noneAge - time.Hour, false, None}, {2 * time.Hour, true, None}} {
		w.clock = w.clock.Add(c.wait)
		before := w.count()
		if a := ask(t, s, "US:ZZFUND"); a.State != c.want {
			t.Fatalf("after %v: %v", c.wait, a.State)
		}
		if asked := w.count() > before; asked != c.asks {
			t.Errorf("after another %v: asked = %v", c.wait, asked)
		}
	}
}

func TestLogoHostile(t *testing.T) {
	good := pngOf(t, paint(64, 64, red, white, 20))
	other := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, _ *http.Request) { _, _ = rw.Write(good) }))
	defer other.Close()
	for name, c := range map[string]struct {
		answer http.HandlerFunc
		want   State
	}{
		"html":             {func(rw http.ResponseWriter, _ *http.Request) { fmt.Fprint(rw, "<html>sign in</html>") }, None},
		"bomb":             {func(rw http.ResponseWriter, _ *http.Request) { _, _ = rw.Write(claims(good, 40000, 40000)) }, None},
		"redirect outside": {func(rw http.ResponseWriter, r *http.Request) { http.Redirect(rw, r, other.URL, http.StatusFound) }, Later},
		"endless": {func(rw http.ResponseWriter, _ *http.Request) {
			for {
				if _, err := rw.Write(good); err != nil {
					return
				}
			}
		}, Later},
		"error": {func(rw http.ResponseWriter, _ *http.Request) { rw.WriteHeader(http.StatusInternalServerError) }, Later},
	} {
		w := newWorld(t, c.answer)
		s := w.open(t)
		if a := ask(t, s, "US:ZZFUND"); a.State != c.want || a.PNG != nil {
			t.Errorf("%s: %v, want %v", name, a.State, c.want)
		}
		before := w.count()
		if ask(t, s, "US:ZZFUND"); w.count() != before {
			t.Errorf("%s: asked again at once", name)
		}
	}
}

func TestLogoSecondStep(t *testing.T) {
	picture := ico(pngOf(t, paint(64, 64, red, white, 20)))
	w := newWorld(t, func(rw http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/static/favicon.ico" {
			_, _ = rw.Write(picture)
			return
		}
		http.NotFound(rw, r)
	})
	if a := ask(t, w.open(t), "US:BABA"); a.State != Found || w.count() != 2 {
		t.Errorf("%v after %v", a.State, w.asked)
	}
}

func TestLogoRefusalRestsTheHost(t *testing.T) {
	w := newWorld(t, func(rw http.ResponseWriter, _ *http.Request) { rw.WriteHeader(http.StatusTooManyRequests) })
	s := w.open(t)
	for _, symbol := range []string{"US:ZZFUND", "US:ZZSHARE", "US:AAPL", "US:AMZN"} {
		if a := ask(t, s, symbol); a.State != Later {
			t.Errorf("%s: %v", symbol, a.State)
		}
	}
	if w.count() != 1 {
		t.Errorf("asked %d times after a refusal", w.count()-1)
	}
}

func TestRedirects(t *testing.T) {
	check := client().CheckRedirect
	via := []*http.Request{{}}
	for address, ok := range map[string]bool{
		"https://thumb.wikimedia.org/a.png": true, "https://upload.wikimedia.org/a.png": true,
		"http://upload.wikimedia.org/a.png": false, "https://upload.wikimedia.org:444/a.png": false,
		"https://upload.wikimedia.org.evil.example/a.png": false, "https://127.0.0.1/": false, "file:///etc/passwd": false,
	} {
		req, _ := http.NewRequest(http.MethodGet, address, nil)
		if err := check(req, via); (err == nil) != ok {
			t.Errorf("%s: %v", address, err)
		}
	}
	req, _ := http.NewRequest(http.MethodGet, "https://thumb.wikimedia.org/a.png", nil)
	if check(req, make([]*http.Request, 4)) == nil {
		t.Error("redirects without end")
	}
}

func TestLogoCacheHasALimit(t *testing.T) {
	w := newWorld(t, http.NotFound)
	s := w.open(t)
	name := func(i int) string { return fmt.Sprintf("%032x", i) }
	for i := range 40 {
		s.kept.Marks[fmt.Sprintf("site:%d.example", i)] = &mark{File: name(i), Bytes: 1 << 20, Until: int64(i) * 1e6}
		if err := os.WriteFile(s.path(name(i)+".png"), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for i := range maxItems + 50 {
		s.kept.Plans[fmt.Sprintf("US:X%d", i)] = plan{}
	}
	s.trim()
	list, _ := filepath.Glob(s.path("*.png"))
	if len(list) != 27 || len(s.kept.Marks) != 27 || len(s.kept.Plans) != maxItems {
		t.Errorf("%d files, %d marks, %d plans", len(list), len(s.kept.Marks), len(s.kept.Plans))
	}
	if _, err := os.Stat(s.path(name(39) + ".png")); err != nil {
		t.Error("the newest went first")
	}
}

func TestLogoBrokenCache(t *testing.T) {
	w := newWorld(t, http.NotFound)
	if edition != 2 {
		t.Fatal("the texts below are of another edition")
	}
	_ = os.MkdirAll(w.conf.Dir, 0o700)
	for _, text := range []string{"{", `null`, `{"edition":2,"marks":{"site:ishares.com":null,"site:a.example":{"file":"../../secret","until":9999999999999}}}`,
		`{"edition":2,"tables":2,"marks":{"site:ishares.com":{"tries":-1},"site:b.example":{"bytes":-1}}}`} {
		if err := os.WriteFile(filepath.Join(w.conf.Dir, "index.json"), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		s := w.open(t)
		if len(s.kept.Marks) != 0 {
			t.Errorf("%s: kept %v", text, s.kept.Marks)
		}
		if a := ask(t, s, "US:ZZFUND"); a.State != Later {
			t.Errorf("%s: %v", text, a.State)
		}
		s.Close()
	}
}

// What the live server keeps when a new table comes: its pictures, but not that
// there was none of a symbol.
func TestLogoNewTables(t *testing.T) {
	w := newWorld(t, http.NotFound)
	picture, err := Make(pngOf(t, paint(64, 64, red, white, 20)))
	if err != nil {
		t.Fatal(err)
	}
	file, later := strings.Repeat("ab", 16), w.clock.Add(noneAge).UnixMilli()
	_ = os.MkdirAll(w.conf.Dir, 0o700)
	_ = os.WriteFile(filepath.Join(w.conf.Dir, file+".png"), picture, 0o600)
	text := fmt.Sprintf(`{"edition":%d,"plans":{"HKEX:00700":{"steps":[],"until":%d}},"marks":{"site:ishares.com":{"file":%q,"until":%d}}}`, edition, later, file, later)
	if err := os.WriteFile(filepath.Join(w.conf.Dir, "index.json"), []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	s := w.open(t)
	if a := ask(t, s, "US:ZZFUND"); a.State != Found || w.count() != 0 {
		t.Errorf("a kept picture: %v after %v", a.State, w.asked)
	}
	if ask(t, s, "HKEX:00700"); w.count() == 0 {
		t.Error("the old none is still believed")
	}
}

func TestPlansAreOfOneExchange(t *testing.T) {
	of := map[string][]string{}
	for k := range marks() {
		if exchange, code, ok := strings.Cut(k, ":"); ok {
			of[code] = append(of[code], exchange)
		} else if planOf(k) != "" || planOf("US:"+k) != "" {
			t.Errorf("the SEC's number %s is taken for a code", k)
		}
	}
	twice := 0
	for code, exchanges := range of {
		if planOf(code) != "" {
			t.Errorf("%s without its exchange has a plan", code)
		}
		if len(exchanges) > 1 {
			twice++
		}
		for _, other := range []string{"HKEX", "KRX", "TSE", "SSE", "SZSE", "NSE", "BSE", "BMFBOVESPA"} {
			if symbol := other + ":" + code; !slices.Contains(exchanges, other) && own[symbol] == "" && planOf(symbol) != "" {
				t.Errorf("%s has the plan of another exchange", symbol)
			}
		}
	}
	if twice == 0 {
		t.Error("no code is listed at two exchanges: the test shows nothing")
	}
	for _, p := range [][2]string{{"KRX:000660", "SZSE:000660"}, {"SZSE:000063", "KRX:000063"}, {"HKEX:00700", "US:00700"}, {"US:MU", "HKEX:MU"}} {
		if a, b := planOf(p[0]), planOf(p[1]); a == "" || a == b {
			t.Errorf("%s: %q, %s: %q", p[0], a, p[1], b)
		}
	}
}

func TestTables(t *testing.T) {
	check := func(from, plan string) {
		for _, step := range strings.Fields(plan) {
			kind, what, _ := strings.Cut(step, ":")
			name, licence, _ := strings.Cut(what, ";")
			switch {
			case step == "none":
			case kind == "at" && slices.ContainsFunc(sites, func(s string) bool { return strings.HasPrefix(what, s+"/") }):
			case kind == "site" && hostName.MatchString(what) && !others.MatchString(what):
			case kind == "file" && licence != "" && !strings.ContainsAny(name, "/?#%"):
			default:
				t.Errorf("%s: %q", from, step)
			}
		}
	}
	for symbol, p := range own {
		check(symbol, p)
	}
	for _, h := range houses {
		check(h.begins, h.plan)
	}
	if len(marks()) < 1000 {
		t.Errorf("only %d companies", len(marks()))
	}
	for k, p := range marks() {
		check(k, p)
	}
	if p := planOf("US:AAPL"); p != "site:apple.com site:apple.com.cn" && !strings.Contains(p, "site:apple.com") {
		t.Errorf("Apple: %q", p)
	}
	if planOfFund("SPDR Gold Shares") == "" || planOfFund("The Invesco Something") == "" || planOfFund("Nobody's") != "" || planOfFund("Rexford Fund") != "" {
		t.Error("houses of funds")
	}
}

func TestSameName(t *testing.T) {
	for _, c := range []struct {
		a, b string
		same bool
	}{
		{"Apple Inc.", "Apple Inc. - Common Stock", true},
		{"UP Fintech Holding Limited", "UP Fintech Holding Limited - American Depositary Shares", true},
		{"Circle Internet Group, Inc. Class A", "Circle Internet Group Inc", true},
		{"Zebra Technologies, Inc.", "ZEBRA TECHNOLOGIES INC", true},
		{"Meta Platforms, Inc.", "Roundhill Ball Metaverse ETF", false},
		{"Unity Software", "Unity Bancorp", false},
		{"", "Apple", false},
		{"The Company Inc.", "Holdings Ltd", false},
	} {
		if sameName(c.a, c.b) != c.same {
			t.Errorf("%q and %q: %v", c.a, c.b, !c.same)
		}
	}
}
