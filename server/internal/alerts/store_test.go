package alerts

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chartwick/internal/provider"
)

func v1Dir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for from, to := range map[string]string{"alerts_v1.json": alertsName, "alerts_log_v1.json": logName} {
		raw, err := os.ReadFile(filepath.Join("testdata", from))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, to), raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func read(t *testing.T, dir, name string) []byte {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestMigration(t *testing.T) {
	dir := v1Dir(t)
	before, beforeLog := read(t, dir, alertsName), read(t, dir, logName)
	b := &bench{t: t, dir: dir, at: testStart, lists: map[string][]string{}}
	b.open()
	defer func() { b.Close() }()

	list := b.List()
	if len(list) != 7 {
		t.Fatalf("%d alerts", len(list))
	}
	for i, want := range []string{StatusActive, StatusActive, StatusActive, StatusTriggered, StatusActive, StatusExpired, StatusPaused} {
		if list[i].Status != want {
			t.Errorf("%s is %s, want %s", list[i].ID, list[i].Status, want)
		}
	}
	spx := list[0]
	if c := spx.Conditions[0]; spx.ID != "seed-1" || spx.Symbol != "TVC:SPX" || c.Op != OpCrossing || *c.Right.Value != 7100.5 ||
		spx.Trigger != TriggerOnce || spx.Message == "" || !spx.Notify.Popup || spx.Level != 7100.5 || spx.CreatedAt != 1797638400 {
		t.Errorf("%+v", spx)
	}
	ind := list[4]
	if o := ind.Conditions[0].Right; o.IndicatorID != "lib:sma" || o.Inputs["Length"] != 20.0 || ind.TF != "5m" ||
		ind.Trigger != TriggerEvery || ind.CooldownSec != 300 || ind.TriggerCount != 4 {
		t.Errorf("%+v", ind)
	}
	if log := b.Log(0); len(log) != 2 || log[0].ID != "ev-1" || log[0].Message != "over the average {{close}}" || log[1].Level != 46000.5 {
		t.Errorf("%+v", log)
	}
	if !bytes.Equal(read(t, dir, AlertsBackup), before) || !bytes.Equal(read(t, dir, LogBackup), beforeLog) {
		t.Error("the backups are not what there was")
	}

	b.Close()
	after := read(t, dir, alertsName)
	b.open()
	b.Close()
	if !bytes.Equal(read(t, dir, alertsName), after) || !bytes.Equal(read(t, dir, AlertsBackup), before) {
		t.Error("a second start changed something")
	}
	// The old server can still read them.
	var old struct {
		Alerts []alertV1 `json:"alerts"`
	}
	if err := json.Unmarshal(after, &old); err != nil || old.Alerts[0].Level != 7100.5 || old.Alerts[0].Kind != "price" ||
		old.Alerts[4].IndicatorID != "lib:sma" || old.Alerts[4].Note == "" {
		t.Errorf("%v %+v", err, old.Alerts)
	}
	b.open()
}

func TestBrokenFilesAreLeftAlone(t *testing.T) {
	for _, text := range []string{`{"alerts": [{"id": "a", "symbol": "US:SPY", "kind": "odd"}]}`, `{"alerts": [`, `{"version": 3}`} {
		dir := t.TempDir()
		path := filepath.Join(dir, alertsName)
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := Open(Config{DataDir: dir}); err == nil {
			t.Errorf("%s was opened", text)
		}
		if got := read(t, dir, alertsName); string(got) != text {
			t.Errorf("%s became %s", text, got)
		}
	}
}

func TestCheckMigration(t *testing.T) {
	dir := v1Dir(t)
	before := read(t, dir, alertsName)
	mapper, _ := provider.LoadMapper("")
	var out bytes.Buffer
	ok, err := CheckMigration(&out, dir, mapper)
	if err != nil || !ok {
		t.Fatalf("%v %v\n%s", ok, err, out.String())
	}
	if strings.Contains(out.String(), "SPX") || strings.Contains(out.String(), "7100") || strings.Contains(out.String(), "DIFFERS") {
		t.Errorf("it says too much, or something differs:\n%s", out.String())
	}
	files, _ := os.ReadDir(dir)
	if len(files) != 2 || !bytes.Equal(read(t, dir, alertsName), before) {
		t.Error("the check changed the directory")
	}
	if ok, err := CheckMigration(&out, t.TempDir(), mapper); !ok || err != nil {
		t.Errorf("without alerts: %v %v", ok, err)
	}
}

func TestSeed(t *testing.T) {
	mapper, _ := provider.LoadMapper("")
	seed := t.TempDir()
	if err := os.WriteFile(filepath.Join(seed, "alerts.json"), []byte(`[{"symbol":"TVC:SPX","condition":"crossing","level":7100.5,"note":"a"},{"symbol":"US:SPY","condition":"crossing","level":600},{"symbol":"US:QQQ","condition":"crossing","level":500}]`), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg := Config{DataDir: t.TempDir(), SeedDir: seed, Mapper: mapper}
	for range 2 { // the second start must not add them again
		m, err := Open(cfg)
		if err != nil {
			t.Fatal(err)
		}
		list := m.List()
		m.Close()
		if len(list) != 3 || list[0].Symbol != "TVC:SPX" || !list[0].Enabled || list[0].Conditions[0].Op != OpCrossing {
			t.Fatalf("%+v", list)
		}
	}
}

// The files are what the server before times and positions wrote: they stay as
// they are, and judging goes on where it was.
func TestVersion2StaysAsItIs(t *testing.T) {
	dir := t.TempDir()
	want := map[string][]byte{}
	for from, to := range map[string]string{"alerts_v2.json": alertsName, "alerts_state_v2.json": stateName} {
		raw, err := os.ReadFile(filepath.Join("testdata", from))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, to), raw, 0o600); err != nil {
			t.Fatal(err)
		}
		want[to] = raw
	}
	b := &bench{t: t, dir: dir, at: testStart, lists: map[string][]string{}}
	b.open()
	defer func() { b.Close() }()
	b.mu.Lock()
	b.dirtyAlerts, b.dirtyStates = true, true
	b.mu.Unlock()
	if err := b.Flush(); err != nil {
		t.Fatal(err)
	}
	for name, raw := range want {
		if got := read(t, dir, name); !bytes.Equal(got, raw) {
			t.Errorf("%s changed:\n%s", name, got)
		}
	}
	list := b.List()
	if len(list) != 3 {
		t.Fatalf("%d alerts", len(list))
	}
	for i, level := range []float64{7100.5, 7080.25, 7150.75} {
		if a := list[i]; a.Status != StatusActive || a.Type != TypePrice || a.Symbol != "TVC:SPX" || a.Conditions[0].Op != OpCrossing || *a.Conditions[0].Right.Value != level {
			t.Errorf("%+v", a)
		}
	}
	// The price was at 6331.25 when the old server stopped: it crossed two of them meanwhile.
	if fired := b.OnQuote("TVC:SPX", 7125); len(fired) != 2 || fired[0].Level != 7100.5 || fired[1].Level != 7080.25 {
		t.Errorf("%+v", fired)
	}
}
