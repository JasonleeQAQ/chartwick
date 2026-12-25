package auth

import (
	"cmp"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"

	"chartwick/internal/fsutil"
)

type sessionRecord struct {
	TokenHash  string `json:"tokenHash"`
	CreatedAt  int64  `json:"createdAt"`
	ExpiresAt  int64  `json:"expiresAt"`
	LastUsedAt int64  `json:"lastUsedAt,omitempty"`
	// ID names the session to the user. It is random: nothing about the token
	// can be learnt from it.
	ID string `json:"id,omitempty"`
	// Agent and Address are the browser and the network it was last used from.
	Agent   string `json:"agent,omitempty"`
	Address string `json:"address,omitempty"`
	movedAt int64  // when these were written last: a phone changes networks often
}

type sessionsFile struct {
	// Under names the password these sessions belong to. It is missing in
	// files of versions before.
	Under string `json:"under,omitempty"`
	// Instance is the installation they belong to, see Config.Instance.
	Instance string          `json:"instance,omitempty"`
	Sessions []sessionRecord `json:"sessions"`
}

// name is another one for each password that is set, also for the same word
// again, and tells nothing about it.
func (p *passwordFile) name() string {
	if p == nil {
		return ""
	}
	sum := sha256.Sum256([]byte("sessions of " + p.Salt + p.Hash))
	return hex.EncodeToString(sum[:8])
}

func (m *Manager) loadSessions() error {
	data, err := os.ReadFile(m.sessionsPath)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read sessions.json: %w", err)
	}
	var sf sessionsFile
	if err := json.Unmarshal(data, &sf); err != nil {
		return fmt.Errorf("parse sessions.json: %w", err)
	}
	if sf.Under != "" && sf.Under != m.pass.name() || sf.Instance != m.cfg.Instance {
		// A new password ended them, but the disk took only that. Or they came
		// with a copy of the data of another installation: one that is ended
		// there would go on here.
		_ = m.endedLocked()
		return nil
	}
	now := m.now().Unix()
	idleSec := int64(m.idleTTL / time.Second)
	for _, s := range sf.Sessions {
		if s.LastUsedAt == 0 {
			s.LastUsedAt = s.CreatedAt
		}
		if s.ID == "" { // of an earlier version
			s.ID = newSessionID()
		}
		if s.TokenHash != "" && s.ExpiresAt > now && (now-s.LastUsedAt) < idleSec {
			m.sessions[s.TokenHash] = s
		}
	}
	return nil
}

func (m *Manager) saveSessionsLocked() error {
	now := m.now().Unix()
	idleSec := int64(m.idleTTL / time.Second)
	list := make([]sessionRecord, 0, len(m.sessions))
	for k, s := range m.sessions {
		if s.LastUsedAt == 0 {
			s.LastUsedAt = s.CreatedAt
		}
		if s.ExpiresAt <= now || (now-s.LastUsedAt) >= idleSec {
			delete(m.sessions, k)
			continue
		}
		list = append(list, s)
	}
	data, err := json.MarshalIndent(sessionsFile{Under: m.pass.name(), Instance: m.cfg.Instance, Sessions: list}, "", "  ")
	if err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(m.sessionsPath, data)
}

// endedLocked writes that sessions are over. They are, whether that works or
// not; when it does not, it is tried until it does, as the file would bring
// them back at the next start.
func (m *Manager) endedLocked() error {
	err := errors.Join(m.saveSessionsLocked(), m.saveSecretLocked())
	if err != nil && !m.trying {
		m.trying = true
		time.AfterFunc(m.tryAgain, func() {
			m.mu.Lock()
			defer m.mu.Unlock()
			m.trying = false
			_ = m.endedLocked()
		})
	}
	return err
}

// saveSecretLocked writes a secret for the devices that is only in memory yet.
func (m *Manager) saveSecretLocked() error {
	if !m.secretWaits {
		return nil
	}
	err := m.writeSecret(m.deviceSecret)
	m.secretWaits = err != nil
	return err
}

// Authenticate checks the session cookie of r.
func (m *Manager) Authenticate(r *http.Request) bool {
	from := &origin{agent: agentOf(r), address: m.ClientIP(r)}
	return m.valid(m.SessionHashFromRequest(r), from)
}

// origin is what a request says of the device it comes from.
type origin struct{ agent, address string }

const maxAgent = 300

// agentOf is the name the browser gives itself, without anything that could
// not be shown.
func agentOf(r *http.Request) string {
	s := strings.Map(func(c rune) rune {
		if c < ' ' || c > '~' {
			return -1
		}
		return c
	}, r.UserAgent())
	return s[:min(len(s), maxAgent)]
}

// SessionHashFromRequest returns the SHA-256 hex hash of the session cookie
// on r, or "" if absent.
func (m *Manager) SessionHashFromRequest(r *http.Request) string {
	token := m.tokenOf(r)
	if token == "" {
		return ""
	}
	return hashToken(token)
}

// lastsLocked is whether the session with this hash is neither ended nor past
// its time.
func (m *Manager) lastsLocked(h string) bool {
	s, ok := m.sessions[h]
	now := m.now().Unix()
	return ok && s.ExpiresAt > now && now-max(s.LastUsedAt, s.CreatedAt) < int64(m.idleTTL/time.Second)
}

// ValidSession checks whether token is a valid, unexpired, non-idle session.
func (m *Manager) ValidSession(token string) bool {
	if token == "" {
		return false
	}
	return m.ValidSessionHash(hashToken(token))
}

// ValidSessionHash checks whether a hashed session token is still valid and
// not past either absolute expiry or idle timeout.
func (m *Manager) ValidSessionHash(h string) bool { return m.valid(h, nil) }

// valid also notes where the session is used from, unless from is nil.
func (m *Manager) valid(h string, from *origin) bool {
	if h == "" {
		return false
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.sessions[h]
	if !ok {
		return false
	}
	now := m.now().Unix()
	if rec.LastUsedAt == 0 {
		rec.LastUsedAt = rec.CreatedAt
	}
	idleSec := int64(m.idleTTL / time.Second)
	if rec.ExpiresAt <= now || (now-rec.LastUsedAt) >= idleSec {
		delete(m.sessions, h)
		_ = m.endedLocked()
		return false
	}
	// Refresh idle timestamp, persisting to disk at most once per 5 minutes.
	moved := from != nil && (rec.Address != from.address || rec.Agent != from.agent)
	if now-rec.LastUsedAt >= 300 || moved && (rec.Address == "" || now-rec.movedAt >= 300) {
		rec.LastUsedAt = now
		if moved {
			rec.Agent, rec.Address, rec.movedAt = from.agent, from.address, now
		}
		m.sessions[h] = rec
		_ = m.saveSessionsLocked()
	}
	return true
}

// Session is a signed-in browser as its user sees it: neither the token nor
// its hash is part of it.
type Session struct {
	ID         string `json:"id"`
	CreatedAt  int64  `json:"createdAt"`
	LastUsedAt int64  `json:"lastUsedAt"`
	ExpiresAt  int64  `json:"expiresAt"`
	Agent      string `json:"agent"`
	Address    string `json:"address"`
	Current    bool   `json:"current"`
	// Online is whether it has a page open.
	Online bool `json:"online"`
}

// Sessions lists the sessions that are valid, that of r first, then by their
// last use. online has the hashes of those with a page open.
func (m *Manager) Sessions(r *http.Request, online map[string]bool) []Session {
	current := m.SessionHashFromRequest(r)
	m.mu.Lock()
	defer m.mu.Unlock()
	now, idleSec := m.now().Unix(), int64(m.idleTTL/time.Second)
	out := make([]Session, 0, len(m.sessions))
	for h, s := range m.sessions {
		used := max(s.LastUsedAt, s.CreatedAt)
		if s.ExpiresAt <= now || now-used >= idleSec {
			continue
		}
		out = append(out, Session{
			ID: s.ID, CreatedAt: s.CreatedAt, LastUsedAt: used, ExpiresAt: min(s.ExpiresAt, used+idleSec),
			Agent: s.Agent, Address: s.Address, Current: h == current, Online: online[h],
		})
	}
	slices.SortFunc(out, func(a, b Session) int {
		if a.Current != b.Current {
			return cmp.Compare(b2i(b.Current), b2i(a.Current))
		}
		return cmp.Or(cmp.Compare(b.LastUsedAt, a.LastUsedAt), cmp.Compare(b.CreatedAt, a.CreatedAt), cmp.Compare(a.ID, b.ID))
	})
	return out
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

// SessionID is the id of the session of r, "" when it has none.
func (m *Manager) SessionID(r *http.Request) string {
	h := m.SessionHashFromRequest(r)
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sessions[h].ID
}

// TokenSessionID is the id of the session with this token, "" for none.
func (m *Manager) TokenSessionID(token string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sessions[hashToken(token)].ID
}

// SessionEnds is when the session with this id ends if it is not used again,
// false when it has ended.
func (m *Manager) SessionEnds(id string) (time.Time, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.sessions {
		if id == "" || s.ID != id {
			continue
		}
		ends := min(s.ExpiresAt, max(s.LastUsedAt, s.CreatedAt)+int64(m.idleTTL/time.Second))
		return time.Unix(ends, 0), ends > m.now().Unix()
	}
	return time.Time{}, false
}

// EndSession ends the session with this id and returns its hash, or "" when
// there is none.
func (m *Manager) EndSession(id string) (hash string, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for h, s := range m.sessions {
		if id != "" && s.ID == id {
			delete(m.sessions, h)
			if err := m.saveSessionsLocked(); err != nil {
				m.sessions[h] = s
				return "", err
			}
			return h, nil
		}
	}
	return "", nil
}

// EndOtherSessions ends every session but the one with this id, and returns
// the ids of those that did, by their hashes. Without that one nothing ends, as then nobody
// would be left to have asked for it.
func (m *Manager) EndOtherSessions(id string) (ended map[string]string, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	kept := false
	others := map[string]sessionRecord{}
	for h, s := range m.sessions {
		if id != "" && s.ID == id {
			kept = true
		} else {
			others[h] = s
		}
	}
	if !kept {
		return nil, ErrNoSession
	}
	ended = map[string]string{}
	for h, s := range others {
		delete(m.sessions, h)
		ended[h] = s.ID
	}
	if len(ended) == 0 {
		return ended, nil
	}
	if err := m.saveSessionsLocked(); err != nil {
		maps.Copy(m.sessions, others)
		return nil, err
	}
	return ended, nil
}

func newSessionID() string {
	var b [8]byte
	_, _ = rand.Read(b[:]) // never fails
	return hex.EncodeToString(b[:])
}

// Logout invalidates the session for the given token and returns its hash.
func (m *Manager) Logout(token string) (string, error) {
	if token == "" {
		return "", nil
	}
	h := hashToken(token)
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.sessions[h]; ok {
		delete(m.sessions, h)
		return h, m.endedLocked()
	}
	return h, nil
}

// LogoutAll invalidates every active session across all browsers/devices, and
// none of them is a known device any more: at once, whatever the disk says.
func (m *Manager) LogoutAll() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	clear(m.sessions)
	sec, err := newSecret()
	if err == nil {
		m.deviceSecret, m.secretWaits = sec, true
	}
	return errors.Join(err, m.endedLocked())
}

func (m *Manager) createSessionLocked() (string, error) {
	buf := make([]byte, 32) // 256-bit random token
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate session token: %w", err)
	}
	token := base64.RawURLEncoding.EncodeToString(buf)
	now := m.now()
	rec := sessionRecord{
		TokenHash:  hashToken(token),
		CreatedAt:  now.Unix(),
		ExpiresAt:  now.Add(SessionTTL).Unix(),
		LastUsedAt: now.Unix(),
		ID:         newSessionID(),
	}
	m.sessions[rec.TokenHash] = rec
	if err := m.saveSessionsLocked(); err != nil {
		delete(m.sessions, rec.TokenHash)
		return "", err
	}
	return token, nil
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}
