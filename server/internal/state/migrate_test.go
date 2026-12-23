package state_test

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"chartwick/internal/docs"
	"chartwick/internal/state"
)

// v1File is a version 1 state.json as a year of use leaves one: the seeded
// watchlist and a second one, indicators with inputs and a hidden one, two
// saved layouts, the light theme.
func v1File(t *testing.T) map[string]any {
	t.Helper()
	store, _ := open(t, t.TempDir(), seedDir, seedMapper(t))
	raw, _ := json.Marshal(store.Get().Watchlists)
	var lists []any
	if err := json.Unmarshal(raw, &lists); err != nil {
		t.Fatal(err)
	}
	lists = append(lists, map[string]any{"id": "wl-swing", "name": "波段 Swing", "sections": []any{
		map[string]any{"name": "TECH", "symbols": []any{
			map[string]any{"symbol": "US:NVDA", "display": "英伟达"}, map[string]any{"symbol": "US:BRK-B", "display": "BRK.B"}}},
		map[string]any{"name": "EMPTY", "symbols": []any{}},
	}})
	supertrend := map[string]any{"key": "ind-a", "id": "lib:supertrend", "inputs": map[string]any{"in_0": 10, "in_1": "hl2", "in_2": 3.5}, "visible": true}
	vwap := map[string]any{"key": "ind-b", "id": "lib:vwap", "inputs": map[string]any{"in_0": 1.28, "in_5": false, "in_7": "#ff000080"}, "visible": false}
	noKey := map[string]any{"id": "user:my-script", "note": "a field the server did not know"}
	return map[string]any{
		"version": 1, "activeWatchlist": "wl-swing", "watchlists": lists,
		"layout": map[string]any{"symbol": "CME:NQ", "tf": "15m", "theme": "light", "indicators": []any{supertrend, vwap, noKey}},
		"layouts": []any{
			map[string]any{"id": "lay-1", "name": "SPX Scalp", "layout": map[string]any{"symbol": "TVC:SPX", "tf": "1m", "theme": "dark", "indicators": []any{vwap}}},
			map[string]any{"id": "default", "name": "周线", "layout": map[string]any{"symbol": "BITSTAMP:BTCUSD", "tf": "1W", "theme": "light"}},
			map[string]any{"id": "bad id/../x", "name": "Odd id", "layout": map[string]any{"symbol": "US:AAPL", "tf": "1D", "theme": "dark"}},
		},
	}
}

func writeState(t *testing.T, dir string, v any) []byte {
	t.Helper()
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "state.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	return b
}

// asAny is v through JSON, to compare what is in the files rather than types.
func asAny(t *testing.T, v any) any {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var out any
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestMigrateRealisticV1(t *testing.T) {
	mapper := seedMapper(t)
	dir := t.TempDir()
	v1 := v1File(t)
	raw := writeState(t, dir, v1)
	old := asAny(t, v1).(map[string]any)

	check := func() []docs.Meta {
		t.Helper()
		store, d := open(t, dir, seedDir, mapper)
		st := store.Get()
		if st.Version != 2 || st.ActiveWatchlist != "wl-swing" || st.ActiveLayout != "default" || string(st.Prefs["theme"]) != `"light"` {
			t.Fatalf("version=%d activeWatchlist=%q activeLayout=%q prefs=%s", st.Version, st.ActiveWatchlist, st.ActiveLayout, st.Prefs)
		}
		if got := asAny(t, st.Watchlists); !reflect.DeepEqual(got, old["watchlists"]) {
			t.Fatalf("watchlists differ:\n%v\n%v", got, old["watchlists"])
		}
		saved := old["layouts"].([]any)
		list, _ := d.List("layout")
		if len(list) != 1+len(saved) {
			t.Fatalf("%d layout documents: %+v", len(list), list)
		}
		byName := map[string]string{} // name → id
		for _, m := range list {
			byName[getLayout(t, d, m.ID).Name] = m.ID
		}
		if byName["Default"] != "default" || byName["SPX Scalp"] != "lay-1" || byName["周线"] != "default-2" {
			t.Fatalf("layout ids: %v", byName)
		}
		compare := func(id string, old map[string]any, saved bool) {
			t.Helper()
			doc, _ := d.Get("layout", id)
			got := asAny(t, doc.Data).(map[string]any)
			wantSync := map[string]any{"symbol": false, "interval": false, "crosshair": false, "time": false, "range": false, "drawings": false}
			if got["grid"] != "1" || got["active"] != 0.0 || !reflect.DeepEqual(got["sync"], wantSync) {
				t.Fatalf("layout %s: %v", id, got)
			}
			if saved && got["theme"] != old["theme"] {
				t.Fatalf("layout %s: theme %v, was %v", id, got["theme"], old["theme"])
			}
			cell := got["charts"].([]any)[0].(map[string]any)
			if cell["id"] != "c1" || cell["type"] != "candles" || cell["symbol"] != old["symbol"] || cell["tf"] != old["tf"] {
				t.Fatalf("layout %s: chart %v, was %v", id, cell, old)
			}
			was, _ := old["indicators"].([]any)
			now := cell["indicators"].([]any)
			if len(was) != len(now) {
				t.Fatalf("layout %s: %d indicators, were %d", id, len(now), len(was))
			}
			for i := range was {
				w := was[i].(map[string]any)
				n := now[i].(map[string]any)
				if w["key"] == nil {
					if n["key"] == nil {
						t.Fatalf("layout %s: indicator %d has no key", id, i)
					}
					delete(n, "key")
				}
				if !reflect.DeepEqual(w, n) {
					t.Fatalf("layout %s: indicator %v, was %v", id, n, w)
				}
			}
		}
		compare("default", old["layout"].(map[string]any), false)
		for _, sl := range saved {
			m := sl.(map[string]any)
			compare(byName[m["name"].(string)], m["layout"].(map[string]any), true)
		}
		if bak, err := os.ReadFile(filepath.Join(dir, state.BackupName)); err != nil || !bytes.Equal(bak, raw) {
			t.Fatalf("backup differs from the old file (err=%v)", err)
		}
		return list
	}

	first := check()
	afterFirst, _ := os.ReadFile(filepath.Join(dir, "state.json"))
	if second := check(); !reflect.DeepEqual(first, second) {
		t.Fatalf("second start changed the layouts: %v, %v", first, second)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "state.json")); !bytes.Equal(b, afterFirst) {
		t.Fatal("second start changed state.json")
	}

	// Interrupted after the layouts were stored, before state.json was
	// written: the next start ends in the same place.
	if err := os.WriteFile(filepath.Join(dir, "state.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	if again := check(); !reflect.DeepEqual(first, again) {
		t.Fatalf("a repeated migration made other layouts: %v, %v", first, again)
	}
}

func TestMigrationNeverOverwritesAnotherLayoutOrBackup(t *testing.T) {
	mapper := seedMapper(t)
	dir := t.TempDir()
	d, _ := docs.Open(dir, docs.Config{})
	if _, err := d.Put("layout", "default", 0, json.RawMessage(`{"name":"mine"}`)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, state.BackupName), []byte(`{"older":1}`), 0o600); err != nil {
		t.Fatal(err)
	}
	raw := writeState(t, dir, v1File(t))
	store, d := open(t, dir, "", mapper)
	if doc, _ := d.Get("layout", "default"); string(doc.Data) != `{"name":"mine"}` {
		t.Fatalf("overwritten: %s", doc.Data)
	}
	if l := getLayout(t, d, store.Get().ActiveLayout); l.Charts[0].Symbol != "CME:NQ" {
		t.Fatalf("active layout is not the old one: %+v", l)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, state.BackupName)); string(b) != `{"older":1}` {
		t.Fatal("older backup overwritten")
	}
	found := false
	files, _ := filepath.Glob(filepath.Join(dir, "state.v1.bak-*.json"))
	for _, f := range files {
		b, _ := os.ReadFile(f)
		found = found || bytes.Equal(b, raw)
	}
	if !found {
		t.Fatal("no backup of the migrated file")
	}
}

func TestMigrateKeepsWhatIsReadable(t *testing.T) {
	mapper := seedMapper(t)
	for name, tc := range map[string]struct {
		file              string
		symbols, layouts  int
		indicators, lists int
	}{
		"empty object":    {`{}`, 0, 1, 0, 1},
		"no version":      {`{"watchlists":[{"id":"a","name":"A","sections":[{"name":"S","symbols":[{"symbol":"US:SPY"}]}]}]}`, 1, 1, 0, 1},
		"version as text": {`{"version":"1","layout":{"symbol":"US:SPY","indicators":[{"id":"lib:sma"}]}}`, 0, 1, 1, 1},
		"wrong types": {`{"version":1,"activeWatchlist":7,"watchlists":[{"id":"a","name":"A","sections":[{"name":"S","symbols":[{"symbol":"US:SPY"},5]},"x"]},null],
			"layout":{"symbol":"US:SPY","tf":3,"theme":"light","indicators":[{"id":"lib:sma"},"x"]},"layouts":[{"id":"l","name":"L","layout":{"symbol":"US:QQQ","tf":"5m"}},9]}`, 1, 2, 1, 1},
	} {
		dir := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir, "state.json"), []byte(tc.file), 0o600); err != nil {
			t.Fatal(err)
		}
		store, d := open(t, dir, "", mapper)
		st := store.Get()
		symbols, indicators := 0, 0
		for _, wl := range st.Watchlists {
			for _, sec := range wl.Sections {
				symbols += len(sec.Symbols)
			}
		}
		list, _ := d.List("layout")
		for _, m := range list {
			indicators += len(getLayout(t, d, m.ID).Charts[0].Indicators)
		}
		if symbols != tc.symbols || len(list) != tc.layouts || indicators != tc.indicators || len(st.Watchlists) != tc.lists {
			t.Errorf("%s: %d symbols, %d layouts, %d indicators, %d lists", name, symbols, len(list), indicators, len(st.Watchlists))
		}
		if b, _ := os.ReadFile(filepath.Join(dir, state.BackupName)); string(b) != tc.file {
			t.Errorf("%s: backup %q", name, b)
		}
	}
}

func TestCheckMigrationPrintsCountsOnly(t *testing.T) {
	mapper := seedMapper(t)
	dir := t.TempDir()
	raw := writeState(t, dir, v1File(t))
	var out strings.Builder
	ok, err := state.CheckMigration(&out, dir, mapper)
	if err != nil || !ok {
		t.Fatalf("ok=%v err=%v\n%s", ok, err, out.String())
	}
	for _, private := range []string{"SPX", "Swing", "supertrend", "US:", "周线"} {
		if strings.Contains(out.String(), private) {
			t.Errorf("output names %q:\n%s", private, out.String())
		}
	}
	ents, _ := os.ReadDir(dir)
	if b, _ := os.ReadFile(filepath.Join(dir, "state.json")); len(ents) != 1 || !bytes.Equal(b, raw) {
		t.Fatalf("the data directory was changed: %v", ents)
	}
	t.Log("\n" + out.String())
}
