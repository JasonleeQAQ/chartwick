package state

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"chartwick/internal/docs"
	"chartwick/internal/provider"
)

// counts is how much of everything a state holds; it says nothing of what.
type counts struct {
	watchlists, sections, symbols, displays int
	layouts, indicators, inputs, hidden     int
	light                                   bool
	// duplicates are entries of a symbol its list has already.
	duplicates                               int
	closed, flagged, notes, favorites, prefs int
}

func (c *counts) lists(wls []Watchlist) {
	c.watchlists = len(wls)
	for _, wl := range wls {
		c.sections += len(wl.Sections)
		seen := map[string]bool{}
		for _, sec := range wl.Sections {
			c.symbols += len(sec.Symbols)
			if sec.Collapsed {
				c.closed++
			}
			for _, s := range sec.Symbols {
				if seen[s.Symbol] {
					c.duplicates++
				}
				seen[s.Symbol] = true
				if s.Display != "" {
					c.displays++
				}
			}
		}
	}
}

func (c *counts) indicator(in map[string]json.RawMessage) {
	c.indicators++
	var inputs map[string]json.RawMessage
	_ = json.Unmarshal(in["inputs"], &inputs)
	c.inputs += len(inputs)
	if string(in["visible"]) == "false" {
		c.hidden++
	}
}

func countV1(st stateV1) (c counts) {
	c.lists(st.Watchlists)
	all := []layoutV1{st.Layout}
	for _, sl := range st.Layouts {
		all = append(all, sl.Layout)
	}
	c.layouts = len(all)
	for _, l := range all {
		for _, in := range l.Indicators {
			c.indicator(in)
		}
	}
	c.light = st.Layout.Theme == "light"
	return c
}

func countV2(st State, store *docs.Store) (c counts, err error) {
	c.lists(st.Watchlists)
	list, err := store.List(kindLayout)
	if err != nil {
		return c, err
	}
	c.layouts = len(list)
	for _, m := range list {
		d, err := store.Get(kindLayout, m.ID)
		if err != nil {
			return c, err
		}
		var l LayoutDoc
		if err := json.Unmarshal(d.Data, &l); err != nil {
			return c, err
		}
		for _, cell := range l.Charts {
			for _, in := range cell.Indicators {
				c.indicator(in)
			}
		}
	}
	c.light = string(st.Prefs["theme"]) == `"light"`
	c.prefs = len(st.Prefs)
	var flags map[string][]string
	_ = json.Unmarshal(st.Prefs[PrefFlags], &flags)
	for _, symbols := range flags {
		c.flagged += len(symbols)
	}
	var favorites []string
	_ = json.Unmarshal(st.Prefs["watch.favorites"], &favorites)
	c.favorites = len(favorites)
	notes, err := store.List("note")
	c.notes = len(notes)
	return c, err
}

// CheckMigration runs what a start would do to dataDir's state.json on a copy
// in a temporary directory, twice, and prints counts before and after to w.
// It also reads the result as the release before would after a rollback. It
// changes nothing in dataDir and prints no content. ok is whether everything
// arrived.
func CheckMigration(w io.Writer, dataDir string, mapper *provider.Mapper) (ok bool, err error) {
	raw, err := os.ReadFile(filepath.Join(dataDir, "state.json"))
	if err != nil {
		return false, err
	}
	version, err := versionOf(raw)
	if err != nil {
		return false, err
	}
	if version > CurrentVersion {
		fmt.Fprintf(w, "state.json is version %d: unknown to this server\n", version)
		return false, nil
	}

	tmp, err := os.MkdirTemp("", "chartwick-migration-")
	if err != nil { // a container without /tmp
		if tmp, err = os.MkdirTemp(dataDir, ".migration-check-"); err != nil {
			return false, err
		}
	}
	defer os.RemoveAll(tmp)
	if err := os.WriteFile(filepath.Join(tmp, "state.json"), raw, 0o600); err != nil {
		return false, err
	}

	var before counts
	var lost []string
	var known State // what the old file holds, normalized
	backupName := BackupV2Name
	if version < CurrentVersion {
		backupName = BackupName
		old, l, err := parseV1(raw)
		if err != nil {
			return false, err
		}
		before, lost = countV1(old), l
		normalizeV1(&old, mapper)
		known, _ = planV1(old)
	} else {
		for _, kind := range []string{kindLayout, "note"} {
			from := filepath.Join(dataDir, "docs", kind)
			if _, err := os.Stat(from); err != nil {
				continue
			}
			if err := os.CopyFS(filepath.Join(tmp, "docs", kind), os.DirFS(from)); err != nil {
				return false, err
			}
		}
		if err := json.Unmarshal(raw, &known); err != nil {
			return false, err
		}
		store, err := docs.Open(tmp, docs.Config{})
		if err != nil {
			return false, err
		}
		if before, err = countV2(known, store); err != nil {
			return false, err
		}
		if known.Revision == CurrentRevision {
			fmt.Fprintf(w, "state.json is version %d.%d: nothing to migrate\n", version, known.Revision)
		}
		normalizeWatchlists(&known.Watchlists, &known.ActiveWatchlist, mapper)
	}

	run := func() (counts, error) {
		store, err := docs.Open(tmp, docs.Config{})
		if err != nil {
			return counts{}, err
		}
		st, err := Open(Config{DataDir: tmp, Mapper: mapper, Docs: store})
		if err != nil {
			return counts{}, err
		}
		return countV2(st.Get(), store)
	}
	after, err := run()
	if err != nil {
		return false, err
	}
	again, err := run()
	if err != nil {
		return false, fmt.Errorf("second start: %w", err)
	}

	row := func(name string, a, b int) { fmt.Fprintf(w, "%-26s %8d %8d\n", name, a, b) }
	fmt.Fprintf(w, "%-26s %8s %8s\n", "", "before", "after")
	row("watchlists", before.watchlists, after.watchlists)
	row("sections", before.sections, after.sections)
	row("closed sections", before.closed, after.closed)
	row("symbols", before.symbols, after.symbols)
	row("twice in one list", before.duplicates, after.duplicates)
	row("display labels", before.displays, after.displays)
	row("flagged symbols", before.flagged, after.flagged)
	row("notes", before.notes, after.notes)
	row("favourite lists", before.favorites, after.favorites)
	row("layouts (open + saved)", before.layouts, after.layouts)
	row("indicators", before.indicators, after.indicators)
	row("indicator inputs", before.inputs, after.inputs)
	row("hidden indicators", before.hidden, after.hidden)
	fmt.Fprintf(w, "theme kept: %v\n", before.light == after.light)
	fmt.Fprintf(w, "second start changes nothing: %v\n", again == after)
	fmt.Fprintf(w, "unreadable parts left out: %d\n", len(lost))

	sameBackup := true
	if version < CurrentVersion || known.Revision < CurrentRevision {
		bak, err := os.ReadFile(filepath.Join(tmp, backupName))
		sameBackup = err == nil && string(bak) == string(raw)
		fmt.Fprintf(w, "backup is byte for byte the old file: %v\n", sameBackup)
	}
	now, err := os.ReadFile(filepath.Join(tmp, "state.json"))
	if err != nil {
		return false, err
	}
	back := rollsBack(known, now)
	fmt.Fprintf(w, "the version before can go on with the file: %v\n", back)

	want := before
	if before.watchlists == 0 { // an empty list is made where there was none
		want.watchlists = 1
	}
	if before.layouts == 0 { // and a layout
		want.layouts = 1
	}
	want.symbols -= before.duplicates
	want.duplicates = 0
	want.displays = after.displays // missing labels are filled in
	if version < CurrentVersion {  // the theme becomes the first preference
		want.prefs = after.prefs
	}
	ok = want == after && again == after && sameBackup && back && len(lost) == 0 && after.displays >= before.displays-before.duplicates
	if !ok {
		return false, errors.New("the migrated state differs from the old one")
	}
	return true, nil
}

// rollsBack is whether a server that knows version 2 only finds in the file
// now all that was in known: it takes version 2, and ignores what it does
// not know.
func rollsBack(known State, now []byte) bool {
	var got stateV2
	if json.Unmarshal(now, &got) != nil || got.Version != 2 {
		return false
	}
	known = cloneState(known)
	mergeDuplicates(known.Watchlists)
	raw, _ := json.Marshal(known)
	var want stateV2
	if json.Unmarshal(raw, &want) != nil || got.ActiveWatchlist != want.ActiveWatchlist {
		return false
	}
	a, _ := json.Marshal(want.Watchlists)
	b, _ := json.Marshal(got.Watchlists)
	if string(a) != string(b) || len(want.Prefs) != len(got.Prefs) {
		return false
	}
	for k, v := range want.Prefs {
		if !sameJSON(v, got.Prefs[k]) {
			return false
		}
	}
	return true
}
