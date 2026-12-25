package auth_test

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"chartwick/internal/auth"
)

func newTestAuth(t *testing.T, secure bool, proxies []string) (*auth.Manager, *time.Time, string) {
	t.Helper()
	dir := t.TempDir()
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	m, err := auth.New(auth.Config{
		DataDir:        dir,
		SecureCookies:  secure,
		TrustedProxies: proxies,
		Now:            func() time.Time { return now },
		Sleep:          func(time.Duration) {}, // no real sleep in unit tests
		ArgonTime:      1,
		ArgonMemoryKiB: 8 * 1024,
	})
	if err != nil {
		t.Fatalf("auth.New: %v", err)
	}
	return m, &now, dir
}

func TestSetupLoginLogoutPersistenceAndSecureCookies(t *testing.T) {
	m, _, dir := newTestAuth(t, true, nil)

	if !m.NeedsSetup() {
		t.Fatal("expected NeedsSetup=true on fresh dir")
	}
	code := m.SetupCode()
	if len(code) < 16 {
		t.Fatalf("setup code too short: %q", code)
	}

	// Verify setup-code file exists with mode 0600.
	codePath := filepath.Join(dir, "setup-code")
	fi, err := os.Stat(codePath)
	if err != nil {
		t.Fatalf("stat setup-code: %v", err)
	}
	if perm := fi.Mode().Perm(); perm != 0o600 {
		t.Fatalf("setup-code perm = %04o, want 0600", perm)
	}

	// Wrong code rejected.
	if _, err := m.Setup("127.0.0.1", "wrong-code", "correct-horse-battery"); err != auth.ErrInvalidCode {
		t.Fatalf("wrong setup code err = %v, want ErrInvalidCode", err)
	}

	// Short / weak passwords rejected (#6).
	for _, weak := range []string{"short", "123456789012", "password1234", "qwertyuiop12", "aaaaaaaaaaaa", "chartwick12345"} {
		if _, err := m.Setup("127.0.0.1", code, weak); err != auth.ErrWeakPassword {
			t.Fatalf("weak password %q err = %v, want ErrWeakPassword", weak, err)
		}
	}

	// Valid setup succeeds and deletes setup-code.
	tok, err := m.Setup("127.0.0.1", code, "correct-horse-battery")
	if err != nil {
		t.Fatalf("Setup: %v", err)
	}
	if tok == "" || !m.ValidSession(tok) {
		t.Fatal("expected valid session from Setup")
	}
	if m.NeedsSetup() {
		t.Fatal("expected NeedsSetup=false after Setup")
	}
	if _, err := os.Stat(codePath); !os.IsNotExist(err) {
		t.Fatalf("expected setup-code deleted, stat err = %v", err)
	}

	// Second setup is refused.
	if _, err := m.Setup("127.0.0.1", code, "another-password-123"); err != auth.ErrAlreadySetup {
		t.Fatalf("repeat Setup err = %v, want ErrAlreadySetup", err)
	}

	// Cookie flags check (#4: __Host- prefix + Secure when secure=true).
	rec := httptest.NewRecorder()
	m.SetSessionCookie(rec, httptest.NewRequest(http.MethodPost, "/", nil), tok)
	m.SetKnownDeviceCookie(rec, httptest.NewRequest(http.MethodPost, "/", nil))
	cookies := rec.Result().Cookies()
	if len(cookies) != 2 {
		t.Fatalf("got %d cookies, want 2", len(cookies))
	}
	c := cookies[0]
	if c.Name != "__Host-chartwick_session" || !c.HttpOnly || !c.Secure || c.SameSite != http.SameSiteStrictMode {
		t.Fatalf("unexpected session cookie flags: %+v", c)
	}
	dc := cookies[1]
	if dc.Name != "__Host-chartwick_device" || !dc.HttpOnly || !dc.Secure || dc.SameSite != http.SameSiteStrictMode {
		t.Fatalf("unexpected device cookie flags: %+v", dc)
	}

	// Reload from disk: password, session & device secret persist.
	m2, err := auth.New(auth.Config{
		DataDir:        dir,
		SecureCookies:  true,
		Sleep:          func(time.Duration) {},
		ArgonTime:      1,
		ArgonMemoryKiB: 8 * 1024,
	})
	if err != nil {
		t.Fatalf("reload auth.New: %v", err)
	}
	if m2.NeedsSetup() {
		t.Fatal("reloaded manager should not need setup")
	}
	if !m2.ValidSession(tok) {
		t.Fatal("session should survive restart")
	}

	// Known-device cookie verifies after restart; tampered cookie fails.
	reqWithDevice := httptest.NewRequest(http.MethodPost, "https://app.example/api/login", nil)
	reqWithDevice.AddCookie(dc)
	if m2.KnownDevice(reqWithDevice) == "" {
		t.Fatal("expected known-device cookie to verify after reload")
	}
	badCookie := *dc
	badCookie.Value = dc.Value[:len(dc.Value)-1] + "0"
	if badCookie.Value == dc.Value {
		badCookie.Value = dc.Value[:len(dc.Value)-1] + "1"
	}
	reqTampered := httptest.NewRequest(http.MethodPost, "https://app.example/api/login", nil)
	reqTampered.AddCookie(&badCookie)
	if m2.KnownDevice(reqTampered) != "" {
		t.Fatal("tampered known-device cookie must fail")
	}

	// Login with wrong password fails, right password succeeds.
	if _, err := m2.Login("127.0.0.1", "wrong-password-123", "", ""); err != auth.ErrBadCredential {
		t.Fatalf("wrong login err = %v, want ErrBadCredential", err)
	}
	tok2, err := m2.Login("127.0.0.1", "correct-horse-battery", "", "")
	if err != nil || !m2.ValidSession(tok2) {
		t.Fatalf("valid login failed: %v", err)
	}

	// Logout invalidates only that session.
	if _, err := m2.Logout(tok2); err != nil {
		t.Fatalf("Logout: %v", err)
	}
	if m2.ValidSession(tok2) {
		t.Fatal("logged-out token still valid")
	}
	if !m2.ValidSession(tok) {
		t.Fatal("other session should still be valid")
	}
}

// Finding #1: parallel login requests hit the Argon2 semaphore and get immediate 429;
// pre-counting prevents batches from exceeding per-IP tries.
func TestParallelLoginSemaphoreAndPreCounting(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	m, err := auth.New(auth.Config{
		DataDir:        dir,
		Now:            func() time.Time { return now },
		Sleep:          func(time.Duration) {},
		IPMaxAttempts:  3,
		ArgonTime:      3,
		ArgonMemoryKiB: 32 * 1024, // slow enough (~30ms) for parallel overlap
		ArgonSlots:     1,
	})
	if err != nil {
		t.Fatalf("auth.New: %v", err)
	}
	if _, err := m.Setup("10.0.0.1", m.SetupCode(), "Strong-Pass-9876!"); err != nil {
		t.Fatalf("Setup: %v", err)
	}

	const N = 20
	var badCred, rateLimited atomic.Int32
	var wg sync.WaitGroup
	start := make(chan struct{})
	for range N {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			_, err := m.Login("10.0.0.1", "wrong-password-999", "", "")
			switch err {
			case auth.ErrBadCredential:
				badCred.Add(1)
			case auth.ErrRateLimited:
				rateLimited.Add(1)
			default:
				t.Errorf("unexpected error: %v", err)
			}
		}()
	}
	close(start)
	wg.Wait()

	if badCred.Load() > 3 {
		t.Fatalf("more than IPMaxAttempts passed Argon2: badCred=%d", badCred.Load())
	}
	if rateLimited.Load() == 0 {
		t.Fatalf("expected immediate ErrRateLimited under parallel burst, got 0 (badCred=%d)", badCred.Load())
	}
}

// Finding #2: no hard global lockout, global counter adds delay, known-device bypass,
// IPv6 keyed on /64, and untrusted XFF warning.
func TestRateLimitNoGlobalLockoutKnownDeviceIPv6AndXFFWarn(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	var sleeps []time.Duration
	var warns []string
	m, err := auth.New(auth.Config{
		DataDir:        dir,
		Now:            func() time.Time { return now },
		Sleep:          func(d time.Duration) { sleeps = append(sleeps, d) },
		Warn:           func(s string) { warns = append(warns, s) },
		IPMaxAttempts:  3,
		IPWindow:       15 * time.Minute,
		GlobalMaxTries: 5,
		GlobalWindow:   15 * time.Minute,
		ArgonTime:      1,
		ArgonMemoryKiB: 8 * 1024,
	})
	if err != nil {
		t.Fatalf("auth.New: %v", err)
	}
	if _, err := m.Setup("10.0.0.1", m.SetupCode(), "super-secret-pass-99"); err != nil {
		t.Fatalf("Setup: %v", err)
	}

	// 3 failed logins from IP1 -> exponential delays, 4th unknown-device is blocked.
	for i := range 3 {
		if _, err := m.Login("10.0.0.1", "wrong-pass-000", "", ""); err != auth.ErrBadCredential {
			t.Fatalf("attempt %d: err = %v, want ErrBadCredential", i+1, err)
		}
	}
	if len(sleeps) != 3 || !(sleeps[0] < sleeps[1] && sleeps[1] < sleeps[2]) {
		t.Fatalf("expected increasing backoff delays, got %v", sleeps)
	}
	if _, err := m.Login("10.0.0.1", "super-secret-pass-99", "", ""); err != auth.ErrRateLimited {
		t.Fatalf("4th unknown-device attempt on IP1 should be rate-limited, got %v", err)
	}

	// Known device bypasses per-IP block even on IP1 (still verifies password).
	if _, err := m.Login("10.0.0.1", "wrong-pass-000", "", "a device"); err != auth.ErrBadCredential {
		t.Fatalf("known device wrong password err = %v, want ErrBadCredential", err)
	}
	if tok, err := m.Login("10.0.0.1", "super-secret-pass-99", "", "a device"); err != nil || tok == "" {
		t.Fatalf("known device should bypass IP block, got err=%v", err)
	}

	// IPv6 keyed on /64: 3 different hosts in same /64 exhaust the /64 quota.
	for _, addr := range []string{"2001:db8:abcd:1::1", "2001:db8:abcd:1::2", "2001:db8:abcd:1::3"} {
		if _, err := m.Login(addr, "wrong-pass-000", "", ""); err != auth.ErrBadCredential {
			t.Fatalf("ipv6 %s err = %v, want ErrBadCredential", addr, err)
		}
	}
	if _, err := m.Login("2001:db8:abcd:1::ffff", "super-secret-pass-99", "", ""); err != auth.ErrRateLimited {
		t.Fatalf("expected 4th IPv6 host in same /64 to be blocked, got %v", err)
	}

	// Exceed global threshold (5) from additional IPs -> adds global delay, NEVER hard-blocks owner!
	sleeps = nil
	for _, ip := range []string{"10.0.0.2", "10.0.0.3", "10.0.0.4"} {
		if _, err := m.Login(ip, "wrong-pass-000", "", ""); err != auth.ErrBadCredential {
			t.Fatalf("ip %s err = %v", ip, err)
		}
	}
	// Global delay (> 250ms first-attempt delay) should have been added.
	if len(sleeps) == 0 || sleeps[len(sleeps)-1] < time.Second {
		t.Fatalf("expected global delay >= 1s after global threshold, got %v", sleeps)
	}
	// Brand new IP (unknown device) is NOT globally locked out — valid password still works!
	if tok, err := m.Login("10.0.0.99", "super-secret-pass-99", "", ""); err != nil || tok == "" {
		t.Fatalf("new IP should NOT be globally locked out, got err=%v", err)
	}

	// Untrusted peer sending X-Forwarded-For logs a warning.
	r := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8787/api/login", nil)
	r.RemoteAddr = "127.0.0.1:45678"
	r.Header.Set("X-Forwarded-For", "203.0.113.5")
	_ = m.ClientIP(r)
	if len(warns) == 0 || !strings.Contains(warns[0], "X-Forwarded-For") {
		t.Fatalf("expected untrusted XFF warning, got %v", warns)
	}
}

// Finding #5 & #10: multi-line XFF, stop on unparseable XFF, opt-in X-Real-IP,
// strict Origin scheme+host, required Origin on cookie-auth, PublicOrigins Host check.
func TestClientIPAndStrictOriginChecks(t *testing.T) {
	m, _, _ := newTestAuth(t, false, []string{"127.0.0.1", "10.0.0.0/8"})

	// Direct untrusted peer cannot spoof XFF.
	r := httptest.NewRequest(http.MethodPost, "http://app.local:8787/api/login", nil)
	r.RemoteAddr = "203.0.113.5:54321"
	r.Header.Set("X-Forwarded-For", "198.51.100.9")
	if got := m.ClientIP(r); got != "203.0.113.5" {
		t.Fatalf("untrusted XFF got %q, want 203.0.113.5", got)
	}

	// Multiple XFF header lines joined; rightmost non-trusted wins (spoofed first line ignored).
	r2 := httptest.NewRequest(http.MethodPost, "http://app.local:8787/api/login", nil)
	r2.RemoteAddr = "127.0.0.1:44444"
	r2.Header.Add("X-Forwarded-For", "1.1.1.1")
	r2.Header.Add("X-Forwarded-For", "198.51.100.9, 10.0.0.5")
	if got := m.ClientIP(r2); got != "198.51.100.9" {
		t.Fatalf("multi-line XFF got %q, want 198.51.100.9", got)
	}

	// Unparseable XFF entry stops walk immediately and falls back to peer IP.
	rBad := httptest.NewRequest(http.MethodPost, "http://app.local:8787/api/login", nil)
	rBad.RemoteAddr = "127.0.0.1:44444"
	rBad.Header.Set("X-Forwarded-For", "198.51.100.9, not-an-ip:1234")
	if got := m.ClientIP(rBad); got != "127.0.0.1" {
		t.Fatalf("malformed XFF got %q, want peer fallback 127.0.0.1", got)
	}

	// X-Real-IP ignored unless explicitly enabled.
	rXRI := httptest.NewRequest(http.MethodPost, "http://app.local:8787/api/login", nil)
	rXRI.RemoteAddr = "127.0.0.1:44444"
	rXRI.Header.Set("X-Real-IP", "198.51.100.77")
	if got := m.ClientIP(rXRI); got != "127.0.0.1" {
		t.Fatalf("X-Real-IP should be ignored by default, got %q", got)
	}
	mXRI, err := auth.New(auth.Config{
		DataDir:        t.TempDir(),
		TrustedProxies: []string{"127.0.0.1"},
		TrustXRealIP:   true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := mXRI.ClientIP(rXRI); got != "198.51.100.77" {
		t.Fatalf("X-Real-IP when enabled got %q, want 198.51.100.77", got)
	}

	// Scheme check: http:// Origin rejected when SecureCookies=true (https expected).
	mSec, _, _ := newTestAuth(t, true, nil)
	httpOrigin := httptest.NewRequest(http.MethodPost, "https://chart.example.com/api/state", nil)
	httpOrigin.Host = "chart.example.com"
	httpOrigin.Header.Set("Origin", "http://chart.example.com")
	if mSec.CheckOrigin(httpOrigin) {
		t.Fatal("http:// Origin must be rejected when https is expected")
	}
	httpsOrigin := httptest.NewRequest(http.MethodPost, "https://chart.example.com/api/state", nil)
	httpsOrigin.Host = "chart.example.com"
	httpsOrigin.Header.Set("Origin", "https://chart.example.com")
	if !mSec.CheckOrigin(httpsOrigin) {
		t.Fatal("https:// same-origin should be allowed")
	}

	// Missing Origin/Referer rejected on cookie-authenticated state-changing requests.
	noOrigCookie := httptest.NewRequest(http.MethodPost, "https://chart.example.com/api/state", nil)
	noOrigCookie.Host = "chart.example.com"
	noOrigCookie.AddCookie(&http.Cookie{Name: mSec.SessionCookieName(), Value: "tok"})
	if mSec.CheckOrigin(noOrigCookie) {
		t.Fatal("missing Origin on cookie-authenticated request must be denied")
	}

	// PublicOrigins enforces exact origin + host allowlist (blocks DNS rebinding).
	mPub, err := auth.New(auth.Config{
		DataDir:       t.TempDir(),
		SecureCookies: true,
		PublicOrigins: []string{"https://chart.example.com", "https://box.example.org:8443"},
	})
	if err != nil {
		t.Fatal(err)
	}
	rebind := httptest.NewRequest(http.MethodGet, "https://evil.example/api/auth/status", nil)
	rebind.Host = "evil.example"
	if mPub.CheckHost(rebind) {
		t.Fatal("unknown Host must be rejected when PublicOrigins is configured")
	}
	okTS := httptest.NewRequest(http.MethodPost, "https://box.example.org:8443/api/state", nil)
	okTS.Host = "box.example.org:8443"
	okTS.Header.Set("Origin", "https://box.example.org:8443")
	if !mPub.CheckOrigin(okTS) {
		t.Fatal("the second PublicOrigin should be allowed")
	}
}

// Findings #8, #15 & Part B: idle timeout, LogoutAll, ChangePassword, independent setup limiter, Reset.
func TestIdleExpiryLogoutAllChangePasswordSetupLimiterAndReset(t *testing.T) {
	m, now, dir := newTestAuth(t, true, nil)

	// Setup has its own rate limiter independent of Login.
	code := m.SetupCode()
	tok1, err := m.Setup("10.0.0.5", code, "First-Strong-Pass!9")
	if err != nil {
		t.Fatalf("Setup: %v", err)
	}
	tok2, err := m.Login("10.0.0.5", "First-Strong-Pass!9", "", "")
	if err != nil {
		t.Fatalf("Login: %v", err)
	}

	// Idle expiry: advance 8 days without touching tok2 -> expired.
	*now = now.Add(4 * 24 * time.Hour)
	if !m.ValidSession(tok1) {
		t.Fatal("tok1 should be valid at 4 days")
	}
	*now = now.Add(4 * 24 * time.Hour) // day 8: tok1 touched at day 4 (4d idle -> valid), tok2 untouched (8d idle -> expired)
	if !m.ValidSession(tok1) {
		t.Fatal("tok1 should still be valid after refresh")
	}
	if m.ValidSession(tok2) {
		t.Fatal("tok2 should have expired after 7d idle timeout")
	}

	// ChangePassword: wrong current fails, weak new fails, valid change revokes old sessions.
	if _, err := m.ChangePassword("one", "wrong-current", "Second-Strong-Pass!9", ""); err != auth.ErrBadCredential {
		t.Fatalf("wrong current err = %v", err)
	}
	if _, err := m.ChangePassword("one", "First-Strong-Pass!9", "password1234", ""); err != auth.ErrWeakPassword {
		t.Fatalf("weak new err = %v", err)
	}
	tok3, err := m.ChangePassword("one", "First-Strong-Pass!9", "Second-Strong-Pass!9", "")
	if err != nil || !m.ValidSession(tok3) {
		t.Fatalf("ChangePassword failed: %v", err)
	}
	if m.ValidSession(tok1) {
		t.Fatal("old session tok1 should be revoked after ChangePassword")
	}
	if _, err := m.Login("10.0.0.5", "First-Strong-Pass!9", "", ""); err != auth.ErrBadCredential {
		t.Fatal("old password must no longer work")
	}

	// LogoutAll revokes all remaining sessions.
	if err := m.LogoutAll(); err != nil {
		t.Fatalf("LogoutAll: %v", err)
	}
	if m.ValidSession(tok3) {
		t.Fatal("tok3 should be revoked after LogoutAll")
	}

	// Issue a known-device cookie before Reset to confirm Reset invalidates it.
	rec := httptest.NewRecorder()
	m.SetKnownDeviceCookie(rec, httptest.NewRequest(http.MethodPost, "/", nil))
	oldDeviceCookie := rec.Result().Cookies()[0]

	// Part B: auth.Reset removes password, sessions, device-secret and writes new 0600 setup-code.
	newCode, codePath, err := auth.Reset(dir)
	if err != nil {
		t.Fatalf("auth.Reset: %v", err)
	}
	if len(newCode) < 16 {
		t.Fatalf("reset setup code too short: %q", newCode)
	}
	fi, err := os.Stat(codePath)
	if err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("setup-code stat=%v perm=%v, want 0600", err, fi.Mode().Perm())
	}
	for _, gone := range []string{"auth.json", "sessions.json", "device-secret"} {
		if _, err := os.Stat(filepath.Join(dir, gone)); !os.IsNotExist(err) {
			t.Fatalf("expected %s removed after Reset", gone)
		}
	}

	mAfter, err := auth.New(auth.Config{
		DataDir:        dir,
		SecureCookies:  true,
		Sleep:          func(time.Duration) {},
		ArgonTime:      1,
		ArgonMemoryKiB: 8 * 1024,
	})
	if err != nil {
		t.Fatalf("auth.New after reset: %v", err)
	}
	if !mAfter.NeedsSetup() || mAfter.SetupCode() != newCode {
		t.Fatalf("expected NeedsSetup with reset code")
	}
	reqOldDev := httptest.NewRequest(http.MethodPost, "https://example.com/api/login", nil)
	reqOldDev.AddCookie(oldDeviceCookie)
	if mAfter.KnownDevice(reqOldDev) != "" {
		t.Fatal("old known-device cookie must be invalid after Reset")
	}
}

// What ended while the disk took nothing is over at once, and does not come
// back with a restart once the disk works again.
func TestEndedSessionsAreWrittenWhenTheDiskWorksAgain(t *testing.T) {
	for name, end := range map[string]func(m *auth.Manager, token string) error{
		"one": func(m *auth.Manager, token string) error { _, err := m.Logout(token); return err },
		"all": func(m *auth.Manager, _ string) error { return m.LogoutAll() },
	} {
		t.Run(name, func(t *testing.T) {
			cfg := auth.Config{DataDir: t.TempDir(), ArgonTime: 1, ArgonMemoryKiB: 8 * 1024, TryAgain: 5 * time.Millisecond}
			m, err := auth.New(cfg)
			if err != nil {
				t.Fatal(err)
			}
			token, err := m.Setup("127.0.0.1", m.SetupCode(), "very-secure-password-123")
			if err != nil {
				t.Fatal(err)
			}
			// A directory in its place: nothing can be renamed over it, not even by root.
			file := filepath.Join(cfg.DataDir, "sessions.json")
			kept, err := os.ReadFile(file)
			if err != nil {
				t.Fatal(err)
			}
			if err := errors.Join(os.Remove(file), os.MkdirAll(filepath.Join(file, "x"), 0o700)); err != nil {
				t.Fatal(err)
			}
			if err := end(m, token); err == nil {
				t.Fatal("it was written")
			}
			if m.ValidSession(token) {
				t.Error("the session goes on")
			}
			if err := errors.Join(os.RemoveAll(file), os.WriteFile(file, kept, 0o600)); err != nil {
				t.Fatal(err)
			}
			for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(5 * time.Millisecond) {
				again, err := auth.New(cfg)
				if err != nil {
					t.Fatal(err)
				}
				if !again.ValidSession(token) {
					return
				}
				if time.Now().After(deadline) {
					t.Fatal("a restart brings it back")
				}
			}
		})
	}
}

// The disk took the new password, but not that all sessions are over, and the
// server was started again before it could.
func TestNoSessionOutlivesItsPassword(t *testing.T) {
	const first, next = "very-secure-password-123", "another-Horse-Battery-9"
	cfg := auth.Config{DataDir: t.TempDir(), ArgonTime: 1, ArgonMemoryKiB: 8 * 1024, TryAgain: time.Hour}
	start := func() *auth.Manager {
		t.Helper()
		m, err := auth.New(cfg)
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	m := start()
	old, err := m.Setup("127.0.0.1", m.SetupCode(), first)
	if err != nil {
		t.Fatal(err)
	}
	if !start().ValidSession(old) {
		t.Fatal("a restart ends the session")
	}
	file := filepath.Join(cfg.DataDir, "sessions.json")
	kept, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	// As a version before has written it: it goes on.
	var plain map[string]any
	if err := json.Unmarshal(kept, &plain); err != nil {
		t.Fatal(err)
	}
	delete(plain, "under")
	before, _ := json.Marshal(plain)
	if err := os.WriteFile(file, before, 0o600); err != nil {
		t.Fatal(err)
	}
	if !start().ValidSession(old) {
		t.Fatal("the update ends the session")
	}

	if err := errors.Join(os.Remove(file), os.MkdirAll(filepath.Join(file, "x"), 0o700)); err != nil {
		t.Fatal(err)
	}
	if _, err := m.ChangePassword("s", first, next, ""); !errors.Is(err, auth.ErrOnlyPassword) {
		t.Fatalf("the new password: %v", err)
	}
	if err := errors.Join(os.RemoveAll(file), os.WriteFile(file, kept, 0o600)); err != nil {
		t.Fatal(err)
	}
	again := start()
	if again.ValidSession(old) {
		t.Error("the session from before the new password counts again")
	}
	now, err := again.Login("127.0.0.1", next, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if last := start(); !last.ValidSession(now) || last.ValidSession(old) {
		t.Error("after signing in and one more start")
	}
}
