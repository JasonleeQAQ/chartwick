package state

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"chartwick/internal/docs"
	"chartwick/internal/fsutil"
	"chartwick/internal/provider"
)

// BackupName is the copy of the version 1 file the migration makes first.
const BackupName = "state.v1.bak.json"

type layoutToPut struct {
	id  string
	doc LayoutDoc
}

// planV1 turns a normalized v1 state into v2's and the layouts that move to
// the document store, the active one first.
func planV1(old stateV1) (State, []layoutToPut) {
	theme, _ := json.Marshal(old.Layout.Theme)
	st := State{
		Version:         CurrentVersion,
		ActiveWatchlist: old.ActiveWatchlist,
		Watchlists:      old.Watchlists,
		Prefs:           Prefs{"theme": theme},
		ActiveLayout:    DefaultLayout,
	}
	if len(old.Alerts) > 0 {
		st.Prefs["v1Alerts"] = old.Alerts // reserved in v1, never used
	}
	used := map[string]bool{DefaultLayout: true}
	out := []layoutToPut{{DefaultLayout, layoutOfV1("Default", old.Layout)}}
	for i, sl := range old.Layouts {
		name := sl.Name
		if name == "" {
			name = fmt.Sprintf("Layout %d", i+1)
		}
		doc := layoutOfV1(name, sl.Layout)
		doc.Theme = sl.Layout.Theme
		out = append(out, layoutToPut{uniqueID(sl.ID, i, used), doc})
	}
	return st, out
}

func layoutOfV1(name string, l layoutV1) LayoutDoc {
	doc := singleChart(name, l.Symbol, l.TF)
	for i, in := range l.Indicators {
		m := map[string]json.RawMessage{}
		for k, v := range in {
			m[k] = v
		}
		if in.str("key") == "" {
			m["key"], _ = json.Marshal(fmt.Sprintf("ind-%d", i+1))
		}
		doc.Charts[0].Indicators = append(doc.Charts[0].Indicators, m)
	}
	return doc
}

// uniqueID is a saved layout's old id where the document store takes it and
// no other layout has it.
func uniqueID(id string, i int, used map[string]bool) string {
	switch {
	case id == "":
		id = fmt.Sprintf("layout-%d", i+1)
	case !docs.ValidID(id):
		sum := sha256.Sum256([]byte(id))
		id = "layout-" + hex.EncodeToString(sum[:8])
	}
	base := id
	for n := 2; used[id]; n++ {
		id = fmt.Sprintf("%s-%d", base, n)
	}
	used[id] = true
	return id
}

// migrateV1 moves a version 1 file to version 2: backup, layouts into the
// document store, a check of every item, and only then the new state.json.
// Stopped at any point it can run again from the start.
func migrateV1(path string, raw []byte, mapper *provider.Mapper, store *docs.Store) (State, error) {
	if store == nil {
		return State{}, errors.New("no document store")
	}
	old, lost, err := parseV1(raw)
	if err != nil {
		return State{}, err
	}
	normalizeV1(&old, mapper)
	if err := backup(path, raw, BackupName); err != nil {
		return State{}, fmt.Errorf("backup: %w", err)
	}
	for _, name := range lost {
		log.Printf("state migration: %s is unreadable and left out (kept in %s)", name, BackupName)
	}

	st, layouts := planV1(old)
	for i := range layouts {
		id, err := storeLayout(store, layouts[i])
		if err != nil {
			return State{}, fmt.Errorf("layout %d: %w", i, err)
		}
		if i == 0 {
			st.ActiveLayout = id
		}
		layouts[i].id = id
	}
	if err := verifyV1(old, st, layouts, store); err != nil {
		return State{}, fmt.Errorf("check: %w", err)
	}
	if err := saveState(path, st); err != nil {
		return State{}, err
	}
	log.Printf("state migrated to version %d: %d watchlists, %d layouts, backup=%s", CurrentVersion, len(st.Watchlists), len(layouts), BackupName)
	return st, nil
}

// backup writes raw beside path as name, never over a different backup.
func backup(path string, raw []byte, name string) error {
	bak := filepath.Join(filepath.Dir(path), name)
	have, err := os.ReadFile(bak)
	switch {
	case err == nil && bytes.Equal(have, raw):
		return nil
	case err == nil:
		bak = strings.TrimSuffix(bak, ".json") + fmt.Sprintf("-%d.json", time.Now().UnixNano())
	case !os.IsNotExist(err):
		return err
	}
	return fsutil.WriteFileAtomic(bak, raw)
}

// storeLayout puts l under its id. A document already there is either this
// one, from an interrupted run, or somebody's: then l goes under a new id.
func storeLayout(store *docs.Store, l layoutToPut) (string, error) {
	want, err := json.Marshal(l.doc)
	if err != nil {
		return "", err
	}
	id := l.id
	for n := 1; n < 100; n++ {
		cur, err := store.Put(kindLayout, id, 0, want)
		if err == nil || errors.Is(err, docs.ErrConflict) && sameJSON(cur.Data, want) {
			return id, nil
		}
		if !errors.Is(err, docs.ErrConflict) {
			return "", err
		}
		id = fmt.Sprintf("%s-v1-%d", l.id, n)
	}
	return "", errors.New("no free id")
}

func sameJSON(a, b []byte) bool {
	var x, y any
	da, db := json.NewDecoder(bytes.NewReader(a)), json.NewDecoder(bytes.NewReader(b))
	da.UseNumber()
	db.UseNumber()
	if da.Decode(&x) != nil || db.Decode(&y) != nil {
		return false
	}
	ja, _ := json.Marshal(x)
	jb, _ := json.Marshal(y)
	return bytes.Equal(ja, jb)
}

// verifyV1 reads the layouts back from the store and compares every item
// with the old state.
func verifyV1(old stateV1, st State, layouts []layoutToPut, store *docs.Store) error {
	a, _ := json.Marshal(old.Watchlists)
	b, _ := json.Marshal(st.Watchlists)
	if !bytes.Equal(a, b) || old.ActiveWatchlist != st.ActiveWatchlist {
		return errors.New("watchlists differ")
	}
	var theme string
	if json.Unmarshal(st.Prefs["theme"], &theme) != nil || theme != old.Layout.Theme {
		return errors.New("theme differs")
	}
	want := append([]layoutV1{old.Layout}, make([]layoutV1, 0, len(old.Layouts))...)
	for _, sl := range old.Layouts {
		want = append(want, sl.Layout)
	}
	if len(want) != len(layouts) {
		return errors.New("number of layouts differs")
	}
	for i, l := range layouts {
		d, err := store.Get(kindLayout, l.id)
		if err != nil {
			return err
		}
		var got LayoutDoc
		if err := json.Unmarshal(d.Data, &got); err != nil {
			return err
		}
		if i > 0 && old.Layouts[i-1].Name != "" && got.Name != old.Layouts[i-1].Name {
			return fmt.Errorf("layout %d: name differs", i)
		}
		if len(got.Charts) != 1 || got.Charts[0].Symbol != want[i].Symbol || got.Charts[0].TF != want[i].TF {
			return fmt.Errorf("layout %d: chart differs", i)
		}
		inds := got.Charts[0].Indicators
		if len(inds) != len(want[i].Indicators) {
			return fmt.Errorf("layout %d: number of indicators differs", i)
		}
		for j, in := range want[i].Indicators {
			for k, v := range in {
				if k == "key" && in.str("key") == "" {
					continue
				}
				if !sameJSON(v, inds[j][k]) {
					return fmt.Errorf("layout %d: indicator %d: %s differs", i, j, k)
				}
			}
		}
	}
	return nil
}
