package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"os"
	"regexp"
	"slices"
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
	return m.newDeviceSecretLocked()
}

// newDeviceSecretLocked makes every known-device cookie there is worthless, on
// the disk first: when that fails, all is as before.
func (m *Manager) newDeviceSecretLocked() error {
	sec, err := newSecret()
	if err == nil {
		err = m.writeSecret(sec)
	}
	if err != nil {
		return err
	}
	m.deviceSecret, m.secretWaits = sec, false
	return nil
}

func newSecret() ([]byte, error) {
	sec := make([]byte, 32)
	if _, err := rand.Read(sec); err != nil {
		return nil, fmt.Errorf("generate device secret: %w", err)
	}
	return sec, nil
}

func (m *Manager) writeSecret(sec []byte) error {
	if err := fsutil.WriteFileAtomic(m.deviceSecretPath, []byte(hex.EncodeToString(sec)+"\n")); err != nil {
		return fmt.Errorf("write device-secret: %w", err)
	}
	return nil
}

// SecureCookies reports whether cookies are marked Secure (and __Host- prefixed).
func (m *Manager) SecureCookies() bool {
	return m.cfg.SecureCookies
}

// Browsers share the cookies of a host between all its ports. A second
// installation under the same name therefore has cookies of its own, by
// Config.Instance: it neither reads, sets nor deletes those of the first.
var instanceName = regexp.MustCompile(`\A[a-z0-9]{1,16}\z`)

// Names from before the program was called Chartwick. Who is signed in by one of
// these cookies stays so: they are read as those of today are, by the same
// checks, until they run out, and TakeOver puts one with the name of today
// beside them. An instance does not know them.
const (
	earlierSessionCookie = "openbar_session"
	earlierDeviceCookie  = "openbar_device"
	earlierDeviceWords   = "openbar-known-device:"
)

const deviceWords = "chartwick-known-device:"

// hostOnly is name as it is with the security flags of m. The browser takes
// one with the prefix only with Secure, for this host and all its paths.
func (m *Manager) hostOnly(name string) string {
	if m.cfg.SecureCookies {
		return "__Host-" + name
	}
	return name
}

func (m *Manager) ownName(name string) string {
	if m.cfg.Instance != "" {
		name += "_" + m.cfg.Instance
	}
	return m.hostOnly(name)
}

// SessionCookieName returns the active session cookie name.
func (m *Manager) SessionCookieName() string { return m.ownName(CookieName) }

// DeviceCookieName returns the active known-device cookie name.
func (m *Manager) DeviceCookieName() string { return m.ownName(DeviceCookieName) }

// mostCookies of one name are looked at.
const mostCookies = 8

// cookiesNamed are those of r with this name, the first of them. Whoever has
// another page under the same host, on any of its ports, can put a second one
// before ours, for a longer path. Only the prefix __Host- is safe from that.
func cookiesNamed(r *http.Request, name string) []*http.Cookie {
	list := r.CookiesNamed(name)
	return list[:min(len(list), mostCookies)]
}

// Tokens are the session cookies of r, those with the name of today first.
func (m *Manager) Tokens(r *http.Request) []string {
	names := []string{m.SessionCookieName()}
	if m.cfg.Instance == "" {
		names = append(names, m.hostOnly(earlierSessionCookie))
	}
	var out []string
	for _, name := range names {
		for _, c := range cookiesNamed(r, name) {
			if c.Value != "" && !slices.Contains(out, c.Value) {
				out = append(out, c.Value)
			}
		}
	}
	return out
}

// tokenOf is the cookie that counts: the first whose session lasts, or else the
// first. The other may be of a session that has ended while a version that knows
// only the other name ran.
func (m *Manager) tokenOf(r *http.Request) string {
	tokens := m.Tokens(r)
	if len(tokens) == 0 {
		return ""
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, t := range tokens {
		if m.lastsLocked(hashToken(t)) {
			return t
		}
	}
	return tokens[0]
}

func (m *Manager) setCookie(w http.ResponseWriter, name, value string, until time.Time) {
	c := &http.Cookie{
		Name:     name,
		Value:    value,
		Path:     "/",
		MaxAge:   int(until.Sub(m.now()) / time.Second),
		Expires:  until,
		HttpOnly: true,
		Secure:   m.cfg.SecureCookies,
		SameSite: http.SameSiteStrictMode,
	}
	if value == "" || c.MaxAge <= 0 {
		c.Value, c.MaxAge, c.Expires = "", -1, time.Unix(0, 0)
	}
	http.SetCookie(w, c)
}

// dropEarlier deletes the cookie with an earlier name, if r has it.
func (m *Manager) dropEarlier(w http.ResponseWriter, r *http.Request, name string) {
	if m.cfg.Instance != "" {
		return
	}
	if _, err := r.Cookie(m.hostOnly(name)); err == nil {
		m.setCookie(w, m.hostOnly(name), "", time.Time{})
	}
}

// SetSessionCookie writes the cookie of a new session with strict security
// flags, in place of what r has.
func (m *Manager) SetSessionCookie(w http.ResponseWriter, r *http.Request, token string) {
	m.setCookie(w, m.SessionCookieName(), token, m.now().Add(SessionTTL))
	m.dropEarlier(w, r, earlierSessionCookie)
}

// ClearSessionCookie expires the session cookies.
func (m *Manager) ClearSessionCookie(w http.ResponseWriter, r *http.Request) {
	m.setCookie(w, m.SessionCookieName(), "", time.Time{})
	m.dropEarlier(w, r, earlierSessionCookie)
}

// SetKnownDeviceCookie issues a signed HMAC cookie marking this browser as a
// previously authenticated device, which the per-IP/global login blocks do not
// stop. Each cookie has a count of its own (see devices.go).
func (m *Manager) SetKnownDeviceCookie(w http.ResponseWriter, r *http.Request) {
	val, err := m.mintKnownDeviceToken()
	if err != nil {
		return
	}
	m.setCookie(w, m.DeviceCookieName(), val, m.now().Add(KnownDeviceTTL))
	m.dropEarlier(w, r, earlierDeviceCookie)
}

// KnownDevice verifies the signed known-device cookie on r and returns the
// number the device goes by, "" without a valid one.
func (m *Manager) KnownDevice(r *http.Request) string {
	device, _, _ := m.knownDevice(r)
	return device
}

// knownDevice also tells when the cookie was made, and whether it is the one
// with the earlier name, which counts where there is no valid one of today.
func (m *Manager) knownDevice(r *http.Request) (device string, made int64, earlier bool) {
	for _, c := range cookiesNamed(r, m.DeviceCookieName()) {
		if device, made, ok := m.verifyKnownDeviceToken(m.deviceWords(), c.Value); ok {
			return device, made, false
		}
	}
	if m.cfg.Instance != "" {
		return "", 0, false
	}
	for _, c := range cookiesNamed(r, m.hostOnly(earlierDeviceCookie)) {
		if device, made, ok := m.verifyKnownDeviceToken(earlierDeviceWords, c.Value); ok {
			return device, made, true
		}
	}
	return "", 0, false
}

// TakeOver gives a browser that has only cookies with the earlier names the
// same ones with those of today: the same session, and the same device with its
// count of wrong passwords, neither for longer than it had. The earlier ones
// stay until they run out or the browser signs in or out, for versions that know
// only those.
func (m *Manager) TakeOver(w http.ResponseWriter, r *http.Request) {
	if m.cfg.Instance != "" {
		return
	}
	if token := m.tokenOf(r); token != "" {
		has := func(c *http.Cookie) bool { return c.Value == token }
		if !slices.ContainsFunc(cookiesNamed(r, m.SessionCookieName()), has) {
			m.mu.Lock()
			h := hashToken(token)
			lasts, until := m.lastsLocked(h), m.sessions[h].ExpiresAt
			m.mu.Unlock()
			if lasts {
				m.setCookie(w, m.SessionCookieName(), token, time.Unix(until, 0))
			}
		}
	}
	if device, made, earlier := m.knownDevice(r); earlier {
		m.setCookie(w, m.DeviceCookieName(), m.deviceToken(device, made), time.Unix(made, 0).Add(KnownDeviceTTL))
	}
}

func (m *Manager) mintKnownDeviceToken() (string, error) {
	nonce := make([]byte, 16)
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	return m.deviceToken(hex.EncodeToString(nonce), m.now().Unix()), nil
}

func (m *Manager) deviceToken(device string, made int64) string {
	ts := strconv.FormatInt(made, 10)
	return device + "." + ts + "." + hex.EncodeToString(m.deviceMAC(m.deviceWords(), device, ts))
}

// deviceWords are what the cookies of this installation are signed with beside
// the secret: a copy of the data has the same secret.
func (m *Manager) deviceWords() string {
	if m.cfg.Instance != "" {
		return m.cfg.Instance + "." + deviceWords
	}
	return deviceWords
}

func (m *Manager) verifyKnownDeviceToken(words, val string) (device string, made int64, ok bool) {
	parts := strings.Split(val, ".")
	if len(parts) != 3 || len(parts[0]) != 32 || parts[1] == "" || len(parts[2]) != 64 {
		return "", 0, false
	}
	ts, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil {
		return "", 0, false
	}
	now := m.now().Unix()
	if ts > now+300 || now-ts > int64(KnownDeviceTTL/time.Second) {
		return "", 0, false
	}
	gotMAC, err := hex.DecodeString(parts[2])
	if err != nil || !hmac.Equal(gotMAC, m.deviceMAC(words, parts[0], parts[1])) {
		return "", 0, false
	}
	return parts[0], ts, true
}

func (m *Manager) deviceMAC(words, nonceHex, ts string) []byte {
	m.mu.Lock()
	mac := hmac.New(sha256.New, m.deviceSecret)
	m.mu.Unlock()
	mac.Write([]byte(words))
	mac.Write([]byte(nonceHex))
	mac.Write([]byte(":"))
	mac.Write([]byte(ts))
	return mac.Sum(nil)
}
