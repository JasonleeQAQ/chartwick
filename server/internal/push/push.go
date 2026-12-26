// Package push sends alerts to browsers that have no page open (Web Push):
// encrypted for the one device (RFC 8291), with a key of this server (RFC
// 8292), through the push service of the browser's maker. A device gets them
// only while the session it was turned on in lasts.
package push

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"chartwick/internal/fsutil"
	"chartwick/internal/outgoing"
	"chartwick/internal/safehttp"
)

const (
	fileName    = "push.json"
	fileVersion = 1
	maxDevices  = 50
	// overFor is how long a device whose session ended by itself can go on
	// after signing in again.
	overFor  = 30 * 24 * time.Hour
	warnFrom = 24 * time.Hour // before the session ends
	checkAll = time.Minute
)

var (
	ErrInvalid  = errors.New("invalid push subscription")
	ErrNotFound = errors.New("no such device")
)

// Subscription is what a browser gives when push is turned on.
type Subscription struct {
	Endpoint string `json:"endpoint"`
	Key      string `json:"p256dh"`
	Secret   string `json:"auth"`
	Lang     string `json:"lang"`
}

// device is a browser with push turned on.
type device struct {
	// Session is the id of the session it was turned on in, and its own.
	Session string `json:"session"`
	Subscription
	CreatedAt int64 `json:"createdAt"`
	// Ends is when the session is over if it is not used again.
	Ends   int64 `json:"ends"`
	Warned bool  `json:"warned,omitempty"`
	// Over is when the session ended by itself: it gets nothing any more, but
	// can go on after signing in again.
	Over int64 `json:"over,omitempty"`

	SentAt   int64  `json:"sentAt,omitempty"`
	FailedAt int64  `json:"failedAt,omitempty"`
	Error    string `json:"error,omitempty"`
	Code     int    `json:"code,omitempty"`

	waiting []Alert
	busy    bool
	lost    []string // the alerts whose message did not arrive, by id
}

// Device is a device as its user sees it: the address is left out, whoever has
// it could guess which browser it is.
type Device struct {
	ID        string `json:"id"` // of its session
	Service   string `json:"service"`
	CreatedAt int64  `json:"createdAt"`
	SentAt    int64  `json:"sentAt,omitempty"`   // the last message the push service took
	FailedAt  int64  `json:"failedAt,omitempty"` // the last one it did not, if that was later
	Error     string `json:"error,omitempty"`    // a class of safehttp
	Code      int    `json:"code,omitempty"`     // the status, for "http_status"
}

// Config configures a Manager.
type Config struct {
	DataDir string
	// SessionEnds is when a session is over if it is not used again, false if
	// it is.
	SessionEnds func(id string) (time.Time, bool)
	Client      *safehttp.Client // see NewClient; nil sends nothing
	Silent      bool             // the client sends nothing, and the devices are left as they are
	Now         func() time.Time
	Pauses      []time.Duration // between tries, for tests
}

// Manager keeps the devices and sends to them.
type Manager struct {
	path   string
	ends   func(string) (time.Time, bool)
	client *safehttp.Client
	silent bool
	now    func() time.Time
	pauses []time.Duration
	signer *signer

	ctx     context.Context
	cancel  context.CancelFunc
	closing chan struct{} // closed when the program is about to end
	close   sync.Once
	wg      sync.WaitGroup

	mu      sync.Mutex
	devices []*device
}

// NewClient is a client for push services that sends through door; cfg is for tests.
func NewClient(door *outgoing.Door, cfg safehttp.Config) *safehttp.Client {
	if cfg.Timeout <= 0 {
		cfg.Timeout = 10 * time.Second
	}
	if cfg.PerHost == (safehttp.Rate{}) {
		cfg.PerHost = safehttp.Rate{Burst: 60, PerMinute: 60}
	}
	if cfg.Total == (safehttp.Rate{}) {
		cfg.Total = safehttp.Rate{Burst: 100, PerMinute: 120}
	}
	return safehttp.New(door, cfg)
}

// Open reads the key and the devices, or makes a key at the first start.
func Open(cfg Config) (*Manager, error) {
	m := &Manager{path: filepath.Join(cfg.DataDir, fileName), ends: cfg.SessionEnds, client: cfg.Client, silent: cfg.Silent, now: cfg.Now, pauses: cfg.Pauses, closing: make(chan struct{})}
	if m.now == nil {
		m.now = time.Now
	}
	if m.pauses == nil {
		m.pauses = pauses
	}
	if m.client == nil {
		m.client = NewClient(nil, safehttp.Config{})
	}
	var err error
	if m.signer, err = openKey(filepath.Join(cfg.DataDir, keyName), m.now); err != nil {
		return nil, err
	}
	if err := m.load(); err != nil {
		return nil, err
	}
	m.ctx, m.cancel = context.WithCancel(context.Background())
	m.wg.Add(1)
	go m.watch()
	return m, nil
}

// lastWords is how long what waits may still go out when the program ends.
const lastWords = 3 * time.Second

// Close has what waits go out, each tried once more at most and none after
// lastWords, and stops sending. What did not go out is in the log of the alerts.
func (m *Manager) Close() {
	m.mu.Lock() // no Tell in between
	m.close.Do(func() { close(m.closing) })
	m.mu.Unlock()
	late := time.AfterFunc(lastWords, m.cancel)
	m.wg.Wait()
	late.Stop()
	m.cancel()
}

func (m *Manager) ending() bool {
	select {
	case <-m.closing:
		return true
	default:
		return false
	}
}

type file struct {
	Version int       `json:"version"`
	Devices []*device `json:"devices"`
}

func (m *Manager) load() error {
	data, err := os.ReadFile(m.path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("push devices: %w", err)
	}
	var f file
	if json.Unmarshal(data, &f) != nil {
		return errors.New("push devices: the file is damaged")
	}
	for _, d := range f.Devices {
		if d != nil && d.Session != "" && check(d.Subscription) == nil && len(m.devices) < maxDevices {
			m.devices = append(m.devices, d)
		}
	}
	return nil
}

// save writes the devices down. The caller holds m.mu.
func (m *Manager) save() error {
	data, err := json.MarshalIndent(file{fileVersion, m.devices}, "", "  ")
	if err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(m.path, data)
}

// saveOrLog is for what is no request of a user.
func (m *Manager) saveOrLog() {
	if err := m.save(); err != nil {
		log.Printf("push: save: %v", err)
	}
}

func check(s Subscription) error {
	if _, _, err := serviceOf(s.Endpoint); err != nil {
		return fmt.Errorf("%w: %w", ErrInvalid, err)
	}
	if _, err := parseReceiver(s.Key, s.Secret); err != nil {
		return fmt.Errorf("%w: %w", ErrInvalid, err)
	}
	return nil
}

// PublicKey is what a browser needs to subscribe to this server.
func (m *Manager) PublicKey() string { return m.signer.public }

// Set turns push on for the browser of session. With resume it only renews
// what was on: of this session, or of one of the same browser that ended by
// itself; ErrNotFound when there is no such.
func (m *Manager) Set(session string, s Subscription, resume bool) error {
	if err := check(s); err != nil {
		return err
	}
	ends, ok := m.ends(session)
	if !ok {
		return ErrNotFound
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	// That of this session, or else that of an ended one of this browser. One
	// that was removed is not here.
	d := m.find(func(d *device) bool { return d.Session == session })
	if d == nil {
		d = m.find(func(d *device) bool { return d.Over > 0 && d.Endpoint == s.Endpoint })
	}
	if resume && d == nil {
		return ErrNotFound
	}
	switch {
	case s.Lang != "" || d == nil:
		s.Lang = langOf(s.Lang)
	default:
		s.Lang = d.Lang
	}
	if d != nil && d.Session == session && d.Subscription == s && d.Over == 0 {
		return nil // as every page says when it opens
	}
	// The same browser may have signed in anew while the old session lasts.
	rest := slices.DeleteFunc(slices.Clone(m.devices), func(o *device) bool { return o == d || o.Endpoint == s.Endpoint })
	if len(rest) >= maxDevices {
		return fmt.Errorf("%w: too many devices", ErrInvalid)
	}
	if d == nil {
		d = &device{CreatedAt: m.now().Unix()}
	}
	before, was := m.devices, *d
	if d.Endpoint != s.Endpoint {
		d.FailedAt, d.Error, d.Code = 0, "", 0
	}
	d.Session, d.Subscription, d.Ends, d.Over, d.Warned = session, s, ends.Unix(), 0, false
	m.devices = append(rest, d)
	if err := m.save(); err != nil {
		*d, m.devices = was, before
		return err
	}
	return nil
}

// find is the first device that is, or nil. The caller holds m.mu.
func (m *Manager) find(is func(*device) bool) *device {
	if i := slices.IndexFunc(m.devices, is); i >= 0 {
		return m.devices[i]
	}
	return nil
}

// Devices lists those that get messages, the newest first.
func (m *Manager) Devices() []Device {
	m.Check()
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []Device{}
	for _, d := range m.devices {
		if d.Over > 0 {
			continue
		}
		v := Device{ID: d.Session, CreatedAt: d.CreatedAt, SentAt: d.SentAt}
		v.Service, _, _ = serviceOf(d.Endpoint)
		if d.Error != "" {
			v.FailedAt, v.Error, v.Code = d.FailedAt, d.Error, d.Code
		}
		out = append(out, v)
	}
	slices.SortStableFunc(out, func(a, b Device) int { return cmp.Compare(b.CreatedAt, a.CreatedAt) })
	return out
}

// Remove turns push off for the device of session.
func (m *Manager) Remove(session string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	before := m.devices
	m.devices = slices.DeleteFunc(slices.Clone(before), func(d *device) bool { return d.Session == session })
	if len(m.devices) == len(before) {
		return ErrNotFound
	}
	if err := m.save(); err != nil {
		m.devices = before
		return err
	}
	return nil
}

// Keep is for when all sessions have ended: only the device of session from
// goes on, in session to. A browser whose user changed the password has another
// session and is the same browser. Without to none goes on.
func (m *Manager) Keep(from, to string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d := m.find(func(d *device) bool { return d.Session == from })
	m.devices = nil
	if d != nil && to != "" {
		d.Session = to
		m.devices = []*device{d}
	}
	m.saveOrLog()
}

// Check forgets the devices whose sessions have been ended, warns those whose
// session is about to end by itself, and tells them when it has. Where nothing
// is sent it does nothing: the devices came with a copy of the data, and their
// sessions did not.
func (m *Manager) Check() {
	if m.silent {
		return
	}
	type farewell struct {
		d *device
		n note
	}
	var tell []farewell
	now := m.now().Unix()
	m.mu.Lock()
	changed := false
	m.devices = slices.DeleteFunc(m.devices, func(d *device) bool {
		if d.Over > 0 {
			old := now-d.Over > int64(overFor/time.Second)
			changed = changed || old
			return old
		}
		at, ok := m.ends(d.Session)
		if !ok {
			changed = true
			// Ended by itself, or by somebody who wanted that?
			if d.Ends == 0 || now < d.Ends {
				return true
			}
			d.Over, d.waiting = now, nil
			tell = append(tell, farewell{d, plainNote("ended", d.Lang, true)})
			return false
		}
		// A page that is used moves it all the time: not a write for each.
		if ends := at.Unix(); ends-d.Ends >= 3600 || ends < d.Ends {
			d.Ends, changed = ends, true
		}
		soon := d.Ends-now < int64(warnFrom/time.Second)
		if soon != d.Warned {
			d.Warned, changed = soon, true
			if soon {
				tell = append(tell, farewell{d, plainNote("ending", d.Lang, true)})
			}
		}
		return false
	})
	if changed {
		m.saveOrLog()
	}
	m.mu.Unlock()
	for _, f := range tell {
		m.wg.Go(func() { m.deliver(f.d, f.n) })
	}
}

func (m *Manager) watch() {
	defer m.wg.Done()
	t := time.NewTicker(checkAll)
	defer t.Stop()
	for {
		m.Check()
		select {
		case <-m.closing:
			return
		case <-t.C:
		}
	}
}
