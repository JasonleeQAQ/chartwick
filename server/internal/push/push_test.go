package push

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"chartwick/internal/safehttp"
)

// world is a push service on this machine, the sessions and the clock.
type world struct {
	t   *testing.T
	srv *httptest.Server
	dir string

	mu       sync.Mutex
	got      []message
	answer   func(path string) int
	now      time.Time
	sessions map[string]time.Time
	hold     chan struct{} // when set, answers wait for it
}

type message struct {
	path   string
	header http.Header
	host   string
	body   []byte
}

func newWorld(t *testing.T) *world {
	w := &world{t: t, dir: t.TempDir(), now: time.Now(), sessions: map[string]time.Time{}, answer: func(string) int { return 201 }}
	w.srv = httptest.NewTLSServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		w.mu.Lock()
		w.got = append(w.got, message{r.URL.Path, r.Header, r.Host, body})
		code, hold := w.answer(r.URL.Path), w.hold
		w.mu.Unlock()
		if hold != nil {
			<-hold
		}
		if code == http.StatusFound {
			rw.Header().Set("Location", "https://fcm.googleapis.com/elsewhere")
		}
		rw.WriteHeader(code)
	}))
	t.Cleanup(w.srv.Close)
	return w
}

func (w *world) LookupNetIP(context.Context, string, string) ([]netip.Addr, error) {
	return []netip.Addr{netip.MustParseAddr("93.184.215.14")}, nil
}

func (w *world) clock() time.Time {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.now
}

func (w *world) pass(d time.Duration) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.now = w.now.Add(d)
}

func (w *world) session(id string, d time.Duration) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if d == 0 {
		delete(w.sessions, id)
	} else {
		w.sessions[id] = w.now.Add(d)
	}
}

func (w *world) open() *Manager {
	w.t.Helper()
	m, err := Open(Config{
		DataDir: w.dir, Now: w.clock, Pauses: []time.Duration{0, time.Millisecond, time.Millisecond},
		SessionEnds: func(id string) (time.Time, bool) {
			w.mu.Lock()
			defer w.mu.Unlock()
			at, ok := w.sessions[id]
			return at, ok && at.After(w.now)
		},
		Client: safehttp.New(safehttp.Config{
			Resolver: w, RootTLS: &tls.Config{InsecureSkipVerify: true}, PerHost: safehttp.Rate{Burst: 1000}, Total: safehttp.Rate{Burst: 1000},
			Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, network, w.srv.Listener.Addr().String())
			},
		}),
	})
	if err != nil {
		w.t.Fatal(err)
	}
	w.t.Cleanup(m.Close)
	return m
}

func (w *world) messages() []message {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]message{}, w.got...)
}

// wait gives the messages once there are n, and fails if more come.
func (w *world) wait(n int) []message {
	w.t.Helper()
	for range 400 {
		if len(w.messages()) >= n {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	time.Sleep(20 * time.Millisecond)
	got := w.messages()
	if len(got) != n {
		w.t.Fatalf("%d messages, want %d", len(got), n)
	}
	return got
}

func (b browser) note(t *testing.T, m message) note {
	t.Helper()
	var n note
	if err := json.Unmarshal(b.read(t, m.body), &n); err != nil {
		t.Fatal(err)
	}
	return n
}

const google = "https://fcm.googleapis.com/fcm/send/"

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestAnAlertReachesEveryDevice(t *testing.T) {
	w := newWorld(t)
	m := w.open()
	a, b := newBrowser(t), newBrowser(t)
	w.session("a", 48*time.Hour)
	w.session("b", 48*time.Hour)
	must(t, m.Set("a", a.subscription(google+"a"), false))
	zh := b.subscription("https://web.push.apple.com/b")
	zh.Lang = "zh-CN"
	must(t, m.Set("b", zh, false))
	m.Tell(Alert{ID: "ev_1", Symbol: "US:TEST", TF: "1h", Message: "TEST crossing 60", At: 1000})
	for _, got := range w.wait(2) {
		h := got.header
		if h.Get("Content-Encoding") != "aes128gcm" || h.Get("Ttl") != "43200" || h.Get("Urgency") != "high" {
			t.Errorf("headers %v", h)
		}
		checkToken(t, h.Get("Authorization"), "https://"+got.host, w.clock())
		if strings.Contains(string(got.body), "TEST") {
			t.Error("the text can be read on its way")
		}
		who, want := a, note{Title: "Alert: TEST", Body: "TEST crossing 60\nTEST 1h", Tag: "ev_1", At: 1000, Lang: "en", Open: "alert"}
		if got.path == "/b" {
			who, want.Title, want.Lang = b, "提醒：TEST", "zh"
		}
		if n := who.note(t, got); n != want {
			t.Errorf("%s got %+v", got.path, n)
		}
	}
	list := m.Devices()
	if len(list) != 2 || list[0].SentAt == 0 || list[0].Error != "" {
		t.Errorf("devices %+v", list)
	}
	if out, _ := json.Marshal(list); strings.Contains(string(out), "fcm/send") {
		t.Errorf("the list names an address: %s", out)
	}
}

func TestManyAtOnceAreFewMessages(t *testing.T) {
	w := newWorld(t)
	w.hold = make(chan struct{})
	m := w.open()
	b := newBrowser(t)
	w.session("a", 48*time.Hour)
	must(t, m.Set("a", b.subscription(google+"a"), false))
	m.Tell(Alert{ID: "first", Symbol: "US:A", Message: "x"})
	for len(w.messages()) == 0 {
		time.Sleep(time.Millisecond)
	}
	for i := range 40 {
		m.Tell(Alert{ID: fmt.Sprint("ev_", i), Name: fmt.Sprint("n", i), Message: "text\nmore"})
	}
	close(w.hold)
	got := w.wait(2)
	n := b.note(t, got[1])
	if n.Title != "40 alerts" || n.Open != "log" || !strings.HasPrefix(n.Body, "n39 · text\nn38 · text\n") || strings.Count(n.Body, "\n") != maxLines {
		t.Errorf("%+v", n)
	}
}

func TestFewTriesAndOnlyWhereTheyHelp(t *testing.T) {
	for code, tries := range map[int]int{201: 1, 429: 3, 500: 3, 503: 3, 400: 1, 403: 1, 413: 1, 302: 1, 404: 1, 410: 1} {
		w := newWorld(t)
		w.answer = func(string) int { return code }
		m := w.open()
		w.session("a", 48*time.Hour)
		must(t, m.Set("a", newBrowser(t).subscription(google+"a"), false))
		m.Tell(Alert{ID: "1"})
		w.wait(tries)
		list := m.Devices()
		if gone := code == 404 || code == 410; gone != (len(list) == 0) {
			t.Errorf("%d: devices %+v", code, list)
		} else if !gone && (list[0].Error == "") != (code == 201) {
			t.Errorf("%d: %+v", code, list[0])
		}
		if data, _ := os.ReadFile(filepath.Join(w.dir, fileName)); (code == 404 || code == 410) && strings.Contains(string(data), google) {
			t.Errorf("%d: the address is still in the file", code)
		}
	}
}

func TestSigningOutEndsPush(t *testing.T) {
	w := newWorld(t)
	m := w.open()
	b := newBrowser(t)
	w.session("a", 48*time.Hour)
	must(t, m.Set("a", b.subscription(google+"a"), false))
	w.session("a", 0) // signed out; nobody has told m
	m.Tell(Alert{ID: "1"})
	w.wait(0)
	if n := len(m.Devices()); n != 0 {
		t.Errorf("%d devices", n)
	}
	w.session("b", 48*time.Hour)
	if err := m.Set("b", b.subscription(google+"a"), true); !errors.Is(err, ErrNotFound) {
		t.Errorf("a device that was signed out went on by itself: %v", err)
	}
	if err := m.Set("nobody", b.subscription(google+"a"), false); !errors.Is(err, ErrNotFound) {
		t.Errorf("without a session: %v", err)
	}
}

func TestASessionThatEndsByItself(t *testing.T) {
	w := newWorld(t)
	m := w.open()
	b := newBrowser(t)
	w.session("a", 48*time.Hour)
	must(t, m.Set("a", b.subscription(google+"a"), false))
	m.Check()
	w.wait(0)
	w.pass(25 * time.Hour)
	m.Check()
	m.Check()
	if n := b.note(t, w.wait(1)[0]); n.Tag != "ending" || !n.Silent {
		t.Errorf("before the end: %+v", n)
	}
	w.session("a", 48*time.Hour) // it was used
	m.Check()
	w.pass(49 * time.Hour)
	m.Check()
	m.Tell(Alert{ID: "1"})
	if n := b.note(t, w.wait(2)[1]); n.Tag != "ended" {
		t.Errorf("at the end: %+v", n)
	}
	if n := len(m.Devices()); n != 0 {
		t.Errorf("%d devices after the end", n)
	}
	// The same browser signs in again: its page asks to go on.
	m.Close()
	m = w.open()
	w.session("b", 48*time.Hour)
	must(t, m.Set("b", b.subscription(google+"a"), true))
	m.Tell(Alert{ID: "2"})
	if n := b.note(t, w.wait(3)[2]); n.Tag != "2" {
		t.Errorf("after signing in: %+v", n)
	}
}

func TestOneDeviceForEachSession(t *testing.T) {
	w := newWorld(t)
	m := w.open()
	b := newBrowser(t)
	w.session("a", 48*time.Hour)
	w.session("b", 72*time.Hour)
	must(t, m.Set("a", b.subscription(google+"1"), false))
	must(t, m.Set("a", b.subscription(google+"2"), true))  // the browser has another address
	must(t, m.Set("b", b.subscription(google+"2"), false)) // and another session
	if list := m.Devices(); len(list) != 1 || list[0].ID != "b" {
		t.Fatalf("devices %+v", list)
	}
	w.session("c", 72*time.Hour)
	m.Keep("b", "c")
	w.session("b", 0)
	m.Check()
	m.Tell(Alert{ID: "1"})
	if got := w.wait(1); got[0].path != "/fcm/send/2" {
		t.Errorf("sent to %s", got[0].path)
	}
	must(t, m.Remove("c"))
	if err := m.Remove("c"); !errors.Is(err, ErrNotFound) {
		t.Errorf("removed twice: %v", err)
	}
	m.Tell(Alert{ID: "2"})
	w.wait(1)
	must(t, m.Set("c", b.subscription(google+"3"), false))
	m.Keep("", "")
	if n := len(m.Devices()); n != 0 {
		t.Errorf("%d devices after all sessions ended", n)
	}
}

func TestTest(t *testing.T) {
	w := newWorld(t)
	m := w.open()
	b := newBrowser(t)
	w.session("a", 48*time.Hour)
	must(t, m.Set("a", b.subscription(google+"a"), false))
	res, err := m.Test(t.Context(), "a")
	if n := b.note(t, w.wait(1)[0]); err != nil || !res.OK || n.Tag != "test" || n.Silent {
		t.Errorf("%+v %v %+v", res, err, n)
	}
	w.answer = func(string) int { return 410 }
	if res, err := m.Test(t.Context(), "a"); err != nil || !Gone(res) || len(m.Devices()) != 0 {
		t.Errorf("gone: %+v %v", res, err)
	}
	if _, err := m.Test(t.Context(), "a"); !errors.Is(err, ErrNotFound) {
		t.Errorf("nobody: %v", err)
	}
}

func TestBadSubscriptions(t *testing.T) {
	w := newWorld(t)
	m := w.open()
	w.session("a", 48*time.Hour)
	good := newBrowser(t).subscription(google + "a")
	for name, change := range map[string]func(*Subscription){
		"address":     func(s *Subscription) { s.Endpoint = "https://evil.example/x" },
		"no key":      func(s *Subscription) { s.Key = "" },
		"not a point": func(s *Subscription) { s.Key = b64.EncodeToString(append([]byte{4}, make([]byte, 64)...)) },
		"secret":      func(s *Subscription) { s.Secret = "AAAA" },
	} {
		s := good
		change(&s)
		if err := m.Set("a", s, false); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if len(m.Devices()) != 0 {
		t.Error("one was taken")
	}
	// What is on disk is checked like what a browser sends.
	must(t, m.Set("a", good, false))
	m.Close()
	path := filepath.Join(w.dir, fileName)
	data, err := os.ReadFile(path)
	must(t, err)
	must(t, os.WriteFile(path, []byte(strings.ReplaceAll(string(data), "fcm.googleapis.com", "evil.example")), 0o600))
	if m = w.open(); len(m.Devices()) != 0 {
		t.Error("an address in the file was not checked")
	}
}

func TestAQuietAlertComesWithoutASound(t *testing.T) {
	quiet, loud := Alert{ID: "a", Silent: true}, Alert{ID: "b"}
	if n := alertNote(quiet, "en"); !n.Silent || n.urgent {
		t.Errorf("a quiet one: %+v", n)
	}
	if n := alertNote(loud, "en"); n.Silent || !n.urgent {
		t.Errorf("a loud one: %+v", n)
	}
	if n := manyNote([]Alert{quiet, quiet}, "en"); !n.Silent || n.urgent {
		t.Errorf("quiet ones: %+v", n)
	}
	if n := manyNote([]Alert{quiet, loud}, "en"); n.Silent || !n.urgent {
		t.Errorf("a loud one among them: %+v", n)
	}
}
