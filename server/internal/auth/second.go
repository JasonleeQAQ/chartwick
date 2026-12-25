package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"chartwick/internal/fsutil"
)

// The second factor: a code of an authenticator app after the password. It is
// off until somebody turns it on. Sessions that exist are not touched by it.

const (
	secondFile = "second-factor.json"

	recoveryCodes = 10
	// recoveryBytes of chance make a code nobody can guess, so that its hash
	// needs no salt and no slow function.
	recoveryBytes = 10

	pendingTTL = 10 * time.Minute
)

// A code has only a million values, so its wrong ones are counted apart from
// those of the password, for known devices too, and across restarts. They count
// only after the right password: nobody else can use up the tries. With 60 in
// 30 days, somebody who has the password and never stops gets in within a year
// with a chance of 0.2 %. The right code does not give new tries: it is the
// user's, and the wrong ones may be of somebody else.
var codeLimits = []limit{{time.Hour, 10}, {24 * time.Hour, 20}, {30 * 24 * time.Hour, 60}}

var (
	ErrNeedCode    = errors.New("a code of the authenticator app is needed")
	ErrBadCode     = errors.New("wrong code, or one that was used already")
	ErrManyCodes   = errors.New("too many wrong codes; try again later or use a recovery code")
	ErrSecondOn    = errors.New("two-step sign-in is on already")
	ErrSecondOff   = errors.New("two-step sign-in is off")
	ErrNoPending   = errors.New("this setup is over; begin again")
	ErrSecondState = errors.New("the file of the two-step sign-in cannot be read: turn it off at the server with ./chartwick.sh 2fa-off")
)

type secondFactor struct {
	Secret    string `json:"secret"`
	EnabledAt int64  `json:"enabledAt"`
	// LastStep is the time step of the last code taken: each counts once.
	LastStep int64 `json:"lastStep"`
	// Recovery has the SHA-256 of the recovery codes that are left.
	Recovery []string `json:"recovery"`
	// Wrong has the times of wrong codes, Unix seconds: of browsers that are
	// new, and of known ones.
	Wrong [2][]int64 `json:"wrong"`

	secret []byte
}

// pendingSecond is a secret that is shown but not confirmed yet. It is kept in
// memory only, and for the session that asked for it.
type pendingSecond struct {
	secret  []byte
	session string
	until   time.Time
}

// loadSecond reads the second factor. With a file that cannot be read no code
// is right: sessions go on, and the server says how to get in again.
func (m *Manager) loadSecond() {
	data, err := os.ReadFile(m.secondPath)
	if os.IsNotExist(err) {
		return
	}
	if m.pass == nil {
		// The password was reset by hand; the first setup begins without it.
		_ = os.Remove(m.secondPath)
		return
	}
	f := &secondFactor{}
	if err == nil {
		err = json.Unmarshal(data, f)
	}
	if err == nil {
		f.secret, err = secretText.DecodeString(f.Secret)
	}
	if err == nil && len(f.secret) < 16 {
		err = errors.New("no secret in it")
	}
	if err != nil {
		f = &secondFactor{}
		m.warn(fmt.Sprintf("second factor: %s: %v: nobody can sign in until it is turned off with ./chartwick.sh 2fa-off (chartwick -second-factor-off)", secondFile, err))
	}
	m.second = f
}

func (m *Manager) writeSecond(f *secondFactor) error {
	data, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return err
	}
	if err := fsutil.WriteFileAtomic(m.secondPath, data); err != nil {
		return fmt.Errorf("write %s: %w", secondFile, err)
	}
	return nil
}

// updateSecond writes a second factor that was on already. When its file is
// gone, somebody at the server is turning it off, and this server is about to
// be started anew: it must not be back then.
func (m *Manager) updateSecond(f *secondFactor) error {
	if _, err := os.Stat(m.secondPath); os.IsNotExist(err) {
		return ErrSecondState
	}
	return m.writeSecond(f)
}

// SecondOff turns the second factor off in dataDir, for somebody at the server
// itself. It reports whether it was on. The password and the sessions stay.
func SecondOff(dataDir string) (bool, error) {
	err := os.Remove(filepath.Join(dataDir, secondFile))
	if os.IsNotExist(err) {
		return false, nil
	}
	return err == nil, err
}

// SecondStatus is what the page shows of the second factor.
type SecondStatus struct {
	Enabled bool `json:"enabled"`
	// Since is when it was turned on, Unix seconds.
	Since int64 `json:"since,omitempty"`
	// Recovery is how many recovery codes are left.
	Recovery int `json:"recovery"`
}

// Second says whether the second factor is on.
func (m *Manager) Second() SecondStatus {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.second == nil {
		return SecondStatus{}
	}
	return SecondStatus{Enabled: true, Since: m.second.EnabledAt, Recovery: len(m.second.Recovery)}
}

// StartSecond makes a secret for the session, to be shown to its user. Nothing
// changes until ConfirmSecond has seen a code made with it.
func (m *Manager) StartSecond(session, password, account string) (secret, uri string, err error) {
	if session == "" {
		return "", "", ErrNoPending
	}
	pass := m.passNow()
	if err := m.checkPassword(session, password); err != nil {
		return "", "", err
	}
	raw := make([]byte, secretBytes)
	if _, err := rand.Read(raw); err != nil {
		return "", "", err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.pass != pass {
		return "", "", ErrBadCredential
	}
	if m.second != nil {
		return "", "", ErrSecondOn
	}
	m.pending = &pendingSecond{secret: raw, session: session, until: m.now().Add(pendingTTL)}
	return secretText.EncodeToString(raw), secretURI(raw, account), nil
}

// ConfirmSecond turns the second factor on when code belongs to the secret the
// session was shown, and returns the recovery codes: the only time they are
// known. Wrong codes do no harm here, as the secret was shown to the session.
func (m *Manager) ConfirmSecond(session, code string) ([]string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.second != nil {
		return nil, ErrSecondOn
	}
	p := m.pending
	if p == nil || p.session != session || !m.now().Before(p.until) {
		return nil, ErrNoPending
	}
	step := matchCode(p.secret, digitsOf(code), m.now(), 0)
	if step == 0 {
		return nil, ErrBadCode
	}
	codes, hashes, err := newRecovery()
	if err != nil {
		return nil, err
	}
	f := &secondFactor{Secret: secretText.EncodeToString(p.secret), EnabledAt: m.now().Unix(), LastStep: step, Recovery: hashes, secret: p.secret}
	if err := m.writeSecond(f); err != nil {
		return nil, err
	}
	m.second, m.pending = f, nil
	return codes, nil
}

// RenewRecovery replaces the recovery codes, those that are left too.
func (m *Manager) RenewRecovery(session, password, code string) ([]string, error) {
	pass := m.passNow()
	if err := m.checkPassword(session, password); err != nil {
		return nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.pass != pass {
		return nil, ErrBadCredential
	}
	if err := m.takeCodeLocked(code, true); err != nil {
		return nil, err
	}
	codes, hashes, err := newRecovery()
	if err != nil {
		return nil, err
	}
	f := *m.second
	f.Recovery = hashes
	if err := m.updateSecond(&f); err != nil {
		return nil, err
	}
	m.second = &f
	return codes, nil
}

// StopSecond turns the second factor off. It takes the password and a code, so
// that a page left open is not enough.
func (m *Manager) StopSecond(session, password, code string) error {
	pass := m.passNow()
	if err := m.checkPassword(session, password); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.pass != pass {
		return ErrBadCredential
	}
	if err := m.takeCodeLocked(code, true); err != nil {
		return err
	}
	if err := os.Remove(m.secondPath); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("remove %s: %w", secondFile, err)
	}
	m.second = nil
	return nil
}

// passNow is for who looks at a password without m.mu: what follows a right one
// counts only while m.pass is still this one, as another may have been set
// meanwhile.
func (m *Manager) passNow() *passwordFile {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.pass
}

// checkPassword is for somebody who is signed in.
func (m *Manager) checkPassword(session, password string) error {
	if len(password) > MaxPasswordBytes {
		return ErrBadCredential
	}
	select {
	case m.argonSem <- struct{}{}:
	default:
		return ErrRateLimited
	}
	defer func() { <-m.argonSem }()
	return m.tryPassword(session, password)
}

// tryPassword counts the wrong passwords of a session: each has the tries an
// address has at the login. The caller has a place in argonSem.
func (m *Manager) tryPassword(session, password string) error {
	key := "session " + session
	m.mu.Lock()
	if m.pass == nil {
		m.mu.Unlock()
		return ErrNotSetup
	}
	if err := m.checkIPRateLimitLocked(m.ipFails, key); err != nil {
		m.mu.Unlock()
		return err
	}
	id, _, _ := m.recordAttemptLocked(m.ipFails, &m.globalFails, key)
	pf := *m.pass
	m.mu.Unlock()
	if !verifyPassword(&pf, password) {
		return ErrBadCredential
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.globalFails = removeAttempt(m.globalFails, id)
	delete(m.ipFails, key)
	return nil
}

// takeCodeLocked checks a code of the app or a recovery code after the right
// password, and uses it up. known is whether the browser has signed in before:
// its wrong codes are counted apart, so that somebody else who has the
// password cannot shut out the user's own devices. A recovery code is always
// looked at, as nobody can guess one.
func (m *Manager) takeCodeLocked(code string, known bool) error {
	if m.second == nil {
		return ErrSecondOff
	}
	if len(m.second.secret) == 0 {
		return ErrSecondState
	}
	if strings.TrimSpace(code) == "" {
		return ErrNeedCode
	}
	f := *m.second
	if hash := recoveryHash(code); hash != "" {
		i := slices.Index(f.Recovery, hash)
		if i < 0 {
			return ErrBadCode
		}
		f.Recovery = slices.Delete(slices.Clone(f.Recovery), i, i+1)
	} else {
		wrong, more := counted(codeLimits, f.Wrong[b2i(known)], m.now())
		if !more {
			return ErrManyCodes
		}
		step := matchCode(f.secret, digitsOf(code), m.now(), f.LastStep)
		if step == 0 {
			f.Wrong[b2i(known)] = append(wrong, m.now().Unix())
			m.second = &f
			if _, more := counted(codeLimits, f.Wrong[b2i(known)], m.now()); !more {
				m.warn("second factor: too many wrong codes after the right password: if they were not yours, somebody knows the password")
			}
			// It counts here also when it cannot be written.
			if err := m.updateSecond(&f); err != nil && !errors.Is(err, ErrSecondState) {
				m.warn(fmt.Sprintf("second factor: %v", err))
			}
			return ErrBadCode
		}
		f.LastStep = step
	}
	// Written before it counts: a code must not be good again after a restart.
	if err := m.updateSecond(&f); err != nil {
		return err
	}
	m.second = &f
	return nil
}

// digitsOf is a code of the app without the space many apps show in it, "" when
// it is something else.
func digitsOf(code string) string {
	s := strings.Join(strings.Fields(code), "")
	if len(s) != codeDigits || strings.Trim(s, "0123456789") != "" {
		return ""
	}
	return s
}

func newRecovery() (codes, hashes []string, err error) {
	for range recoveryCodes {
		raw := make([]byte, recoveryBytes)
		if _, err := rand.Read(raw); err != nil {
			return nil, nil, err
		}
		s := strings.ToLower(secretText.EncodeToString(raw))
		code := s[:4] + "-" + s[4:8] + "-" + s[8:12] + "-" + s[12:]
		codes, hashes = append(codes, code), append(hashes, recoveryHash(code))
	}
	return codes, hashes, nil
}

// recoveryHash is what is kept of a recovery code, "" when code is none by its
// form. Capitals, spaces and dashes do not matter.
func recoveryHash(code string) string {
	s := strings.ToUpper(strings.NewReplacer("-", "", " ", "", "\t", "", "\n", "", "\r", "").Replace(code))
	raw, err := secretText.DecodeString(s)
	if err != nil || len(raw) != recoveryBytes {
		return ""
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
