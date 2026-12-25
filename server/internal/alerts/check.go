package alerts

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"

	"chartwick/internal/provider"
)

// tally is how much of everything the files hold; it says nothing of what.
type tally struct {
	alerts, on, price, indicator, messages, expiring, fired int
	entries                                                 int
}

func (t *tally) row(on bool, kind, message string, expires, triggered int64) {
	t.alerts++
	add := func(n *int, yes bool) {
		if yes {
			*n++
		}
	}
	add(&t.on, on)
	add(&t.price, kind != "indicator")
	add(&t.indicator, kind == "indicator")
	add(&t.messages, message != "")
	add(&t.expiring, expires > 0)
	add(&t.fired, triggered > 0)
}

// CheckMigration brings copies of dataDir's alert files to version 2 in a
// temporary directory, twice, and prints counts before and after to w. It
// changes nothing in dataDir and prints no content. ok is whether everything
// arrived.
func CheckMigration(w io.Writer, dataDir string, mapper *provider.Mapper) (ok bool, err error) {
	raw, err := os.ReadFile(filepath.Join(dataDir, alertsName))
	if errors.Is(err, fs.ErrNotExist) {
		fmt.Fprintf(w, "no %s: nothing to migrate\n", alertsName)
		return true, nil
	}
	if err != nil {
		return false, err
	}
	version, err := fileVersionOf(raw)
	if err != nil {
		return false, fmt.Errorf("parse %s: %w", alertsName, err)
	}
	if version != 1 {
		fmt.Fprintf(w, "%s is version %d: nothing to migrate\n", alertsName, version)
		return version == fileVersion, nil
	}
	var old struct {
		Alerts []alertV1 `json:"alerts"`
	}
	if err := json.Unmarshal(raw, &old); err != nil {
		return false, err
	}
	var before tally
	for _, a := range old.Alerts {
		before.row(a.Enabled, a.Kind, a.Note, a.ExpiresAt, a.LastTriggeredAt)
	}

	tmp, err := os.MkdirTemp("", "chartwick-alerts-")
	if err != nil { // a container without /tmp
		if tmp, err = os.MkdirTemp(dataDir, ".migration-check-"); err != nil {
			return false, err
		}
	}
	defer os.RemoveAll(tmp)
	if err := os.WriteFile(filepath.Join(tmp, alertsName), raw, 0o600); err != nil {
		return false, err
	}
	rawLog, err := os.ReadFile(filepath.Join(dataDir, logName))
	hasLog := err == nil
	if hasLog {
		var oldLog logFile
		if err := json.Unmarshal(rawLog, &oldLog); err != nil {
			return false, fmt.Errorf("parse %s: %w", logName, err)
		}
		before.entries = min(len(oldLog.Entries), MaxLogEntries)
		if err := os.WriteFile(filepath.Join(tmp, logName), rawLog, 0o600); err != nil {
			return false, err
		}
	}

	var after [2]tally
	var files [2][]byte
	ok = true
	for run := range after {
		m := newManager(Config{DataDir: tmp, Mapper: mapper})
		m.cancel() // nothing is to be judged
		if err := m.load(Config{}); err != nil {
			return false, err
		}
		for i, a := range m.alerts {
			after[run].row(a.Enabled, a.Kind, a.Message, a.ExpiresAt, a.LastTriggeredAt)
			ok = ok && i < len(old.Alerts) && carried(old.Alerts[i], a)
		}
		after[run].entries = len(m.log)
		if files[run], err = os.ReadFile(filepath.Join(tmp, alertsName)); err != nil {
			return false, err
		}
	}
	for _, r := range []struct {
		name string
		n, m int
	}{
		{"alerts", before.alerts, after[0].alerts}, {"  switched on", before.on, after[0].on},
		{"  on prices", before.price, after[0].price}, {"  on indicators", before.indicator, after[0].indicator},
		{"  with a message", before.messages, after[0].messages}, {"  that expire", before.expiring, after[0].expiring},
		{"  that fired", before.fired, after[0].fired}, {"log entries", before.entries, after[0].entries},
	} {
		mark := "ok"
		if r.n != r.m {
			mark = "DIFFERS"
		}
		fmt.Fprintf(w, "%-18s %6d -> %6d  %s\n", r.name, r.n, r.m, mark)
	}
	same := func(name string, want []byte) bool {
		got, err := os.ReadFile(filepath.Join(tmp, name))
		return err == nil && bytes.Equal(got, want)
	}
	copied := same(AlertsBackup, raw) && (!hasLog || same(LogBackup, rawLog))
	again := after[0] == after[1] && bytes.Equal(files[0], files[1])
	fmt.Fprintf(w, "backups identical: %v, second run changes nothing: %v\n", copied, again)
	return ok && before == after[0] && copied && again, nil
}

// carried is whether a still says all that old did.
func carried(old alertV1, a *Alert) bool {
	cond, _ := old.condition()
	trigger, _ := legacyTrigger(old.Frequency)
	return a.ID == old.ID && a.Symbol == old.Symbol && a.TF == old.TF && a.Enabled == old.Enabled && a.ExpiresAt == old.ExpiresAt &&
		a.CooldownSec == old.CooldownSec && a.Message == old.Note && a.CreatedAt == old.CreatedAt && a.TriggerCount == old.TriggerCount &&
		a.LastTriggeredAt == old.LastTriggeredAt && a.Trigger == trigger && reflect.DeepEqual(a.Conditions, []Condition{cond})
}
