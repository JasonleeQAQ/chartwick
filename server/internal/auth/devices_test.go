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
	e.m.SetKnownDeviceCookie(rec)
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
