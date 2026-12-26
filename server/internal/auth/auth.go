// Package auth implements single-user authentication: first-run setup code,
// Argon2id password hashing behind a global concurrency semaphore, persistent
// server-side sessions with idle expiry, known-device HMAC cookies, per-IP
// (/64 for IPv6) + global-delay login throttling, and strict Origin/Host checks.
package auth

import (
	"cmp"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/netip"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"chartwick/internal/fsutil"
)

const (
	CookieName       = "chartwick_session" // with __Host- before it where cookies are Secure
	DeviceCookieName = "chartwick_device"

	MinPasswordLength = 12
	MaxPasswordBytes  = 1024
	SessionTTL        = 30 * 24 * time.Hour
	SessionIdleTTL    = 7 * 24 * time.Hour
	KnownDeviceTTL    = 365 * 24 * time.Hour

	defaultIPWindow     = 15 * time.Minute
	defaultIPMaxTries   = 5
	defaultGlobWindow   = 15 * time.Minute
	defaultGlobMaxTries = 30
)

var (
	ErrAlreadySetup  = errors.New("password is already configured")
	ErrNotSetup      = errors.New("server setup is not complete")
	ErrInvalidCode   = errors.New("invalid setup code")
	ErrWeakPassword  = errors.New("password must be at least 12 characters, not a common password, and use varied characters")
	ErrBadCredential = errors.New("invalid password")
	ErrRateLimited   = errors.New("too many login attempts; please try again later")
	ErrNoSession     = errors.New("no such session")
	ErrInstance      = errors.New("the name of the instance must be 1 to 16 of a-z and 0-9")
	// ErrOnlyPassword: every session is over, and there is no new one.
	ErrOnlyPassword = errors.New("the password was changed, but the server could not store the new session; sign in with the new password")
)

// Config configures the auth manager.
type Config struct {
	DataDir        string
	SecureCookies  bool
	TrustedProxies []string // IPs or CIDRs allowed to set X-Forwarded-For
	TrustXRealIP   bool     // explicitly opt in to X-Real-IP fallback from trusted proxies
	PublicOrigins  []string // optional allowed origins (e.g. "https://chart.example.com")
	// Instance is a short name for a second installation under the same host
	// name, whose cookies must not be those of the first; see cookies.go.
	Instance string

	// Optional overrides for tests.
	Now            func() time.Time
	Sleep          func(time.Duration)
	Warn           func(string)
	IPMaxAttempts  int
	IPWindow       time.Duration
	GlobalMaxTries int
	GlobalWindow   time.Duration
	SessionIdleTTL time.Duration
	TryAgain       time.Duration // after sessions.json could not be written
	ArgonTime      uint32
	ArgonMemoryKiB uint32
	ArgonSlots     int
}

// Manager handles setup, login, sessions, rate limiting, known-device cookies,
// and Origin/Host validation.
type Manager struct {
	cfg              Config
	authPath         string
	setupCodePath    string
	sessionsPath     string
	deviceSecretPath string
	secondPath       string
	devicesPath      string
	trustedNets      []netip.Prefix
	publicOrigins    map[string]struct{} // normalized "scheme://host" (lowercase)
	publicHosts      map[string]struct{} // normalized "host" (lowercase)
	publicHostList   []string
	now              func() time.Time
	sleep            func(time.Duration)
	warn             func(string)
	ipMaxTries       int
	ipWindow         time.Duration
	globMaxTries     int
	globWindow       time.Duration
	idleTTL          time.Duration
	argonTime        uint32
	argonMemoryKiB   uint32
	argonSem         chan struct{}

	mu               sync.Mutex
	pass             *passwordFile
	setupCode        string
	deviceSecret     []byte
	secretWaits      bool                     // to be written, as the disk refused it
	sessions         map[string]sessionRecord // keyed by hex(sha256(token))
	trying           bool                     // to write that some are over
	tryAgain         time.Duration
	nextAttemptID    uint64
	ipFails          map[string][]failAttempt
	globalFails      []failAttempt
	setupIPFails     map[string][]failAttempt
	setupGlobalFails []failAttempt
	second           *secondFactor // nil while it is off
	pending          *pendingSecond
	deviceTries      map[string][]int64 // times of wrong passwords by known device
	lastXFFWarn      time.Time
}

// New initializes the auth manager, loading any existing password, sessions,
// and known-device HMAC secret from cfg.DataDir. If no password is set yet,
// it creates (or loads) a one-time setup code in data/setup-code (mode 0600).
func New(cfg Config) (*Manager, error) {
	if cfg.Instance != "" && !instanceName.MatchString(cfg.Instance) {
		return nil, ErrInstance // not taken for none: that would be the cookies of the other installation
	}
	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return nil, fmt.Errorf("auth mkdir: %w", err)
	}
	proxies, err := parseTrustedProxies(cfg.TrustedProxies)
	if err != nil {
		return nil, err
	}
	pubOrigins, pubHosts, pubHostList, err := parsePublicOrigins(cfg.PublicOrigins)
	if err != nil {
		return nil, err
	}
	slots := cfg.ArgonSlots
	if slots <= 0 {
		slots = 1
	}
	m := &Manager{
		cfg:              cfg,
		authPath:         filepath.Join(cfg.DataDir, "auth.json"),
		setupCodePath:    filepath.Join(cfg.DataDir, "setup-code"),
		sessionsPath:     filepath.Join(cfg.DataDir, "sessions.json"),
		deviceSecretPath: filepath.Join(cfg.DataDir, "device-secret"),
		secondPath:       filepath.Join(cfg.DataDir, secondFile),
		devicesPath:      filepath.Join(cfg.DataDir, devicesFile),
		trustedNets:      proxies,
		publicOrigins:    pubOrigins,
		publicHosts:      pubHosts,
		publicHostList:   pubHostList,
		now:              cfg.Now,
		sleep:            cfg.Sleep,
		warn:             cfg.Warn,
		ipMaxTries:       cfg.IPMaxAttempts,
		ipWindow:         cfg.IPWindow,
		globMaxTries:     cfg.GlobalMaxTries,
		globWindow:       cfg.GlobalWindow,
		idleTTL:          cfg.SessionIdleTTL,
		tryAgain:         cmp.Or(cfg.TryAgain, 10*time.Second),
		argonTime:        cfg.ArgonTime,
		argonMemoryKiB:   cfg.ArgonMemoryKiB,
		argonSem:         make(chan struct{}, slots),
		sessions:         map[string]sessionRecord{},
		ipFails:          map[string][]failAttempt{},
		setupIPFails:     map[string][]failAttempt{},
	}
	if m.now == nil {
		m.now = time.Now
	}
	if m.sleep == nil {
		m.sleep = time.Sleep
	}
	if m.warn == nil {
		m.warn = func(msg string) { log.Print(msg) }
	}
	if m.ipMaxTries <= 0 {
		m.ipMaxTries = defaultIPMaxTries
	}
	if m.ipWindow <= 0 {
		m.ipWindow = defaultIPWindow
	}
	if m.globMaxTries <= 0 {
		m.globMaxTries = defaultGlobMaxTries
	}
	if m.globWindow <= 0 {
		m.globWindow = defaultGlobWindow
	}
	if m.idleTTL <= 0 {
		m.idleTTL = SessionIdleTTL
	}
	if m.argonTime == 0 {
		m.argonTime = 3
	}
	if m.argonMemoryKiB == 0 {
		m.argonMemoryKiB = 64 * 1024 // 64 MiB
	}

	if err := m.ensureDeviceSecret(); err != nil {
		return nil, err
	}
	if err := m.loadPassword(); err != nil {
		return nil, err
	}
	if err := m.loadSessions(); err != nil {
		return nil, err
	}
	m.loadSecond()
	m.loadDeviceTries()
	if m.pass == nil {
		// After a reset the server that ran meanwhile has written its sessions
		// once more: they do not outlive the password.
		if len(m.sessions) > 0 {
			clear(m.sessions)
			if err := m.saveSessionsLocked(); err != nil {
				return nil, err
			}
		}
		if err := m.ensureSetupCode(); err != nil {
			return nil, err
		}
	}
	return m, nil
}

// Reset removes the password hash, all sessions, known-device secrets and the
// second factor from dataDir, then writes a fresh one-time setup code to dataDir/setup-code (0600).
func Reset(dataDir string) (code string, codePath string, err error) {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return "", "", fmt.Errorf("auth reset mkdir: %w", err)
	}
	for _, name := range []string{"auth.json", "sessions.json", "device-secret", "setup-code", secondFile, devicesFile} {
		if rmErr := os.Remove(filepath.Join(dataDir, name)); rmErr != nil && !os.IsNotExist(rmErr) {
			return "", "", fmt.Errorf("remove %s: %w", name, rmErr)
		}
	}
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", "", fmt.Errorf("generate setup code: %w", err)
	}
	code = hex.EncodeToString(buf)
	codePath = filepath.Join(dataDir, "setup-code")
	if err := fsutil.WriteFileAtomic(codePath, []byte(code+"\n")); err != nil {
		return "", "", fmt.Errorf("write setup-code: %w", err)
	}
	return code, codePath, nil
}

func (m *Manager) ensureSetupCode() error {
	if data, err := os.ReadFile(m.setupCodePath); err == nil {
		code := strings.TrimSpace(string(data))
		if len(code) >= 16 {
			m.setupCode = code
			return nil
		}
	}
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Errorf("generate setup code: %w", err)
	}
	code := hex.EncodeToString(buf)
	if err := fsutil.WriteFileAtomic(m.setupCodePath, []byte(code+"\n")); err != nil {
		return fmt.Errorf("write setup-code: %w", err)
	}
	m.setupCode = code
	return nil
}

// NeedsSetup reports whether initial password setup has not been completed.
func (m *Manager) NeedsSetup() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.pass == nil
}

// SetupCode returns the active one-time setup code, or "" if already set up.
func (m *Manager) SetupCode() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.pass != nil {
		return ""
	}
	return m.setupCode
}

// Setup sets the initial password using the one-time setup code, deletes
// data/setup-code, and returns a new session token. Setup has its own rate
// limiter independent of Login.
func (m *Manager) Setup(ip, code, password string) (string, error) {
	key := rateLimitKey(ip)

	m.mu.Lock()
	if m.pass != nil {
		m.mu.Unlock()
		return "", ErrAlreadySetup
	}
	if err := m.checkIPRateLimitLocked(m.setupIPFails, key); err != nil {
		m.mu.Unlock()
		return "", err
	}
	cleanCode := strings.TrimSpace(code)
	if len(cleanCode) == 0 || subtle.ConstantTimeCompare([]byte(cleanCode), []byte(m.setupCode)) != 1 {
		_, ipCount, globCount := m.recordAttemptLocked(m.setupIPFails, &m.setupGlobalFails, key)
		delay := m.failureDelay(ipCount, globCount)
		m.mu.Unlock()
		if delay > 0 {
			m.sleep(delay)
		}
		return "", ErrInvalidCode
	}
	if err := ValidatePassword(password); err != nil {
		m.mu.Unlock()
		return "", err
	}
	// Reserve Argon2 concurrency slot without blocking.
	select {
	case m.argonSem <- struct{}{}:
	default:
		m.mu.Unlock()
		return "", ErrRateLimited
	}
	m.mu.Unlock()

	pf, err := m.hashPassword(password)
	<-m.argonSem
	if err != nil {
		return "", err
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if m.pass != nil {
		return "", ErrAlreadySetup
	}
	data, err := json.MarshalIndent(pf, "", "  ")
	if err != nil {
		return "", err
	}
	if err := fsutil.WriteFileAtomic(m.authPath, data); err != nil {
		return "", fmt.Errorf("write auth.json: %w", err)
	}
	_ = os.Remove(m.setupCodePath)
	m.pass = pf
	m.setupCode = ""
	delete(m.setupIPFails, key)

	go debug.FreeOSMemory()
	return m.createSessionLocked()
}

// Login verifies the password (with Argon2 behind a global concurrency
// semaphore, pre-counted failure attempts, per-IP /64 rate limiting, global
// delay without hard lockout) and returns a new session token on success.
// device is what KnownDevice says of the browser: one that has signed in before
// is limited by itself, not with the strangers. With the second factor on, code
// is one of the authenticator app or a recovery code: ErrNeedCode when it is
// missing. The password comes first, so nobody without it learns whether there
// is one.
func (m *Manager) Login(ip, password, code, device string) (string, error) {
	if len(password) > MaxPasswordBytes {
		return "", ErrBadCredential
	}
	key := rateLimitKey(ip)

	// Fast non-blocking concurrency gate so parallel bursts get 429 immediately
	// without allocating multiple 64 MiB Argon2 workspaces.
	select {
	case m.argonSem <- struct{}{}:
	default:
		return "", ErrRateLimited
	}

	m.mu.Lock()
	if m.pass == nil {
		m.mu.Unlock()
		<-m.argonSem
		return "", ErrNotSetup
	}
	var attemptID uint64
	var ipCount, globCount int
	var triedAt int64
	if device != "" {
		var err error
		if triedAt, err = m.tryDeviceLocked(device); err != nil {
			m.mu.Unlock()
			<-m.argonSem
			return "", err
		}
	} else {
		if err := m.checkIPRateLimitLocked(m.ipFails, key); err != nil {
			m.mu.Unlock()
			<-m.argonSem
			return "", err
		}
		// Count the attempt as a failure BEFORE running Argon2 so concurrent
		// batches cannot slip past the rate limit. Removed on success below.
		attemptID, ipCount, globCount = m.recordAttemptLocked(m.ipFails, &m.globalFails, key)
	}
	pass := m.pass
	pf := *pass
	m.mu.Unlock()

	ok := verifyPassword(&pf, password)
	// Release Argon2 slot before any failure backoff sleep so an attacker's
	// sleep does not block legitimate logins.
	<-m.argonSem

	m.mu.Lock()
	if ok = ok && m.pass == pass; !ok { // or it was changed meanwhile
		var delay time.Duration
		if device != "" {
			m.wrongDeviceLocked(device)
			delay = 250 * time.Millisecond
		} else {
			delay = m.failureDelay(ipCount, globCount)
		}
		m.mu.Unlock()
		if delay > 0 {
			m.sleep(delay)
		}
		return "", ErrBadCredential
	}

	if device != "" {
		m.rightDeviceLocked(device, triedAt)
	}
	if attemptID != 0 {
		m.globalFails = removeAttempt(m.globalFails, attemptID)
	}
	delete(m.ipFails, key)
	if m.second != nil {
		if err := m.takeCodeLocked(code, device != ""); err != nil {
			m.mu.Unlock()
			if errors.Is(err, ErrBadCode) {
				m.sleep(time.Second)
			}
			return "", err
		}
	}
	token, err := m.createSessionLocked()
	m.mu.Unlock()
	// The 64 MB of the hash would stay until the next collection, which a quiet
	// server has minutes later. Only here: a stranger's attempts, which fail,
	// cannot have the whole process collected.
	go debug.FreeOSMemory()
	return token, err
}

// ChangePassword puts newPassword in the place of currentPassword for somebody
// who is signed in, ends all sessions and returns a new one. Wrong passwords
// count for the session as they do for the second factor, and with that on it
// takes a code too: a session somebody else got hold of is not enough to find
// out the password, nor to shut out the others with it.
func (m *Manager) ChangePassword(session, currentPassword, newPassword, code string) (string, error) {
	if len(currentPassword) > MaxPasswordBytes {
		return "", ErrBadCredential
	}
	if err := ValidatePassword(newPassword); err != nil {
		return "", err
	}

	select {
	case m.argonSem <- struct{}{}:
	default:
		return "", ErrRateLimited
	}
	pass := m.passNow()
	err := m.tryPassword(session, currentPassword)
	var newPF *passwordFile
	if err == nil {
		newPF, err = m.hashPassword(newPassword)
	}
	<-m.argonSem
	if err != nil {
		return "", err
	}
	data, err := json.MarshalIndent(newPF, "", "  ")
	if err != nil {
		return "", err
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if m.pass != pass {
		return "", ErrBadCredential
	}
	if m.second != nil {
		if err := m.takeCodeLocked(code, true); err != nil {
			return "", err
		}
	}
	// First, as it does no harm alone: whoever knew the password until now may
	// have made many known devices, each with tries of its own.
	if err := m.newDeviceSecretLocked(); err != nil {
		return "", err
	}
	if err := fsutil.WriteFileAtomic(m.authPath, data); err != nil {
		return "", fmt.Errorf("write auth.json: %w", err)
	}
	m.pass = newPF
	clear(m.sessions)
	token, err := m.createSessionLocked()
	if err != nil {
		_ = m.endedLocked()
		return "", fmt.Errorf("%w: %w", ErrOnlyPassword, err)
	}
	return token, nil
}

// Flush persists active sessions atomically to disk (used on graceful shutdown).
func (m *Manager) Flush() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	return errors.Join(m.saveSessionsLocked(), m.saveSecretLocked())
}
