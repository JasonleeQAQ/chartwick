package state

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"slices"

	"chartwick/internal/provider"
)

// BackupV2Name is the copy of the file the release before wrote.
const BackupV2Name = "state.v2.bak.json"

// CurrentRevision counts additions to version 2 that a server without them
// can ignore. Such a server still opens the file, drops the revision when it
// saves, and the step below runs again once this one is back.
//
//	1: a list has each symbol once; sections remember that they are closed;
//	   flags in the preference PrefFlags
const CurrentRevision = 1

// stateV2 is what a server of version 2 without revisions knows of a file.
// It does not change any more.
type stateV2 struct {
	Version         int                        `json:"version"`
	ActiveWatchlist string                     `json:"activeWatchlist"`
	Watchlists      []watchlistV2              `json:"watchlists"`
	Prefs           map[string]json.RawMessage `json:"prefs"`
	ActiveLayout    string                     `json:"activeLayout"`
}

type watchlistV2 struct {
	ID       string      `json:"id"`
	Name     string      `json:"name"`
	Sections []sectionV2 `json:"sections"`
}

type sectionV2 struct {
	Name    string        `json:"name"`
	Symbols []WatchSymbol `json:"symbols"`
}

// revise takes over the file raw, already read into s.state, from a server
// without revisions: backup, the change, a check, and only then the new file.
func (s *Store) revise(raw []byte) error {
	if err := backup(s.path, raw, BackupV2Name); err != nil {
		return fmt.Errorf("backup: %w", err)
	}
	st := cloneState(s.state)
	merged := mergeDuplicates(st.Watchlists)
	st.Revision = CurrentRevision
	if err := verifyRevision(s.state, st, merged); err != nil {
		return fmt.Errorf("check: %w", err)
	}
	if err := saveState(s.path, st); err != nil {
		return err
	}
	s.state = st
	log.Printf("state.json taken over from the version before: %d watchlists, %d duplicate symbols merged, backup=%s", len(st.Watchlists), merged, BackupV2Name)
	return nil
}

// mergeDuplicates leaves the first of the entries a list has of one symbol,
// with the label the user gave to any of them.
func mergeDuplicates(lists []Watchlist) (merged int) {
	type place struct{ section, at int }
	for i := range lists {
		sections := lists[i].Sections
		first := map[string]place{}
		for j := range sections {
			kept := sections[j].Symbols[:0]
			for _, x := range sections[j].Symbols {
				p, again := first[x.Symbol]
				if !again {
					first[x.Symbol] = place{j, len(kept)}
					kept = append(kept, x)
					continue
				}
				merged++
				// kept of this section is not stored yet.
				at := &kept
				if p.section != j {
					at = &sections[p.section].Symbols
				}
				if have := &(*at)[p.at]; have.Display == "" || have.Display == provider.ShortName(x.Symbol) && x.Display != "" {
					have.Display = x.Display
				}
			}
			sections[j].Symbols = kept
		}
	}
	return merged
}

// verifyRevision compares every item of the old and the new state.
func verifyRevision(old, now State, merged int) error {
	if old.ActiveWatchlist != now.ActiveWatchlist || old.ActiveLayout != now.ActiveLayout {
		return errors.New("what is open differs")
	}
	if len(old.Prefs) != len(now.Prefs) {
		return errors.New("preferences differ")
	}
	for k, v := range old.Prefs {
		if !sameJSON(v, now.Prefs[k]) {
			return errors.New("preferences differ")
		}
	}
	if len(old.Watchlists) != len(now.Watchlists) {
		return errors.New("number of watchlists differs")
	}
	gone := 0
	for i, was := range old.Watchlists {
		is := now.Watchlists[i]
		if was.ID != is.ID || was.Name != is.Name || len(was.Sections) != len(is.Sections) {
			return fmt.Errorf("watchlist %d differs", i)
		}
		seen := map[string]bool{}
		for j, sec := range was.Sections {
			var want, have []string
			for _, x := range sec.Symbols {
				if seen[x.Symbol] {
					gone++
					continue
				}
				seen[x.Symbol] = true
				want = append(want, x.Symbol)
			}
			for _, x := range is.Sections[j].Symbols {
				have = append(have, x.Symbol)
			}
			if sec.Name != is.Sections[j].Name || !slices.Equal(want, have) {
				return fmt.Errorf("watchlist %d, section %d differs", i, j)
			}
		}
	}
	if gone != merged {
		return errors.New("number of symbols differs")
	}
	return nil
}
