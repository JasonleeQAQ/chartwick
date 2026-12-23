package state_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"chartwick/internal/docs"
	"chartwick/internal/provider"
	"chartwick/internal/state"
)

// v2Lists are lists as the release before keeps them.
func v2Lists(t *testing.T) []any {
	t.Helper()
	return asAny(t, v1File(t)["watchlists"]).([]any)
}

// v2File is a version 2 state.json without a revision, in dir with a layout
// and a note.
func v2File(t *testing.T, dir string, lists []any) []byte {
	t.Helper()
	d, err := docs.Open(dir, docs.Config{})
	if err != nil {
		t.Fatal(err)
	}
	for kind, data := range map[string]string{"layout": `{"name":"Mine","grid":"1","charts":[]}`, "note": `{"text":"buy the dip"}`} {
		if _, err := d.Put(kind, "x1", 0, json.RawMessage(data)); err != nil {
			t.Fatal(err)
		}
	}
	return writeState(t, dir, map[string]any{
		"version": 2, "activeWatchlist": "wl-swing", "watchlists": lists, "activeLayout": "x1",
		"prefs": map[string]any{"theme": "light", "recentSymbols": []any{"US:NVDA"}, "chart": map[string]any{"grid": false}},
	})
}

// asV2Saves is the file after the release before has loaded and saved it: it
// drops what it does not know.
func asV2Saves(t *testing.T, raw []byte) []byte {
	t.Helper()
	var st struct {
		Version         int    `json:"version"`
		ActiveWatchlist string `json:"activeWatchlist"`
		Watchlists      []struct {
			ID       string `json:"id"`
			Name     string `json:"name"`
			Sections []struct {
				Name    string              `json:"name"`
				Symbols []state.WatchSymbol `json:"symbols"`
			} `json:"sections"`
		} `json:"watchlists"`
		Prefs        map[string]json.RawMessage `json:"prefs"`
		ActiveLayout string                     `json:"activeLayout"`
	}
	if err := json.Unmarshal(raw, &st); err != nil {
		t.Fatal(err)
	}
	if st.Version != 2 {
		t.Fatalf("the release before does not open version %d", st.Version)
	}
	out, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestTakesOverVersion2(t *testing.T) {
	mapper := seedMapper(t)
	dir := t.TempDir()
	lists := v2Lists(t)
	raw := v2File(t, dir, lists)
	path := filepath.Join(dir, "state.json")

	store, d := open(t, dir, "", mapper)
	st := store.Get()
	if got := asAny(t, st.Watchlists); !reflect.DeepEqual(got, any(lists)) {
		t.Fatalf("watchlists differ:\n%v\n%v", got, lists)
	}
	if st.Version != 2 || st.Revision != state.CurrentRevision || st.ActiveWatchlist != "wl-swing" || st.ActiveLayout != "x1" || len(st.Prefs) != 3 || string(st.Prefs["theme"]) != `"light"` {
		t.Fatalf("got %+v", st)
	}
	if notes, _ := d.List("note"); len(notes) != 1 {
		t.Fatalf("%d notes", len(notes))
	}
	bak := filepath.Join(dir, state.BackupV2Name)
	if b, err := os.ReadFile(bak); err != nil || !bytes.Equal(b, raw) {
		t.Fatalf("the backup is not the old file (err=%v)", err)
	}
	after, _ := os.ReadFile(path)
	open(t, dir, "", mapper)
	if b, _ := os.ReadFile(path); !bytes.Equal(b, after) {
		t.Fatal("a second start changed the file")
	}

	// Use, rollback, use of the release before, and forward again.
	st.Watchlists[0].Sections[1].Collapsed = true
	st.Watchlists[0].Name = "Renamed"
	st.Prefs[state.PrefFlags] = json.RawMessage(`{"red":["US:NVDA"]}`)
	if _, err := store.Put(st); err != nil {
		t.Fatal(err)
	}
	now, _ := os.ReadFile(path)
	old := asV2Saves(t, now)
	if !bytes.Contains(old, []byte("Renamed")) || bytes.Contains(old, []byte("collapsed")) || bytes.Contains(old, []byte("revision")) {
		t.Fatalf("the release before saves:\n%s", old)
	}
	if err := os.WriteFile(path, old, 0o600); err != nil {
		t.Fatal(err)
	}
	store, _ = open(t, dir, "", mapper)
	again := store.Get()
	want := st
	want.Watchlists[0].Sections[1].Collapsed = false // the only thing it could not keep
	if a, b := asAny(t, again), asAny(t, want); !reflect.DeepEqual(a, b) {
		t.Fatalf("after a rollback and back:\n%v\n%v", a, b)
	}
	if list, _ := store.WatchlistSymbols("flag:red"); fmt.Sprint(list) != "[US:NVDA]" {
		t.Fatalf("flags: %v", list)
	}
	if b, _ := os.ReadFile(bak); !bytes.Equal(b, raw) {
		t.Fatal("the first backup was overwritten")
	}
	if files, _ := filepath.Glob(filepath.Join(dir, "state.v2.bak-*.json")); len(files) != 1 {
		t.Fatalf("no backup of the second file: %v", files)
	}
}

func TestVersion1GoesThroughBothSteps(t *testing.T) {
	mapper := seedMapper(t)
	dir := t.TempDir()
	v1 := v1File(t)
	raw := writeState(t, dir, v1)
	store, _ := open(t, dir, "", mapper)
	st := store.Get()
	if st.Revision != state.CurrentRevision || !reflect.DeepEqual(asAny(t, st.Watchlists), asAny(t, v1["watchlists"])) {
		t.Fatalf("got %+v", st)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, state.BackupName)); !bytes.Equal(b, raw) {
		t.Fatal("no backup of the version 1 file")
	}
	var mid map[string]any
	if b, err := os.ReadFile(filepath.Join(dir, state.BackupV2Name)); err != nil || json.Unmarshal(b, &mid) != nil || mid["version"] != 2.0 || mid["revision"] != nil {
		t.Fatalf("no backup between the steps: %v %v", err, mid["version"])
	}
}

func TestDuplicatesAreMergedOnce(t *testing.T) {
	mapper := seedMapper(t)
	sym := func(s, label string) any { return map[string]any{"symbol": s, "display": label} }
	lists := []any{map[string]any{"id": "wl-swing", "name": "S", "sections": []any{
		map[string]any{"name": "A", "symbols": []any{sym("US:SPY", "SPY"), sym("US:QQQ", "QQQ")}},
		map[string]any{"name": "B", "symbols": []any{sym("US:SPY", "Mine"), sym("US:NVDA", "NVDA")}},
	}}}
	dir := t.TempDir()
	v2File(t, dir, lists)
	var out strings.Builder
	if ok, err := state.CheckMigration(&out, dir, mapper); !ok || err != nil {
		t.Fatalf("ok=%v err=%v\n%s", ok, err, out.String())
	}
	if !strings.Contains(strings.Join(strings.Fields(out.String()), " "), "symbols 4 3 twice in one list 1 0") {
		t.Fatalf("the merged one is not told of:\n%s", out.String())
	}
	store, _ := open(t, dir, "", mapper)
	got := store.Get().Watchlists[0].Sections
	if fmt.Sprint(got) != "[{A [{US:SPY Mine} {US:QQQ QQQ}] false} {B [{US:NVDA NVDA}] false}]" {
		t.Fatalf("got %v", got)
	}
}

func TestListsOverALimitStayAndDoNotGrow(t *testing.T) {
	mapper, _ := provider.LoadMapper("")
	dir := t.TempDir()
	v2File(t, dir, []any{map[string]any{"id": "big", "name": "Big", "sections": []any{map[string]any{"name": "A", "symbols": symbols(state.MaxSymbolsPerList + 200)}}}})
	store, _ := open(t, dir, "", mapper)
	st := store.Get()
	st.Watchlists[0].Name = "Still mine"
	if _, err := store.Put(st); err != nil {
		t.Fatalf("a list from before locks the user out: %v", err)
	}
	st.Watchlists[0].Sections[0].Symbols = append(st.Watchlists[0].Sections[0].Symbols, state.WatchSymbol{Symbol: "US:MORE"})
	if _, err := store.Put(st); err == nil {
		t.Fatal("a list over the limit grew")
	}
}

func TestCheckMigrationOfVersion2CountsAndChangesNothing(t *testing.T) {
	mapper := seedMapper(t)
	dir := t.TempDir()
	v2File(t, dir, v2Lists(t))
	files := func() map[string]string {
		out := map[string]string{}
		_ = filepath.WalkDir(dir, func(p string, e os.DirEntry, _ error) error {
			if !e.IsDir() {
				b, _ := os.ReadFile(p)
				out[p] = string(b)
			}
			return nil
		})
		return out
	}
	before := files()
	check := func(rows ...string) string {
		t.Helper()
		var out strings.Builder
		ok, err := state.CheckMigration(&out, dir, mapper)
		if err != nil || !ok {
			t.Fatalf("ok=%v err=%v\n%s", ok, err, out.String())
		}
		flat := strings.Join(strings.Fields(out.String()), " ")
		for _, row := range append(rows, "the version before can go on with the file: true", "notes 1 1", "layouts (open + saved) 1 1") {
			if !strings.Contains(flat, row) {
				t.Errorf("no %q in\n%s", row, out.String())
			}
		}
		for _, private := range []string{"US:", "Swing", "dip", "Mine"} {
			if strings.Contains(out.String(), private) {
				t.Errorf("output names %q", private)
			}
		}
		return out.String()
	}
	t.Log("\n" + check("watchlists 2 2", "backup is byte for byte the old file: true"))
	if !reflect.DeepEqual(files(), before) {
		t.Fatal("the data directory was changed")
	}

	// A file of this version, with the new things in it.
	store, _ := open(t, dir, "", mapper)
	st := store.Get()
	st.Watchlists[0].Sections[0].Collapsed = true
	st.Prefs[state.PrefFlags] = json.RawMessage(`{"red":["US:NVDA","US:SPY"],"blue":["US:QQQ"]}`)
	st.Prefs["watch.favorites"] = json.RawMessage(`["wl-swing"]`)
	if _, err := store.Put(st); err != nil {
		t.Fatal(err)
	}
	check("nothing to migrate", "closed sections 1 1", "flagged symbols 3 3", "favourite lists 1 1")
}
