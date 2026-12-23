package auth

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// tries is how many codes somebody with the password gets looked at in a time
// of trying without a pause, with the server started anew every so often.
func (e *secondEnv) tries(known bool, span, restart time.Duration) (n int) {
	e.t.Helper()
	started := e.now
	for end := e.now.Add(span); e.now.Before(end); e.now = e.now.Add(20 * time.Minute) {
		if restart > 0 && e.now.Sub(started) >= restart {
			e.open()
			started = e.now
		}
		for {
			e.m.mu.Lock()
			err := e.m.takeCodeLocked("never right", known)
			e.m.mu.Unlock()
			if errors.Is(err, ErrManyCodes) {
				break
			}
			if !errors.Is(err, ErrBadCode) {
				e.t.Fatal(err)
			}
			n++
		}
	}
	return n
}

// Three of a million codes are right at any time. Whoever has the password and
// never stops trying must not have a chance worth the while.
func TestTryingWithoutEnd(t *testing.T) {
	const day = 24 * time.Hour
	for _, known := range []bool{false, true} {
		e := newSecondEnv(t)
		codes := e.enable()
		if n := e.tries(known, day, 0); n > 20 {
			t.Errorf("known %v: %d tries in a day", known, n)
		}
		if n := e.tries(known, 90*day, 0); n > 200 { // 0.25 % in a year
			t.Errorf("known %v: %d tries in 90 days", known, n)
		}
		// The owner gets in all the same: with the other kind of browser, and with a recovery code from any.
		e.login(e.next(), !known, nil)
		e.login(codes[0], known, nil)
		// And with the app again when the trying has ended.
		e.now = e.now.Add(30 * day)
		e.login(e.next(), known, nil)
	}
}

func TestARestartGivesNoNewTries(t *testing.T) {
	e := newSecondEnv(t)
	e.enable()
	if n := e.tries(false, 24*time.Hour, 30*time.Minute); n > 20 {
		t.Errorf("%d tries in a day with restarts", n)
	}
}

// ./chartwick.sh 2fa-off takes the file away while the old server still runs.
func TestTheWayOutIsNotUndone(t *testing.T) {
	e := newSecondEnv(t)
	codes := e.enable()
	if _, err := SecondOff(e.dir); err != nil {
		t.Fatal(err)
	}
	e.login(e.wrong(), false, ErrBadCode)
	_, _ = e.m.Login("10.0.0.1", goodPassword, e.next(), "")
	_, _ = e.m.Login("10.0.0.1", goodPassword, codes[0], "")
	_, _ = e.m.RenewRecovery(e.session, goodPassword, e.next())
	if _, err := os.Stat(filepath.Join(e.dir, secondFile)); !os.IsNotExist(err) {
		t.Fatalf("it is back: %v", err)
	}
	if len(e.warn) != 0 {
		t.Errorf("warned %q", e.warn)
	}
	e.open()
	e.login("", false, nil)
}
