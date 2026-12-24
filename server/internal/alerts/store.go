package alerts

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"

	"chartwick/internal/fsutil"
)

const (
	alertsName = "alerts.json"
	logName    = "alerts_log.json"
	stateName  = "alerts_state.json"
	// The files as they were before version 2, written once.
	AlertsBackup = "alerts.v1.bak.json"
	LogBackup    = "alerts_log.v1.bak.json"

	fileVersion = 2
)

type alertsFile struct {
	Version int     `json:"version"`
	Alerts  []Alert `json:"alerts"`
}

type logFile struct {
	Version int        `json:"version"`
	Entries []LogEntry `json:"entries"`
}

type stateFile struct {
	Version int                  `json:"version"`
	States  map[string]*runState `json:"states"`
	// Waiting are prices that no alert has been judged on yet, by key of quotes.
	Waiting map[string][]heldPrice `json:"waiting,omitempty"`
}

// alertV1 is an alert as version 1 had it.
type alertV1 struct {
	ID              string `json:"id"`
	Symbol          string `json:"symbol"`
	TF              string `json:"tf"`
	CooldownSec     int    `json:"cooldownSec"`
	ExpiresAt       int64  `json:"expiresAt"`
	Enabled         bool   `json:"enabled"`
	CreatedAt       int64  `json:"createdAt"`
	UpdatedAt       int64  `json:"updatedAt"`
	LastTriggeredAt int64  `json:"lastTriggeredAt"`
	TriggerCount    int    `json:"triggerCount"`
	Legacy
}

func (old alertV1) convert() (Alert, error) {
	cond, ok := old.condition()
	trigger, ok2 := legacyTrigger(old.Frequency)
	if !ok || !ok2 || old.ID == "" || old.Symbol == "" {
		return Alert{}, fmt.Errorf("alert %q cannot be read", old.ID)
	}
	a := Alert{
		ID: old.ID, Symbol: old.Symbol, TF: old.TF, Conditions: []Condition{cond},
		Trigger: trigger, CooldownSec: old.CooldownSec, ExpiresAt: old.ExpiresAt, Message: old.Note, Notify: Notify{Popup: true},
		Enabled: old.Enabled, CreatedAt: old.CreatedAt, UpdatedAt: old.UpdatedAt, ArmedAt: old.CreatedAt,
		LastTriggeredAt: old.LastTriggeredAt, TriggerCount: old.TriggerCount,
	}
	switch {
	case a.Enabled:
	case trigger == TriggerOnce && old.TriggerCount > 0:
		a.Stopped = StatusTriggered
	case old.ExpiresAt > 0 && old.UpdatedAt >= old.ExpiresAt:
		a.Stopped = StatusExpired
	}
	a.setLegacy()
	return a, nil
}

func fileVersionOf(raw []byte) (int, error) {
	v := struct {
		Version int `json:"version"`
	}{1}
	err := json.Unmarshal(raw, &v)
	return v.Version, err
}

// load reads the files, bringing those of version 1 to version 2 after
// one copy of each. Nothing is written over before its copy is on disk.
func (m *Manager) load(seedDir string, seedFS fs.FS) error {
	raw, err := os.ReadFile(m.path(alertsName))
	if errors.Is(err, fs.ErrNotExist) {
		m.seed(seedDir, seedFS)
		if err := m.writeAlerts(); err != nil {
			return err
		}
	} else if err != nil {
		return fmt.Errorf("read %s: %w", alertsName, err)
	} else if err := m.loadAlerts(raw); err != nil {
		return err
	}
	if err := m.loadLog(); err != nil {
		return err
	}
	m.loadStates()
	m.loadQuiet()
	if err := m.loadEvents(); err != nil {
		return err
	}
	return m.loadFigures()
}

func (m *Manager) loadAlerts(raw []byte) error {
	version, err := fileVersionOf(raw)
	switch {
	case err != nil:
		return fmt.Errorf("parse %s: %w", alertsName, err)
	case version > fileVersion:
		return fmt.Errorf("%s is of version %d, newer than this server", alertsName, version)
	case version == fileVersion:
		var f alertsFile
		if err := json.Unmarshal(raw, &f); err != nil {
			return fmt.Errorf("parse %s: %w", alertsName, err)
		}
		for i := range f.Alerts {
			f.Alerts[i].fromFile()
			f.Alerts[i].setLegacy()
			m.alerts = append(m.alerts, &f.Alerts[i])
		}
		m.alertsKept, m.alertsSaved = true, clones(m.alerts)
		return nil
	}
	var f struct {
		Alerts []alertV1 `json:"alerts"`
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		return fmt.Errorf("parse %s: %w", alertsName, err)
	}
	for _, old := range f.Alerts {
		a, err := old.convert()
		if err != nil {
			return fmt.Errorf("migrate %s: %w", alertsName, err)
		}
		m.alerts = append(m.alerts, &a)
	}
	if err := backup(m.path(AlertsBackup), raw); err != nil {
		return err
	}
	log.Printf("alerts: migrated %d alerts to version %d", len(m.alerts), fileVersion)
	return m.writeAlerts()
}

func (m *Manager) loadLog() error {
	raw, err := os.ReadFile(m.path(logName))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read %s: %w", logName, err)
	}
	var f logFile
	if err := json.Unmarshal(raw, &f); err != nil {
		return fmt.Errorf("parse %s: %w", logName, err)
	}
	m.log = f.Entries
	version, _ := fileVersionOf(raw)
	for i := range m.log {
		e := &m.log[i]
		if version < fileVersion {
			e.fromV1()
		}
		if e.Webhook != nil && e.Webhook.Status == webhookPending {
			e.Webhook = &WebhookResult{Status: webhookFailed, Error: "interrupted"}
		}
		if e.Email != nil && e.Email.Status == webhookPending {
			e.Email = &WebhookResult{Status: webhookFailed, Error: "interrupted"}
		}
	}
	m.log = m.log[:min(len(m.log), m.maxLog)]
	if version >= fileVersion {
		return nil
	}
	if err := backup(m.path(LogBackup), raw); err != nil {
		return err
	}
	return m.writeLog()
}

// loadStates reads where each alert had got to. Without it alerts begin anew,
// as if just made.
func (m *Manager) loadStates() {
	raw, err := os.ReadFile(m.path(stateName))
	if err != nil {
		return
	}
	var f stateFile
	if err := json.Unmarshal(raw, &f); err != nil {
		log.Printf("alerts: %s cannot be read, alerts begin anew: %v", stateName, err)
		return
	}
	for k, st := range f.States {
		if st != nil {
			m.states[k] = st
		}
	}
	m.restored = f.Waiting
}

// backup writes raw to path unless there is a copy already.
func backup(path string, raw []byte) error {
	if _, err := os.Stat(path); err == nil {
		return nil
	}
	if err := fsutil.WriteFileAtomic(path, raw); err != nil {
		return fmt.Errorf("back up alerts: %w", err)
	}
	return nil
}

func (m *Manager) path(name string) string { return filepath.Join(m.dir, name) }

func encode(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", " ")
	err := enc.Encode(v)
	return buf.Bytes(), err
}

func (m *Manager) writeLog() error {
	b, err := encode(logFile{Version: fileVersion, Entries: m.log})
	if err != nil {
		return err
	}
	return m.writeFile(m.path(logName), b)
}

// seed makes the alerts of a first start from the seed's.
func (m *Manager) seed(dir string, embedded fs.FS) {
	var raw []byte
	if dir != "" {
		raw, _ = os.ReadFile(filepath.Join(dir, alertsName))
	}
	if len(raw) == 0 && embedded != nil {
		raw, _ = fs.ReadFile(embedded, alertsName)
	}
	var list []struct {
		Symbol    string  `json:"symbol"`
		Condition string  `json:"condition"`
		Level     float64 `json:"level"`
		Note      string  `json:"note"`
	}
	if len(raw) == 0 || json.Unmarshal(raw, &list) != nil {
		return
	}
	for i, item := range list {
		a, err := m.build(UpsertInput{Symbol: item.Symbol, Legacy: Legacy{
			Condition: item.Condition, Level: item.Level, Note: cut(item.Note, MaxNoteLen),
		}}, nil)
		if err != nil {
			log.Printf("alerts: seed alert %d left out: %v", i+1, err)
			continue
		}
		a.ID = fmt.Sprintf("seed-%d", i+1)
		a.setLegacy()
		m.alerts = append(m.alerts, &a)
	}
}
