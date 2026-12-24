package paper

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"chartwick/internal/fsutil"
)

const (
	fileName    = "paper.json"
	backupDir   = "paper-backups"
	maxBackups  = 30
	fileVersion = 1
)

type file struct {
	Version  int               `json:"version"`
	Accounts []json.RawMessage `json:"accounts"`
}

func (m *Manager) load() error {
	path := filepath.Join(m.cfg.DataDir, fileName)
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var f file
	if err := json.Unmarshal(data, &f); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	if f.Version > fileVersion {
		return fmt.Errorf("%s is from a newer version", path)
	}
	for _, raw := range f.Accounts {
		var a Account
		if err := json.Unmarshal(raw, &a); err != nil {
			return fmt.Errorf("%s: %w", path, err)
		}
		a.fix()
		if a.PaysFrom == 0 { // from before there were dividends: those of the past stay unpaid
			a.PaysFrom, m.marksMoved = m.now(), true
		}
		m.accounts = append(m.accounts, &a)
	}
	return nil
}

// A saved account's JSON is kept: with many accounts only one changes.
type encoded struct {
	rev int64
	raw json.RawMessage
}

// snapshot is the file as things are. The caller holds mu.
func (m *Manager) snapshot() ([]byte, error) {
	f := file{Version: fileVersion, Accounts: []json.RawMessage{}}
	keep := map[string]encoded{}
	for _, a := range m.accounts {
		e, ok := m.encoded[a.ID]
		if !ok || e.rev != a.Rev || m.marksMoved {
			raw, err := json.Marshal(a)
			if err != nil {
				return nil, err
			}
			e = encoded{a.Rev, raw}
		}
		keep[a.ID] = e
		f.Accounts = append(f.Accounts, e.raw)
	}
	m.encoded, m.marksMoved = keep, false
	return json.Marshal(f)
}

// saver writes the file whenever something changed; what changes during a
// write goes into the next one. Messages go out only once what they tell of
// is on disk.
func (m *Manager) saver() {
	defer close(m.saverDone)
	for {
		select {
		case <-m.wake:
			m.save()
		case <-m.ctx.Done():
			m.save()
			return
		}
	}
}

func (m *Manager) save() {
	m.mu.Lock()
	gen, out := m.gen, m.outbox
	m.outbox = nil
	if gen == m.saved && !m.marksMoved && m.saveErr == nil {
		m.mu.Unlock()
		return
	}
	data, err := m.snapshot()
	m.mu.Unlock()
	if err == nil {
		err = fsutil.WriteFileAtomic(filepath.Join(m.cfg.DataDir, fileName), data)
	}
	m.mu.Lock()
	if err != nil {
		log.Printf("warn save paper trading err=%v", err)
		m.encoded = map[string]encoded{}
		m.soonLocked(5 * time.Second)
	}
	m.saved, m.saveErr = gen, err
	m.cond.Broadcast()
	notify := m.notify
	var msgs []Message
	for _, x := range out {
		if raw, ok := m.viewLocked(x.id); ok {
			msgs = append(msgs, Message{Type: "paper", Account: raw, ID: x.id, Events: x.events})
		} else {
			msgs = append(msgs, Message{Type: "paper", ID: x.id})
		}
	}
	m.mu.Unlock()
	if notify != nil {
		for _, x := range msgs {
			notify(x)
		}
	}
}

func (m *Manager) poke() {
	select {
	case m.wake <- struct{}{}:
	default:
	}
}

const lazily = time.Second

// soonLocked has the file written within d, once however often it is called:
// for what nobody waits for, such as a stop that trails with every price.
func (m *Manager) soonLocked(d time.Duration) {
	if m.later || m.ctx.Err() != nil {
		return
	}
	m.later = true
	time.AfterFunc(d, func() {
		m.mu.Lock()
		m.later = false
		m.mu.Unlock()
		m.poke()
	})
}

// Backup is a copy of an account from before a reset or a deletion.
type Backup struct {
	File     string  `json:"file"`
	Time     int64   `json:"time"`
	Name     string  `json:"name"`
	Currency string  `json:"currency"`
	Balance  float64 `json:"balance"`
	Trades   int     `json:"trades"`
}

func (m *Manager) backup(a *Account) error {
	dir := filepath.Join(m.cfg.DataDir, backupDir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	data, err := json.Marshal(a)
	if err != nil {
		return err
	}
	name := fmt.Sprintf("%012d-%s-%d.json", m.now(), a.ID, a.Rev)
	if err := fsutil.WriteFileAtomic(filepath.Join(dir, name), data); err != nil {
		return err
	}
	files := m.backupFiles()
	for len(files) > maxBackups {
		_ = os.Remove(filepath.Join(dir, files[0]))
		files = files[1:]
	}
	return nil
}

func (m *Manager) backupFiles() []string {
	list, _ := os.ReadDir(filepath.Join(m.cfg.DataDir, backupDir))
	var out []string
	for _, e := range list {
		if n := e.Name(); strings.HasSuffix(n, ".json") && !strings.HasPrefix(n, ".") {
			out = append(out, n)
		}
	}
	slices.Sort(out)
	return out
}

func (m *Manager) readBackup(name string) (*Account, error) {
	if !slices.Contains(m.backupFiles(), name) {
		return nil, ErrNotFound
	}
	data, err := os.ReadFile(filepath.Join(m.cfg.DataDir, backupDir, name))
	if err != nil {
		return nil, err
	}
	var a Account
	if err := json.Unmarshal(data, &a); err != nil {
		return nil, err
	}
	a.fix()
	return &a, nil
}

// Backups lists the copies, newest first.
func (m *Manager) Backups() []Backup {
	m.files.Lock()
	defer m.files.Unlock()
	out := []Backup{}
	for _, name := range m.backupFiles() {
		a, err := m.readBackup(name)
		if err != nil {
			continue
		}
		var t int64
		_, _ = fmt.Sscanf(name, "%d-", &t)
		out = append(out, Backup{File: name, Time: t, Name: a.Name, Currency: a.Currency, Balance: a.Balance, Trades: len(a.Trades)})
	}
	slices.Reverse(out)
	return out
}

// Restore brings a copy back as an account of its own. Its orders are not
// taken along: they are from another time.
func (m *Manager) Restore(name string) (json.RawMessage, error) {
	m.files.Lock()
	a, err := m.readBackup(name)
	m.files.Unlock()
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	if len(m.accounts) >= MaxAccounts {
		m.mu.Unlock()
		return nil, ErrLimit
	}
	a.ID, a.Orders, a.Kind = newAccountID(), nil, KindPaper
	a.PaysFrom, a.Due = m.now(), nil
	for sym := range a.Positions {
		a.Checked[sym] = m.now()
	}
	m.accounts = append(m.accounts, a)
	if len(m.symbolsLocked()) > MaxSymbols {
		m.accounts = m.accounts[:len(m.accounts)-1]
		m.mu.Unlock()
		return nil, ErrLimit
	}
	return m.commitLocked(a, nil)
}
