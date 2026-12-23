package auth

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

const goodPassword = "correct-horse-battery"

type secondEnv struct {
	t    *testing.T
	m    *Manager
	dir  string
	now  time.Time
	warn []string
	slow time.Duration
	// session is the one that did the setup.
	session string
}

func (e *secondEnv) open() *Manager {
	e.t.Helper()
	m, err := New(Config{
		DataDir: e.dir, ArgonTime: 1, ArgonMemoryKiB: 1024,
		Now: func() time.Time { return e.now }, Sleep: func(d time.Duration) { e.slow += d },
		Warn: func(s string) { e.warn = append(e.warn, s) },
	})
	if err != nil {
		e.t.Fatal(err)
	}
	e.m = m
	return m
}

func newSecondEnv(t *testing.T) *secondEnv {
	t.Helper()
	e := &secondEnv{t: t, dir: t.TempDir(), now: time.Unix(1_800_000_000, 0)}
	e.open()
	tok, err := e.m.Setup("127.0.0.1", e.m.SetupCode(), goodPassword)
	if err != nil {
		t.Fatal(err)
	}
	e.session = e.m.TokenSessionID(tok)
	return e
}

func (e *secondEnv) codeOf(secret []byte) string {
	return hotp(secret, uint64(e.now.Unix()/codeStep), codeDigits)
}

// code is what the app shows now, and next what it shows after a new step.
func (e *secondEnv) code() string { return e.codeOf(e.m.second.secret) }
func (e *secondEnv) next() string {
	e.now = e.now.Add(codeStep * time.Second)
	return e.code()
}

// wrong is a code of no step near now.
func (e *secondEnv) wrong() string {
	for i := uint64(100); ; i++ {
		c := hotp(e.m.second.secret, uint64(e.now.Unix()/codeStep)+i, codeDigits)
		if matchCode(e.m.second.secret, c, e.now, 0) == 0 {
			return c
		}
	}
}

func (e *secondEnv) enable() []string {
	e.t.Helper()
	text, _, err := e.m.StartSecond(e.session, goodPassword, "host")
	if err != nil {
		e.t.Fatal(err)
	}
	secret, err := secretText.DecodeString(text)
	if err != nil || len(secret) != secretBytes {
		e.t.Fatalf("secret %q: %v", text, err)
	}
	codes, err := e.m.ConfirmSecond(e.session, e.codeOf(secret))
	if err != nil {
		e.t.Fatal(err)
	}
	return codes
}

func (e *secondEnv) login(code string, known bool, want error) {
	e.t.Helper()
	device := ""
	if known {
		device = "a device"
	}
	tok, err := e.m.Login("10.0.0.1", goodPassword, code, device)
	if !errors.Is(err, want) || (err == nil) != (tok != "") {
		e.t.Fatalf("login with %q: %q %v, want %v", code, tok, err, want)
	}
}

func TestSecondIsOffUntilConfirmed(t *testing.T) {
	e := newSecondEnv(t)
	e.login("", false, nil)
	if e.m.Second().Enabled {
		t.Fatal("on from the beginning")
	}
	if _, _, err := e.m.StartSecond(e.session, "wrong-password-1", "host"); !errors.Is(err, ErrBadCredential) {
		t.Fatalf("start with a wrong password: %v", err)
	}
	text, _, err := e.m.StartSecond(e.session, goodPassword, "host")
	if err != nil {
		t.Fatal(err)
	}
	secret, _ := secretText.DecodeString(text)
	if _, err := e.m.ConfirmSecond(e.session, "000"); !errors.Is(err, ErrBadCode) {
		t.Fatalf("a wrong code: %v", err)
	}
	if _, err := e.m.ConfirmSecond("another", e.codeOf(secret)); !errors.Is(err, ErrNoPending) {
		t.Fatalf("another session: %v", err)
	}
	// Shown, but not confirmed: nothing has changed, after a restart neither.
	e.login("", false, nil)
	if _, err := os.Stat(filepath.Join(e.dir, secondFile)); !os.IsNotExist(err) {
		t.Fatalf("a file before it is confirmed: %v", err)
	}
	e.now = e.now.Add(pendingTTL)
	if _, err := e.m.ConfirmSecond(e.session, e.codeOf(secret)); !errors.Is(err, ErrNoPending) {
		t.Fatalf("too late: %v", err)
	}
	e.login("", false, nil)
}

func TestSecondAtTheLogin(t *testing.T) {
	e := newSecondEnv(t)
	before, _ := e.m.Login("10.0.0.1", goodPassword, "", "")
	if codes := e.enable(); len(codes) != recoveryCodes {
		t.Fatalf("%d recovery codes", len(codes))
	}
	if !e.m.ValidSession(before) {
		t.Fatal("a session that was there has ended")
	}
	if s := e.m.Second(); !s.Enabled || s.Since != e.now.Unix() || s.Recovery != recoveryCodes {
		t.Fatalf("%+v", s)
	}
	if _, _, err := e.m.StartSecond(e.session, goodPassword, "host"); !errors.Is(err, ErrSecondOn) {
		t.Fatalf("a second setup: %v", err)
	}
	// Without the password nobody learns that there is a code.
	if _, err := e.m.Login("10.0.0.2", "wrong-password-1", "", ""); !errors.Is(err, ErrBadCredential) {
		t.Fatalf("wrong password: %v", err)
	}
	if _, err := e.m.Login("10.0.0.2", "wrong-password-1", e.next(), ""); !errors.Is(err, ErrBadCredential) {
		t.Fatalf("wrong password, right code: %v", err)
	}
	e.login("", false, ErrNeedCode)
	e.login("", true, ErrNeedCode)
	e.login(e.wrong(), false, ErrBadCode)
	code := e.next()
	e.login(code[:3]+" "+code[3:], false, nil)
	e.login(code, false, ErrBadCode) // each counts once
	e.open()
	e.login(code, false, ErrBadCode) // after a restart too
	e.login(e.next(), true, nil)
}

func TestTheCodeOfTheSetupCountsOnce(t *testing.T) {
	e := newSecondEnv(t)
	e.enable()
	e.login(e.code(), false, ErrBadCode)
	e.login(e.next(), false, nil)
}

func TestRecoveryCodes(t *testing.T) {
	e := newSecondEnv(t)
	codes := e.enable()
	file, _ := os.ReadFile(filepath.Join(e.dir, secondFile))
	seen := map[string]bool{}
	for _, c := range codes {
		if len(c) != 19 || seen[c] {
			t.Fatalf("code %q", c)
		}
		seen[c] = true
		if plain := strings.ReplaceAll(c, "-", ""); strings.Contains(strings.ToLower(string(file)), plain) || strings.Contains(string(file), c) {
			t.Fatal("a recovery code is in the file")
		}
	}
	e.login(codes[0], false, nil)
	e.login(codes[0], false, ErrBadCode)
	e.login(strings.ToUpper(strings.ReplaceAll(codes[1], "-", " ")), false, nil)
	e.open()
	e.login(codes[1], false, ErrBadCode)
	if n := e.m.Second().Recovery; n != recoveryCodes-2 {
		t.Fatalf("%d left", n)
	}
	fresh, err := e.m.RenewRecovery(e.session, goodPassword, e.next())
	if err != nil || len(fresh) != recoveryCodes {
		t.Fatalf("%v %v", fresh, err)
	}
	e.login(codes[2], false, ErrBadCode)
	e.login(fresh[0], false, nil)
}

func TestWrongCodesAreLimited(t *testing.T) {
	e := newSecondEnv(t)
	codes := e.enable()
	e.now = e.now.Add(codeStep * time.Second)
	most := codeLimits[0].most
	for range most {
		e.login(e.wrong(), false, ErrBadCode)
	}
	if e.slow < time.Duration(most)*time.Second {
		t.Errorf("only %v slower", e.slow)
	}
	// From any address, as it is about the code and not about who asks; the right one too.
	e.login(e.next(), false, ErrManyCodes)
	// The user's own devices and the recovery codes are not shut out by it.
	e.login(codes[0], false, nil)
	e.login(e.next(), true, nil)
	for range most {
		e.login(e.wrong(), true, ErrBadCode)
	}
	e.login(e.next(), true, ErrManyCodes)
	e.login(codes[1], true, nil)
	e.now = e.now.Add(codeLimits[0].within)
	e.login(e.next(), false, nil)
	e.login(e.next(), true, nil)
}

func TestPasswordsOfASessionAreLimited(t *testing.T) {
	e := newSecondEnv(t)
	for range e.m.ipMaxTries {
		if _, _, err := e.m.StartSecond(e.session, "wrong-password-1", "host"); !errors.Is(err, ErrBadCredential) {
			t.Fatal(err)
		}
	}
	if _, _, err := e.m.StartSecond(e.session, goodPassword, "host"); !errors.Is(err, ErrRateLimited) {
		t.Fatalf("%v", err)
	}
	e.login("", false, nil) // the login has its own
}

func TestStopSecond(t *testing.T) {
	e := newSecondEnv(t)
	codes := e.enable()
	for _, c := range []struct {
		password, code string
		want           error
	}{{"wrong-password-1", e.next(), ErrBadCredential}, {goodPassword, "", ErrNeedCode}, {goodPassword, e.wrong(), ErrBadCode}} {
		if err := e.m.StopSecond(e.session, c.password, c.code); !errors.Is(err, c.want) {
			t.Fatalf("%v, want %v", err, c.want)
		}
	}
	if err := e.m.StopSecond(e.session, goodPassword, codes[0]); err != nil {
		t.Fatal(err)
	}
	e.login("", false, nil)
	e.open()
	e.login("", false, nil)
	if err := e.m.StopSecond(e.session, goodPassword, codes[1]); !errors.Is(err, ErrSecondOff) {
		t.Fatalf("%v", err)
	}
}

func TestTheWayOutAtTheServer(t *testing.T) {
	e := newSecondEnv(t)
	tok, _ := e.m.Login("10.0.0.1", goodPassword, "", "")
	e.enable()
	if was, err := SecondOff(e.dir); !was || err != nil {
		t.Fatalf("%v %v", was, err)
	}
	if was, err := SecondOff(e.dir); was || err != nil {
		t.Fatalf("again: %v %v", was, err)
	}
	e.open()
	e.login("", false, nil)
	if !e.m.ValidSession(tok) {
		t.Fatal("the session has ended")
	}
	// A reset of the password takes it away too.
	e.enable()
	if _, _, err := Reset(e.dir); err != nil {
		t.Fatal(err)
	}
	if e.open(); e.m.Second().Enabled || !e.m.NeedsSetup() {
		t.Fatal("still on after a reset")
	}
}

func TestAFileThatCannotBeReadLetsNobodyIn(t *testing.T) {
	e := newSecondEnv(t)
	tok, _ := e.m.Login("10.0.0.1", goodPassword, "", "")
	for _, text := range []string{"", "{", "{}", `{"secret":"AAAA"}`, `{"secret":"not base32"}`} {
		if err := os.WriteFile(filepath.Join(e.dir, secondFile), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		e.warn = nil
		e.open()
		if len(e.warn) != 1 || !strings.Contains(e.warn[0], "2fa-off") {
			t.Fatalf("%q: warned %q", text, e.warn)
		}
		e.login("", false, ErrSecondState)
		e.login(hotp(nil, uint64(e.now.Unix()/codeStep), 6), false, ErrSecondState)
		if !e.m.ValidSession(tok) {
			t.Fatal("the session has ended")
		}
	}
}

// A server that is updated and never turns it on: the same answers, the same files.
func TestWithoutItNothingChanges(t *testing.T) {
	e := newSecondEnv(t)
	tok, _ := e.m.Login("10.0.0.1", goodPassword, "", "")
	read := func(name string) string {
		b, err := os.ReadFile(filepath.Join(e.dir, name))
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	files := func() (out []string) {
		list, _ := os.ReadDir(e.dir)
		for _, f := range list {
			out = append(out, f.Name())
		}
		return out
	}
	names, pass, secret := files(), read("auth.json"), read("device-secret")
	e.open()
	if !e.m.ValidSession(tok) {
		t.Error("a session ended with the update")
	}
	e.login("", false, nil)
	e.login("", true, nil)
	e.login("whatever a page sends", false, nil)
	if was, err := SecondOff(e.dir); was || err != nil {
		t.Errorf("turning off what is not on: %v %v", was, err)
	}
	if got := files(); !slices.Equal(got, names) || read("auth.json") != pass || read("device-secret") != secret {
		t.Errorf("files %q, before %q", got, names)
	}
	if len(e.warn) != 0 {
		t.Errorf("warned %q", e.warn)
	}
}

// The way out touches nothing but its own file.
func TestTheWayOutLeavesThePassword(t *testing.T) {
	e := newSecondEnv(t)
	e.enable()
	before := map[string]string{}
	for _, name := range []string{"auth.json", "sessions.json", "device-secret"} {
		b, _ := os.ReadFile(filepath.Join(e.dir, name))
		before[name] = string(b)
	}
	if _, err := SecondOff(e.dir); err != nil {
		t.Fatal(err)
	}
	for name, was := range before {
		if b, _ := os.ReadFile(filepath.Join(e.dir, name)); string(b) != was || was == "" {
			t.Errorf("%s changed", name)
		}
	}
	if _, err := os.Stat(filepath.Join(e.dir, "setup-code")); !os.IsNotExist(err) {
		t.Errorf("a setup code: %v", err)
	}
}

// A session somebody else got hold of has as many tries as the login gives an
// address, and does not use up those of the others.
func TestAChangeOfThePasswordIsNoWayToGuessIt(t *testing.T) {
	const next = "another-Horse-Battery-9"
	e := newSecondEnv(t)
	tok, err := e.m.Login("10.0.0.1", goodPassword, "", "")
	if err != nil {
		t.Fatal(err)
	}
	stolen := e.m.TokenSessionID(tok)
	for i := range e.m.ipMaxTries {
		if _, err := e.m.ChangePassword(stolen, "guess", next, ""); !errors.Is(err, ErrBadCredential) {
			t.Fatalf("guess %d: %v", i, err)
		}
	}
	for _, guess := range []string{"guess", goodPassword} {
		if _, err := e.m.ChangePassword(stolen, guess, next, ""); !errors.Is(err, ErrRateLimited) {
			t.Errorf("one more, %q: %v", guess, err)
		}
	}
	// The same tries, whichever route they are made on.
	if _, _, err := e.m.StartSecond(stolen, goodPassword, ""); !errors.Is(err, ErrRateLimited) {
		t.Errorf("at the second factor: %v", err)
	}
	if !e.m.ValidSession(tok) {
		t.Error("the sessions ended")
	}
	// Others are not in the way of it.
	e.login("", false, nil)
	if _, err := e.m.ChangePassword(e.session, goodPassword, next, ""); err != nil {
		t.Errorf("from another session: %v", err)
	}
	if e.m.ValidSession(tok) {
		t.Error("the stolen session goes on after the change")
	}
}

func TestTheTriesOfASessionComeBack(t *testing.T) {
	e := newSecondEnv(t)
	for range e.m.ipMaxTries {
		_, _ = e.m.ChangePassword(e.session, "guess", "another-Horse-Battery-9", "")
	}
	e.now = e.now.Add(e.m.ipWindow + time.Second)
	if _, err := e.m.ChangePassword(e.session, goodPassword, "another-Horse-Battery-9", ""); err != nil {
		t.Error(err)
	}
}

func TestAChangeOfThePasswordTakesACode(t *testing.T) {
	const next = "another-Horse-Battery-9"
	e := newSecondEnv(t)
	recovery := e.enable()
	before, _ := os.ReadFile(filepath.Join(e.dir, "auth.json"))
	change := func(password, to, code string, want error) string {
		t.Helper()
		tok, err := e.m.ChangePassword(e.session, password, to, code)
		if !errors.Is(err, want) {
			t.Fatalf("code %q: %v, want %v", code, err, want)
		}
		return tok
	}
	change(goodPassword, next, "", ErrNeedCode)
	change(goodPassword, next, e.wrong(), ErrBadCode)
	// What fails for another reason uses up no code, and a wrong password says nothing of the code.
	change("guess", next, recovery[0], ErrBadCredential)
	change(goodPassword, "short", recovery[0], ErrWeakPassword)
	if now, _ := os.ReadFile(filepath.Join(e.dir, "auth.json")); string(now) != string(before) {
		t.Fatal("the password was changed")
	}
	tok := change(goodPassword, next, recovery[0], nil)
	e.open()
	if !e.m.ValidSession(tok) || !e.m.Second().Enabled || e.m.Second().Recovery != recoveryCodes-1 {
		t.Errorf("after a restart: %v %+v", e.m.ValidSession(tok), e.m.Second())
	}
	if _, err := e.m.Login("10.0.0.1", next, e.next(), ""); err != nil {
		t.Errorf("with the new password: %v", err)
	}
}

func TestTheOthersAreSignedOut(t *testing.T) {
	e := newSecondEnv(t)
	own, _ := e.m.Login("10.0.0.1", goodPassword, "", "")
	other, _ := e.m.Login("10.0.0.2", goodPassword, "", "")
	otherID := e.m.TokenSessionID(other)
	for _, id := range []string{"", "nope"} {
		if ended, err := e.m.EndOtherSessions(id); !errors.Is(err, ErrNoSession) || len(ended) != 0 {
			t.Fatalf("for %q: %v %v", id, ended, err)
		}
	}
	if !e.m.ValidSession(own) || !e.m.ValidSession(other) {
		t.Fatal("ended for nobody")
	}
	ended, err := e.m.EndOtherSessions(e.m.TokenSessionID(own))
	if err != nil || len(ended) != 2 || ended[hashToken(other)] != otherID || ended[hashToken(own)] != "" {
		t.Fatalf("%v %v", ended, err)
	}
	e.open()
	if !e.m.ValidSession(own) || e.m.ValidSession(other) {
		t.Error("after a restart it is not as it was")
	}
	if ended, err := e.m.EndOtherSessions(e.m.TokenSessionID(own)); err != nil || len(ended) != 0 {
		t.Errorf("alone: %v %v", ended, err)
	}
}
