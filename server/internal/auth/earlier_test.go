package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const rightPassword = "correct-horse-battery"

// jar is a browser: one host, and no thought of the port.
type jar map[string]string

func (j jar) request(path string) *http.Request {
	r := httptest.NewRequest(http.MethodPost, path, nil)
	for name, value := range j {
		r.AddCookie(&http.Cookie{Name: name, Value: value})
	}
	return r
}

// take keeps what an answer sets, and checks the flags of each.
func (j jar) take(t *testing.T, rec *httptest.ResponseRecorder, secure bool) []*http.Cookie {
	t.Helper()
	list := rec.Result().Cookies()
	for _, c := range list {
		if !c.HttpOnly || c.Secure != secure || c.SameSite != http.SameSiteStrictMode || c.Path != "/" || c.Domain != "" || strings.HasPrefix(c.Name, "__Host-") != secure {
			t.Errorf("flags of %+v", c)
		}
		if c.MaxAge < 0 {
			delete(j, c.Name)
		} else {
			j[c.Name] = c.Value
		}
	}
	return list
}

type house struct {
	*Manager
	now *time.Time
	dir string
}

func openHouse(t *testing.T, dir, instance string, secure bool, now *time.Time) house {
	t.Helper()
	m, err := New(Config{DataDir: dir, Instance: instance, SecureCookies: secure, Now: func() time.Time { return *now }, Sleep: func(time.Duration) {}, ArgonTime: 1, ArgonMemoryKiB: 8 * 1024})
	if err != nil {
		t.Fatal(err)
	}
	if m.NeedsSetup() {
		if _, err := m.Setup("10.0.0.9", m.SetupCode(), rightPassword); err != nil {
			t.Fatal(err)
		}
	}
	return house{m, now, dir}
}

func (h house) login(t *testing.T) string {
	t.Helper()
	token, err := h.Login("10.0.0.1", rightPassword, "", "")
	if err != nil {
		t.Fatal(err)
	}
	return token
}

// earlierDevice is the cookie of a device as it was under the earlier name.
func (h house) earlierDevice(t *testing.T, number string, made time.Time) string {
	t.Helper()
	text, err := os.ReadFile(filepath.Join(h.dir, "device-secret"))
	if err != nil {
		t.Fatal(err)
	}
	secret, _ := hex.DecodeString(strings.TrimSpace(string(text)))
	mac := hmac.New(sha256.New, secret)
	fmt.Fprintf(mac, "openbar-known-device:%s:%d", number, made.Unix())
	return fmt.Sprintf("%s.%d.%x", number, made.Unix(), mac.Sum(nil))
}

func start() *time.Time {
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	return &now
}

var number = strings.Repeat("ab", 16)

func TestEarlierCookiesGoOn(t *testing.T) {
	for _, secure := range []bool{true, false} {
		prefix := map[bool]string{true: "__Host-"}[secure]
		now := start()
		h := openHouse(t, t.TempDir(), "", secure, now)
		token, made := h.login(t), now.Add(-300*24*time.Hour)
		browser := jar{prefix + "openbar_session": token, prefix + "openbar_device": h.earlierDevice(t, number, made)}
		*now = now.Add(5 * 24 * time.Hour)

		if r := browser.request("/"); !h.Authenticate(r) || h.SessionID(r) == "" || h.KnownDevice(r) != number {
			t.Fatalf("secure %v: not known by the earlier cookies", secure)
		}
		rec := httptest.NewRecorder()
		h.TakeOver(rec, browser.request("/"))
		set := browser.take(t, rec, secure)
		if len(set) != 2 || browser[prefix+"chartwick_session"] != token {
			t.Fatalf("secure %v: %+v", secure, set)
		}
		// Neither lasts longer than it did.
		if left := time.Duration(set[0].MaxAge) * time.Second; left != SessionTTL-5*24*time.Hour || !set[0].Expires.Equal(now.Add(left)) {
			t.Errorf("the session is kept for %v", left)
		}
		if left := time.Duration(set[1].MaxAge) * time.Second; left != KnownDeviceTTL-305*24*time.Hour {
			t.Errorf("the device is kept for %v", left)
		}
		// The new ones do alone, with the same count of wrong passwords.
		alone := jar{prefix + "chartwick_session": browser[prefix+"chartwick_session"], prefix + "chartwick_device": browser[prefix+"chartwick_device"]}
		if r := alone.request("/"); !h.Authenticate(r) || h.KnownDevice(r) != number {
			t.Error("not known by the new cookies alone")
		}
		// The earlier ones stay, and there is nothing more to do.
		if browser[prefix+"openbar_session"] != token {
			t.Error("the earlier cookie is gone")
		}
		rec = httptest.NewRecorder()
		h.TakeOver(rec, browser.request("/"))
		if again := rec.Result().Cookies(); len(again) != 0 {
			t.Errorf("a second time: %+v", again)
		}
		// Signing out ends the session, whatever the cookie is called.
		r := browser.request("/")
		for _, one := range h.Tokens(r) {
			if _, err := h.Logout(one); err != nil {
				t.Fatal(err)
			}
		}
		rec = httptest.NewRecorder()
		h.ClearSessionCookie(rec, r)
		browser.take(t, rec, secure)
		for _, name := range []string{"openbar_session", "chartwick_session"} {
			if _, has := browser[prefix+name]; has {
				t.Errorf("%s after signing out", name)
			}
			stolen := jar{prefix + name: token}
			rec = httptest.NewRecorder()
			if h.TakeOver(rec, stolen.request("/")); h.Authenticate(stolen.request("/")) || len(rec.Result().Cookies()) != 0 {
				t.Errorf("a copy of %s is good after signing out", name)
			}
		}
	}
}

func TestEarlierCookiesByTheSameChecks(t *testing.T) {
	now := start()
	h := openHouse(t, t.TempDir(), "", true, now)
	nobody := func(what string, j jar) {
		t.Helper()
		rec := httptest.NewRecorder()
		h.TakeOver(rec, j.request("/"))
		if h.Authenticate(j.request("/")) || h.KnownDevice(j.request("/")) != "" || len(rec.Result().Cookies()) != 0 {
			t.Errorf("%s is taken", what)
		}
	}
	token, device := h.login(t), h.earlierDevice(t, number, *now)
	nobody("a session without the prefix", jar{"openbar_session": token, "openbar_device": device})
	nobody("a made-up token", jar{"__Host-openbar_session": "made-up"})
	nobody("a changed device", jar{"__Host-openbar_device": strings.Replace(device, "ab", "ac", 1)})
	nobody("an earlier device under the new name", jar{"__Host-chartwick_device": device})
	nobody("a new device under the earlier name", jar{"__Host-openbar_device": h.deviceToken(number, now.Unix())})
	nobody("a device of the future", jar{"__Host-openbar_device": h.earlierDevice(t, number, now.Add(time.Hour))})
	nobody("a device of more than a year ago", jar{"__Host-openbar_device": h.earlierDevice(t, number, now.Add(-KnownDeviceTTL-time.Second))})

	browser := jar{"__Host-openbar_session": token}
	r := browser.request("/")
	if h.CheckOrigin(r) {
		t.Error("a request with the earlier cookie needs no Origin")
	}

	*now = now.Add(SessionIdleTTL)
	nobody("a session that was not used for a week", browser)

	token = h.login(t)
	for range int(SessionTTL / (24 * time.Hour)) { // used each day, by the earlier name
		if !h.Authenticate(jar{"__Host-openbar_session": token}.request("/")) {
			t.Fatal("over too early")
		}
		*now = now.Add(24 * time.Hour)
	}
	nobody("a session of a month ago", jar{"__Host-openbar_session": token})

	for what, end := range map[string]func(token string) error{
		"sign out":     func(token string) error { _, err := h.Logout(token); return err },
		"end all":      func(string) error { return h.LogoutAll() },
		"end that one": func(token string) error { _, err := h.EndSession(h.TokenSessionID(token)); return err },
		"the others":   func(string) error { _, err := h.EndOtherSessions(h.TokenSessionID(h.login(t))); return err },
		"new password": func(token string) error {
			_, err := h.ChangePassword("x", rightPassword, rightPassword, "")
			return err
		},
		"again by file": func(token string) error {
			_, err := h.Logout(token)
			h.Manager = openHouse(t, h.dir, "", true, now).Manager
			return err
		},
	} {
		token := h.login(t)
		if !h.Authenticate(jar{"__Host-openbar_session": token}.request("/")) {
			t.Fatal(what)
		}
		if err := end(token); err != nil {
			t.Fatal(what, err)
		}
		nobody("a session after "+what, jar{"__Host-openbar_session": token, "__Host-chartwick_session": token})
	}

	// A reset makes another secret, and devices are strangers.
	device = h.earlierDevice(t, number, *now)
	if _, _, err := Reset(h.dir); err != nil {
		t.Fatal(err)
	}
	h = openHouse(t, h.dir, "", true, now)
	nobody("a device from before a reset", jar{"__Host-openbar_device": device})
}

// The wrong passwords of a device count on when its cookie gets the new name.
func TestEarlierDeviceKeepsItsCount(t *testing.T) {
	now := start()
	h := openHouse(t, t.TempDir(), "", true, now)
	browser := jar{"__Host-openbar_device": h.earlierDevice(t, number, *now)}
	guess := func() error {
		_, err := h.Login("10.0.0.1", "a wrong password", "", h.KnownDevice(browser.request("/")))
		return err
	}
	for range 6 {
		if err := guess(); !errors.Is(err, ErrBadCredential) {
			t.Fatal(err)
		}
	}
	rec := httptest.NewRecorder()
	h.TakeOver(rec, browser.request("/"))
	browser.take(t, rec, true)
	delete(browser, "__Host-openbar_device")
	for range 4 {
		if err := guess(); !errors.Is(err, ErrBadCredential) {
			t.Fatal(err)
		}
	}
	if err := guess(); !errors.Is(err, ErrRateLimited) {
		t.Fatalf("the eleventh: %v", err)
	}
}

// After going back and forth between versions the browser may have one cookie of a session
// that is over and one of a session that lasts.
func TestOfTwoCookiesTheOneThatLasts(t *testing.T) {
	now := start()
	h := openHouse(t, t.TempDir(), "", true, now)
	over, lasts := h.login(t), h.login(t)
	if _, err := h.Logout(over); err != nil {
		t.Fatal(err)
	}
	browser := jar{"__Host-chartwick_session": over, "__Host-openbar_session": lasts}
	if r := browser.request("/"); !h.Authenticate(r) || h.SessionID(r) != h.TokenSessionID(lasts) {
		t.Fatal("signed out, though one session lasts")
	}
	rec := httptest.NewRecorder()
	h.TakeOver(rec, browser.request("/"))
	browser.take(t, rec, true)
	if browser["__Host-chartwick_session"] != lasts {
		t.Error("the new cookie is still that of the session that is over")
	}
	// Of two that last that of today counts, and a sign-in leaves only one.
	other := h.login(t)
	browser["__Host-chartwick_session"] = other
	if r := browser.request("/"); h.SessionID(r) != h.TokenSessionID(other) || len(h.Tokens(r)) != 2 {
		t.Error("the earlier cookie goes before that of today")
	}
	browser["__Host-openbar_device"] = h.earlierDevice(t, number, *now)
	rec = httptest.NewRecorder()
	h.SetSessionCookie(rec, browser.request("/"), other)
	h.SetKnownDeviceCookie(rec, browser.request("/"))
	browser.take(t, rec, true)
	if len(browser) != 2 || browser["__Host-chartwick_session"] != other || browser["__Host-chartwick_device"] == "" {
		t.Errorf("after signing in: %v", browser)
	}
}

// An instance is a second installation on the host, often with a copy of the
// data of the first.
func TestInstanceHasCookiesOfItsOwn(t *testing.T) {
	now := start()
	live := openHouse(t, t.TempDir(), "", true, now)
	token := live.login(t)
	browser := jar{"__Host-openbar_session": token, "__Host-openbar_device": live.earlierDevice(t, number, *now)}
	rec := httptest.NewRecorder()
	live.TakeOver(rec, browser.request("/"))
	browser.take(t, rec, true)
	before := fmt.Sprint(browser)

	dir := t.TempDir()
	if err := os.CopyFS(dir, os.DirFS(live.dir)); err != nil {
		t.Fatal(err)
	}
	try := openHouse(t, dir, "try", true, now)
	r := browser.request("/")
	if try.Authenticate(r) || try.SessionID(r) != "" || try.KnownDevice(r) != "" || len(try.Tokens(r)) != 0 {
		t.Error("the copy takes the cookies of the first site")
	}
	// A session or device of the first site is none here under any name: signed out there, it would go on here.
	if h := (jar{"__Host-chartwick_session_try": token, "__Host-chartwick_device_try": browser["__Host-chartwick_device"]}).request("/"); try.Authenticate(h) || try.KnownDevice(h) != "" {
		t.Error("the copy knows a session or a device of the first site by another name")
	}
	if n := len(try.Sessions(r, nil)); n != 0 {
		t.Errorf("%d sessions came with the copy", n)
	}

	step := func(what string, do func(w http.ResponseWriter, r *http.Request)) {
		t.Helper()
		rec := httptest.NewRecorder()
		do(rec, browser.request("/"))
		for _, c := range rec.Result().Cookies() {
			if !strings.HasSuffix(c.Name, "_try") {
				t.Errorf("%s in the copy sets %s", what, c.Name)
			}
		}
		browser.take(t, rec, true)
		if !live.Authenticate(browser.request("/")) || live.KnownDevice(browser.request("/")) == "" {
			t.Errorf("signed out of the first site by %s in the copy", what)
		}
	}
	var own string
	step("opening the page", try.TakeOver)
	step("signing in", func(w http.ResponseWriter, r *http.Request) {
		own = try.login(t)
		try.SetSessionCookie(w, r, own)
		try.SetKnownDeviceCookie(w, r)
	})
	if r := browser.request("/"); !try.Authenticate(r) || try.KnownDevice(r) == "" || try.SessionID(r) == live.SessionID(r) {
		t.Error("not signed in to the copy")
	}
	if live.Authenticate(jar{"__Host-chartwick_session": own}.request("/")) || live.KnownDevice(jar{"__Host-chartwick_device": browser["__Host-chartwick_device_try"]}.request("/")) != "" {
		t.Error("the first site knows a session or a device of the copy")
	}
	step("opening the page again", try.TakeOver)
	step("signing out", func(w http.ResponseWriter, r *http.Request) {
		for _, one := range try.Tokens(r) {
			_, _ = try.Logout(one)
		}
		try.ClearSessionCookie(w, r)
	})
	delete(browser, "__Host-chartwick_device_try")
	if fmt.Sprint(browser) != before {
		t.Errorf("the cookies of the first site are %v, were %s", browser, before)
	}

	// The other way round.
	own = try.login(t)
	browser["__Host-chartwick_session_try"] = own
	rec = httptest.NewRecorder()
	live.ClearSessionCookie(rec, browser.request("/"))
	live.SetSessionCookie(rec, browser.request("/"), live.login(t))
	live.TakeOver(rec, browser.request("/"))
	browser.take(t, rec, true)
	if err := live.LogoutAll(); err != nil {
		t.Fatal(err)
	}
	if !try.Authenticate(browser.request("/")) {
		t.Error("signed out of the copy by the first site")
	}

	// The copy goes on with its own sessions, and its data are none for the first site.
	if try = openHouse(t, dir, "try", true, now); !try.Authenticate(browser.request("/")) {
		t.Error("signed out of the copy by its restart")
	}
	if back := openHouse(t, dir, "", true, now); len(back.Sessions(browser.request("/"), nil)) != 0 {
		t.Error("sessions of the copy last without its name")
	}
}

func TestInstanceNames(t *testing.T) {
	for _, name := range []string{"Try", "a b", "a;b", "a=b", "a_b", "a-b", "a\n", "é", strings.Repeat("a", 17), " "} {
		dir := filepath.Join(t.TempDir(), "data")
		if _, err := New(Config{DataDir: dir, Instance: name}); !errors.Is(err, ErrInstance) {
			t.Errorf("%q: %v", name, err)
		}
		if _, err := os.Stat(dir); err == nil {
			t.Errorf("%q: files were written", name)
		}
	}
}

// A page on another port of the host is of the same site: the browser sends its
// cookies along. Its Origin tells it apart.
func TestAnotherPortIsAnotherOrigin(t *testing.T) {
	for _, fixed := range []bool{true, false} {
		cfg := Config{DataDir: t.TempDir(), SecureCookies: true}
		if fixed {
			cfg.PublicOrigins = []string{"https://chart.example.com:8443"}
		}
		m, err := New(cfg)
		if err != nil {
			t.Fatal(err)
		}
		ask := func(header map[string]string) bool {
			r := jar{"__Host-chartwick_session": "x"}.request("/api/logout")
			r.Host = "chart.example.com:8443"
			for k, v := range header {
				r.Header.Set(k, v)
			}
			return m.CheckOrigin(r)
		}
		if !ask(map[string]string{"Origin": "https://chart.example.com:8443", "Sec-Fetch-Site": "same-origin"}) {
			t.Fatal("its own page is refused")
		}
		for _, h := range []map[string]string{
			{"Origin": "https://chart.example.com:8444", "Sec-Fetch-Site": "same-site"},
			{"Origin": "https://chart.example.com:8444"},
			{"Origin": "https://chart.example.com"},
			{"Origin": "http://chart.example.com:8443"},
			{"Origin": "null", "Sec-Fetch-Site": "same-site"},
			{"Origin": "null"},
			{"Referer": "https://chart.example.com:8444/"},
			{"Sec-Fetch-Site": "same-site"},
			{"Origin": "https://chart.example.com:8443", "Sec-Fetch-Site": "same-site"},
			{},
		} {
			if ask(h) {
				t.Errorf("fixed %v: %v passes", fixed, h)
			}
		}
	}
}
