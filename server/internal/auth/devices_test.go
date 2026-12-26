package auth

import (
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

// known signs in with a cookie of a known device, or none, and returns the
// cookie there is afterwards.
func (e *secondEnv) known(cookie *http.Cookie, password string, want error) *http.Cookie {
	e.t.Helper()
	req := httptest.NewRequest("POST", "/api/login", nil)
	if cookie != nil {
		req.AddCookie(cookie)
	}
	_, err := e.m.Login("10.0.0.1", password, "", e.m.KnownDevice(req))
	if !errors.Is(err, want) {
		e.t.Fatalf("%v, want %v", err, want)
	}
	if err != nil {
		return cookie
	}
	rec := httptest.NewRecorder()
	e.m.SetKnownDeviceCookie(rec, httptest.NewRequest(http.MethodPost, "/", nil))
	return rec.Result().Cookies()[0]
}

// guesses is how many wrong passwords of a device are looked at in a time of
// trying without a pause, with the server started anew every so often.
func (e *secondEnv) guesses(cookie *http.Cookie, span, restart time.Duration) (n int) {
	e.t.Helper()
	req := httptest.NewRequest("POST", "/api/login", nil)
	req.AddCookie(cookie)
	started := e.now
	for end := e.now.Add(span); e.now.Before(end); e.now = e.now.Add(5 * time.Minute) {
		if restart > 0 && e.now.Sub(started) >= restart {
			e.open()
			started = e.now
		}
		for range 20 {
			_, err := e.m.Login(fmt.Sprintf("10.1.0.%d", n%200), "a guess", "", e.m.KnownDevice(req))
			if errors.Is(err, ErrRateLimited) {
				break
			}
			if !errors.Is(err, ErrBadCredential) {
				e.t.Fatal(err)
			}
			n++
		}
	}
	return n
}

func TestAKnownDeviceDoesNotGuessWithoutEnd(t *testing.T) {
	for _, x := range []struct {
		span, restart time.Duration
		most          int
	}{{time.Minute, 0, 10}, {15 * time.Minute, 5 * time.Minute, 10}, {24 * time.Hour, 0, 30}, {24 * time.Hour, 10 * time.Minute, 30}, {5 * 24 * time.Hour, time.Hour, 150}} {
		e := newSecondEnv(t)
		device := e.known(nil, goodPassword, nil)
		if n := e.guesses(device, x.span, x.restart); n != x.most {
			t.Errorf("%d guesses in %v with a restart every %v, want %d", n, x.span, x.restart, x.most)
		}
		// The right one is not told apart then, and is taken again later.
		e.now = e.now.Add(-5 * time.Minute)
		e.known(device, goodPassword, ErrRateLimited)
		e.now = e.now.Add(24 * time.Hour)
		e.known(device, goodPassword, nil)
	}
}

// Neither strangers nor another device use up the tries of one, nor it theirs.
func TestEachDeviceHasItsOwnTries(t *testing.T) {
	e := newSecondEnv(t)
	mine, other := e.known(nil, goodPassword, nil), e.known(nil, goodPassword, nil)
	for i := range 200 {
		_, _ = e.m.Login(fmt.Sprintf("10.0.%d.1", i%40), "a guess", "", "")
	}
	e.known(nil, goodPassword, ErrRateLimited) // a new browser at an address that has none left
	e.guesses(other, time.Minute, 0)
	e.known(other, goodPassword, ErrRateLimited)
	e.known(mine, goodPassword, nil)

	e = newSecondEnv(t)
	e.guesses(e.known(nil, goodPassword, nil), time.Minute, 0)
	e.known(nil, goodPassword, nil)
	if n := len(e.m.globalFails); n != 0 {
		t.Errorf("%d of them slow down the strangers", n)
	}
}

func TestMistakesOfTheOwner(t *testing.T) {
	e := newSecondEnv(t)
	first := e.known(nil, goodPassword, nil)
	for range 9 {
		e.known(first, "a mistake", ErrBadCredential)
	}
	// Right ones do not count, though this one is not new.
	for range 20 {
		e.known(first, goodPassword, nil)
	}
	// Signed in, it has all tries again; a copy of the cookie from before has not.
	second := e.known(first, goodPassword, nil)
	e.known(first, "a mistake", ErrBadCredential)
	e.known(first, goodPassword, ErrRateLimited)
	for range 9 {
		e.known(second, "a mistake", ErrBadCredential)
	}
	e.known(second, goodPassword, nil)
}

func TestTheFileOfTheTries(t *testing.T) {
	e := newSecondEnv(t)
	path := filepath.Join(e.dir, devicesFile)
	device := e.known(nil, goodPassword, nil)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("there without a wrong password: %v", err)
	}
	e.known(device, "a guess", ErrBadCredential)
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("%v %v", info, err)
	}
	// Those of devices that do not try any more are left out.
	e.now = e.now.Add(25 * time.Hour)
	e.known(e.known(nil, goodPassword, nil), "a guess", ErrBadCredential)
	if data, _ := os.ReadFile(path); len(e.m.deviceTries) != 1 || strings.Contains(string(data), device.Value[:32]) {
		t.Errorf("%s", data)
	}
	// One that cannot be read is no reason not to start, nor not to count.
	for _, text := range []string{"{", "null", "[]"} {
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		e.open()
		if n := e.guesses(device, time.Minute, 0); n != 10 {
			t.Errorf("%q: %d guesses", text, n)
		}
	}
	if _, _, err := Reset(e.dir); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("there after a reset: %v", err)
	}
}

// Whoever knew the password for a while may have made many known devices, each
// with tries of its own: with a new password none of them is one any more.
func TestANewPasswordForgetsTheDevices(t *testing.T) {
	for what, end := range map[string]func(*Manager) error{
		"a new password": func(m *Manager) error {
			_, err := m.ChangePassword("", goodPassword, goodPassword+"2", "")
			return err
		},
		"signing out everywhere": (*Manager).LogoutAll,
	} {
		e := newSecondEnv(t)
		var made []*http.Cookie
		for range 60 {
			made = append(made, e.known(nil, goodPassword, nil))
		}
		number, _, _ := strings.Cut(made[0].Value, ".")
		h := house{e.m, &e.now, e.dir}
		made = append(made, &http.Cookie{Name: e.m.hostOnly(earlierDeviceCookie), Value: h.earlierDevice(t, number, e.now)})
		if err := end(e.m); err != nil {
			t.Fatal(err)
		}
		looked := 0
		for i, c := range made {
			r := httptest.NewRequest("POST", "/api/login", nil)
			r.AddCookie(c)
			device := e.m.KnownDevice(r)
			if device != "" {
				t.Fatalf("after %s device %d is known", what, i)
			}
			if _, err := e.m.Login("10.0.0.7", "a guess", "", device); errors.Is(err, ErrBadCredential) {
				looked++
			}
		}
		if looked > defaultIPMaxTries {
			t.Errorf("after %s %d guesses are looked at", what, looked)
		}
		// The one that did it gets a new cookie, which a restart does not take away.
		rec := httptest.NewRecorder()
		e.m.SetKnownDeviceCookie(rec, httptest.NewRequest("POST", "/", nil))
		again, err := New(e.m.cfg)
		if err != nil {
			t.Fatal(err)
		}
		for cookie, want := range map[*http.Cookie]bool{rec.Result().Cookies()[0]: true, made[0]: false} {
			r := httptest.NewRequest("POST", "/", nil)
			r.AddCookie(cookie)
			if got := again.KnownDevice(r) != ""; got != want {
				t.Errorf("after %s and a restart: known %v, want %v", what, got, want)
			}
		}
	}
}

// Without room for the new secret the password stays what it was.
func TestNoNewPasswordWithoutANewSecret(t *testing.T) {
	e := newSecondEnv(t)
	device := e.known(nil, goodPassword, nil)
	e.m.deviceSecretPath = filepath.Join(e.dir, "not there", "device-secret")
	if _, err := e.m.ChangePassword("", goodPassword, goodPassword+"2", ""); err == nil || errors.Is(err, ErrOnlyPassword) {
		t.Fatalf("%v", err)
	}
	e.known(device, goodPassword, nil)
}

// Another page under the host name can put cookies of the same names before
// ours where those have no __Host-.
func TestTheValidOneOfTwoCookies(t *testing.T) {
	h := openHouse(t, t.TempDir(), "", false, start())
	token := h.login(t)
	rec := httptest.NewRecorder()
	h.SetKnownDeviceCookie(rec, httptest.NewRequest("POST", "/", nil))
	device := rec.Result().Cookies()[0].Value
	r := httptest.NewRequest("POST", "/api/login", nil)
	r.Header.Set("Cookie", "chartwick_session=tossed; chartwick_device=tossed; chartwick_session="+token+"; chartwick_device="+device)
	if !h.Authenticate(r) || h.SessionHashFromRequest(r) != hashToken(token) {
		t.Error("signed out by a cookie of another page")
	}
	if number, _, _ := strings.Cut(device, "."); h.KnownDevice(r) != number {
		t.Error("the device is unknown by a cookie of another page")
	}
	rec = httptest.NewRecorder()
	if h.TakeOver(rec, r); len(rec.Result().Cookies()) != 0 {
		t.Errorf("sets %v", rec.Result().Cookies())
	}
	if !h.CheckHost(r) || h.CheckOrigin(r) {
		t.Error("with two cookies no Origin is asked for")
	}
}

// A disk that refuses the new secret keeps no old device known, and gets it
// when it takes files again.
func TestSigningOutEverywhereOnAFullDisk(t *testing.T) {
	h := openHouse(t, t.TempDir(), "", true, start())
	h.tryAgain = 5 * time.Millisecond
	rec := httptest.NewRecorder()
	h.SetKnownDeviceCookie(rec, httptest.NewRequest("POST", "/", nil))
	browser := jar{}
	browser.take(t, rec, true)
	h.mu.Lock()
	path := h.deviceSecretPath
	h.deviceSecretPath = filepath.Join(h.dir, "not there", "device-secret")
	h.mu.Unlock()
	if err := h.LogoutAll(); err == nil {
		t.Error("says nothing of the disk")
	}
	if h.KnownDevice(browser.request("/")) != "" {
		t.Error("still known")
	}
	h.mu.Lock()
	h.deviceSecretPath = path
	h.mu.Unlock()
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		h.mu.Lock()
		waits := h.secretWaits
		h.mu.Unlock()
		if !waits {
			break
		}
		if time.Now().After(end) {
			t.Fatal("not tried again")
		}
	}
	if again := openHouse(t, h.dir, "", true, h.now); again.KnownDevice(browser.request("/")) != "" {
		t.Error("known again after a restart")
	}
}

// What is asked with a password that is changed while it is looked at is
// refused, though it was right when that began.
func TestThePasswordChangesMeanwhile(t *testing.T) {
	e := newSecondEnv(t)
	slow, err := New(Config{DataDir: t.TempDir(), ArgonTime: 12, ArgonMemoryKiB: 64 * 1024})
	if err != nil {
		t.Fatal(err)
	}
	pass, err := slow.hashPassword(goodPassword)
	if err != nil {
		t.Fatal(err)
	}
	for what, do := range map[string]func(m *Manager) error{
		"signing in": func(m *Manager) error { _, err := m.Login("10.0.0.1", goodPassword, "", ""); return err },
		"a new password": func(m *Manager) error {
			_, err := m.ChangePassword("s", goodPassword, "the-one-of-a-stranger", "")
			return err
		},
		"starting the second step": func(m *Manager) error { _, _, err := m.StartSecond("s", goodPassword, "x"); return err },
		"new recovery codes":       func(m *Manager) error { _, err := m.RenewRecovery("s", goodPassword, ""); return err },
		"stopping the second step": func(m *Manager) error { return m.StopSecond("s", goodPassword, "") },
	} {
		e.m.mu.Lock()
		e.m.pass = pass
		clear(e.m.ipFails)
		e.m.mu.Unlock()
		got := make(chan error, 1)
		go func() { got <- do(e.m) }()
		for looking := false; !looking; time.Sleep(time.Millisecond) {
			e.m.mu.Lock()
			if looking = len(e.m.ipFails) > 0; looking {
				other := *pass
				e.m.pass = &other
			}
			e.m.mu.Unlock()
		}
		if err := <-got; !errors.Is(err, ErrBadCredential) {
			t.Errorf("%s: %v", what, err)
		}
	}
}

func TestOnlyTheFirstCookiesOfAName(t *testing.T) {
	h := openHouse(t, t.TempDir(), "", false, start())
	token := h.login(t)
	for before, want := range map[int]bool{mostCookies - 1: true, mostCookies: false} {
		var b strings.Builder
		for i := range before {
			fmt.Fprintf(&b, "chartwick_session=%d; ", i)
		}
		r := httptest.NewRequest("GET", "/", nil)
		r.Header.Set("Cookie", b.String()+"chartwick_session="+token)
		if n := len(h.Tokens(r)); h.Authenticate(r) != want || n != mostCookies {
			t.Errorf("behind %d others: %d are looked at, signed in %v", before, n, !want)
		}
	}
}
