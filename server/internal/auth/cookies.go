package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"chartwick/internal/fsutil"
)

func (m *Manager) ensureDeviceSecret() error {
	if data, err := os.ReadFile(m.deviceSecretPath); err == nil {
		dec, decErr := hex.DecodeString(strings.TrimSpace(string(data)))
		if decErr == nil && len(dec) >= 32 {
			m.deviceSecret = dec
			return nil
		}
	}
	sec := make([]byte, 32)
	if _, err := rand.Read(sec); err != nil {
		return fmt.Errorf("generate device secret: %w", err)
	}
	if err := fsutil.WriteFileAtomic(m.deviceSecretPath, []byte(hex.EncodeToString(sec)+"\n")); err != nil {
		return fmt.Errorf("write device-secret: %w", err)
	}
	m.deviceSecret = sec
	return nil
}

// SecureCookies reports whether cookies are marked Secure (and __Host- prefixed).
func (m *Manager) SecureCookies() bool {
	return m.cfg.SecureCookies
}

// SessionCookieName returns the active session cookie name.
func (m *Manager) SessionCookieName() string {
	if m.cfg.SecureCookies {
		return SecureCookieName
	}
	return CookieName
}

// DeviceCookieName returns the active known-device cookie name.
func (m *Manager) DeviceCookieName() string {
	if m.cfg.SecureCookies {
		return SecureDeviceCookieName
	}
	return DeviceCookieName
}

// SetSessionCookie writes the session cookie with strict security flags.
func (m *Manager) SetSessionCookie(w http.ResponseWriter, token string) {
	http.SetCookie(w, &http.Cookie{
		Name:     m.SessionCookieName(),
		Value:    token,
		Path:     "/",
		MaxAge:   int(SessionTTL / time.Second),
		Expires:  m.now().Add(SessionTTL),
		HttpOnly: true,
		Secure:   m.cfg.SecureCookies,
		SameSite: http.SameSiteStrictMode,
	})
}

// ClearSessionCookie expires the session cookie.
func (m *Manager) ClearSessionCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name:     m.SessionCookieName(),
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		Expires:  time.Unix(0, 0),
		HttpOnly: true,
		Secure:   m.cfg.SecureCookies,
		SameSite: http.SameSiteStrictMode,
	})
}

// SetKnownDeviceCookie issues a signed HMAC cookie marking this browser as a
// previously authenticated device, which the per-IP/global login blocks do not
// stop. Each cookie has a count of its own (see devices.go).
func (m *Manager) SetKnownDeviceCookie(w http.ResponseWriter) {
	val, err := m.mintKnownDeviceToken()
	if err != nil {
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name:     m.DeviceCookieName(),
		Value:    val,
		Path:     "/",
		MaxAge:   int(KnownDeviceTTL / time.Second),
		Expires:  m.now().Add(KnownDeviceTTL),
		HttpOnly: true,
		Secure:   m.cfg.SecureCookies,
		SameSite: http.SameSiteStrictMode,
	})
}

// KnownDevice verifies the signed known-device cookie on r and returns the
// number the device goes by, "" without a valid one.
func (m *Manager) KnownDevice(r *http.Request) string {
	c, err := r.Cookie(m.DeviceCookieName())
	if err != nil || !m.verifyKnownDeviceToken(c.Value) {
		return ""
	}
	device, _, _ := strings.Cut(c.Value, ".")
	return device
}

func (m *Manager) mintKnownDeviceToken() (string, error) {
	nonce := make([]byte, 16)
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	nonceHex := hex.EncodeToString(nonce)
	ts := strconv.FormatInt(m.now().Unix(), 10)
	m.mu.Lock()
	sec := m.deviceSecret
	m.mu.Unlock()
	mac := computeDeviceMAC(sec, nonceHex, ts)
	return nonceHex + "." + ts + "." + hex.EncodeToString(mac), nil
}

func (m *Manager) verifyKnownDeviceToken(val string) bool {
	parts := strings.Split(val, ".")
	if len(parts) != 3 || len(parts[0]) != 32 || parts[1] == "" || len(parts[2]) != 64 {
		return false
	}
	ts, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil {
		return false
	}
	now := m.now().Unix()
	if ts > now+300 || now-ts > int64(KnownDeviceTTL/time.Second) {
		return false
	}
	gotMAC, err := hex.DecodeString(parts[2])
	if err != nil {
		return false
	}
	m.mu.Lock()
	sec := m.deviceSecret
	m.mu.Unlock()
	wantMAC := computeDeviceMAC(sec, parts[0], parts[1])
	return hmac.Equal(gotMAC, wantMAC)
}

func computeDeviceMAC(secret []byte, nonceHex, ts string) []byte {
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte("chartwick-known-device:"))
	mac.Write([]byte(nonceHex))
	mac.Write([]byte(":"))
	mac.Write([]byte(ts))
	return mac.Sum(nil)
}
