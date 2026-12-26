// Package state persists what every tab shares: watchlists, preferences and
// which layout is open, in data/state.json. Layouts themselves are documents
// (package docs). On first start it seeds the default watchlist from
// seed/watchlist.txt and seed/symbol_map.json; a version 1 file is
// migrated once (see migrate.go), a version 2 file of the release before is
// taken over by revise.go.
package state

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"maps"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"chartwick/internal/docs"
	"chartwick/internal/fsutil"
	"chartwick/internal/provider"
	"chartwick/internal/symexpr"
)

const (
	CurrentVersion          = 2
	MaxWatchlists           = 50
	MaxSectionsPerWatchlist = 100
	MaxSymbolsPerList       = 1000
	MaxTotalSymbols         = 10000
	MaxNameLen              = 80 // characters
	MaxIDLen                = 64
	MaxPrefsBytes           = 256 << 10

	// DefaultLayout is the id of the layout a first start or the migration
	// opens.
	DefaultLayout = "default"
	kindLayout    = "layout"
)

// ErrVersion is a Put of another version's state: a tab still running an old
// front end.
var ErrVersion = errors.New("state version not supported, reload the page")

// ErrStale is a save based on a state that has been replaced since.
var ErrStale = errors.New("the state has changed since")

// ErrNotWritten is a good state that did not get to the disk.
var ErrNotWritten = errors.New("the state could not be written")

// Tagged is a state with the tag that names it, as clients get it.
type Tagged struct {
	State
	Tag string `json:"tag"`
}

// State is the persisted user state served by GET/PUT /api/state.
type State struct {
	Version         int         `json:"version"`
	ActiveWatchlist string      `json:"activeWatchlist"`
	Watchlists      []Watchlist `json:"watchlists"`
	Prefs           Prefs       `json:"prefs"`              // the front end's own
	ActiveLayout    string      `json:"activeLayout"`       // id of a "layout" document
	Revision        int         `json:"revision,omitempty"` // see CurrentRevision
}

// Prefs are free-form values by key.
type Prefs map[string]json.RawMessage

// Watchlist is a named list of sections.
type Watchlist struct {
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	Sections []Section `json:"sections"`
}

// Section groups symbols inside a watchlist.
type Section struct {
	Name      string        `json:"name"` // "" for symbols above the first heading
	Symbols   []WatchSymbol `json:"symbols"`
	Collapsed bool          `json:"collapsed,omitempty"`
}

// WatchSymbol is one entry in a watchlist section.
type WatchSymbol struct {
	Symbol  string `json:"symbol"`            // OpenBar ID: "US:SPY", "TVC:SPX"
	Display string `json:"display,omitempty"` // Short display label: "SPY", "SPX"
}

// Config configures a Store.
type Config struct {
	DataDir string
	SeedDir string
	SeedFS  fs.FS // used where SeedDir has no file
	// OwnList is a watchlist.txt that goes before those, nil for none. Problem is
	// told what is wrong with it.
	OwnList []byte
	Problem func(error)
	Mapper  *provider.Mapper
	Docs    *docs.Store
}

// Store holds and persists State.
type Store struct {
	path   string
	mapper *provider.Mapper

	mu    sync.RWMutex
	state State
	epoch string // of this process: tags of an earlier one name no state
	saves uint64
}

// Open loads data/state.json, migrating an older version, or seeds it on
// first start. A file it cannot read is an error and stays as it is.
func Open(cfg Config) (*Store, error) {
	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return nil, fmt.Errorf("state mkdir: %w", err)
	}
	st := &Store{path: filepath.Join(cfg.DataDir, "state.json"), mapper: cfg.Mapper, epoch: strconv.FormatInt(time.Now().UnixNano(), 36)}
	raw, err := os.ReadFile(st.path)
	switch {
	case os.IsNotExist(err):
		var symbol string
		st.state, symbol = seedState(cfg)
		if err := putLayout(cfg.Docs, DefaultLayout, singleChart("Default", symbol, "1D")); err != nil && !errors.Is(err, docs.ErrConflict) {
			return nil, fmt.Errorf("save first layout: %w", err)
		}
		st.normalize(&st.state)
		st.state.Revision = CurrentRevision
		if err := st.saveLocked(); err != nil {
			return nil, fmt.Errorf("save initial state: %w", err)
		}
		return st, nil
	case err != nil:
		return nil, fmt.Errorf("read state.json: %w", err)
	}

	version, err := versionOf(raw)
	if err != nil {
		return nil, err
	}
	switch {
	case version > CurrentVersion:
		return nil, fmt.Errorf("state.json is version %d, this server knows up to %d", version, CurrentVersion)
	case version < CurrentVersion:
		if st.state, err = migrateV1(st.path, raw, cfg.Mapper, cfg.Docs); err != nil {
			return nil, fmt.Errorf("migrate state.json (left unchanged): %w", err)
		}
		if raw, err = os.ReadFile(st.path); err != nil {
			return nil, fmt.Errorf("read state.json: %w", err)
		}
	default:
		if err := json.Unmarshal(raw, &st.state); err != nil {
			return nil, fmt.Errorf("parse state.json: %w", err)
		}
		st.normalize(&st.state)
	}
	if st.state.Revision < CurrentRevision {
		if err := st.revise(raw); err != nil {
			return nil, fmt.Errorf("take over state.json (left unchanged): %w", err)
		}
	}
	if err := st.ensureLayout(cfg.Docs); err != nil {
		return nil, err
	}
	return st, nil
}

func versionOf(raw []byte) (int, error) {
	var v struct {
		Version json.RawMessage `json:"version"`
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		return 0, fmt.Errorf("parse state.json: %w", err)
	}
	n := 1
	if len(v.Version) > 0 && json.Unmarshal(v.Version, &n) != nil {
		n = 1
	}
	return n, nil
}

// ensureLayout makes sure the active layout exists, opening another one, or a
// new one, where it does not.
func (s *Store) ensureLayout(d *docs.Store) error {
	if d == nil {
		return nil
	}
	list, err := d.List(kindLayout)
	if err != nil {
		return err
	}
	for _, m := range list {
		if m.ID == s.state.ActiveLayout {
			return nil
		}
	}
	id := DefaultLayout
	if len(list) > 0 {
		id = list[0].ID
	} else {
		symbol := firstSymbol(s.state.Watchlists)
		if err := putLayout(d, id, singleChart("Default", symbol, "1D")); err != nil {
			return fmt.Errorf("save first layout: %w", err)
		}
	}
	log.Printf("state: active layout is missing, opening another")
	s.state.ActiveLayout = id
	return s.saveLocked()
}

func putLayout(d *docs.Store, id string, l LayoutDoc) error {
	if d == nil {
		return nil
	}
	b, err := json.Marshal(l)
	if err != nil {
		return err
	}
	_, err = d.Put(kindLayout, id, 0, b)
	return err
}

// Flush persists the current in-memory state atomically to disk.
func (s *Store) Flush() error {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.saveLocked()
}

// Get returns a deep copy of the current state.
func (s *Store) Get() State {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneState(s.state)
}

// Tagged returns a deep copy of the current state with its tag.
func (s *Store) Tagged() Tagged {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.taggedLocked()
}

func (s *Store) taggedLocked() Tagged {
	return Tagged{cloneState(s.state), s.epoch + "-" + strconv.FormatUint(s.saves, 10)}
}

// Put saves a state whatever it is based on.
func (s *Store) Put(in State) (State, error) {
	out, err := s.PutOver(in, "")
	return out.State, err
}

// PutOver validates, normalizes, and persists a new state. Parts left out of
// the request (nil watchlists or prefs, no active layout) keep their value.
// When base is the tag of another state than the one stored, nothing is saved
// and the stored one comes back with ErrStale.
func (s *Store) PutOver(in State, base string) (Tagged, error) {
	if err := checkOwn(in); err != nil {
		return Tagged{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if base != "" && base != s.taggedLocked().Tag {
		return s.taggedLocked(), ErrStale
	}
	return s.putLocked(in)
}

// Change saves what change makes of the present state.
func (s *Store) Change(change func(State) State) (Tagged, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	in := change(cloneState(s.state))
	if err := checkOwn(in); err != nil {
		return Tagged{}, err
	}
	return s.putLocked(in)
}

// Check is whether in could be saved now.
func (s *Store) Check(in State) error {
	if err := checkOwn(in); err != nil {
		return err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return validateWatchlists(in.Watchlists, s.state.Watchlists)
}

// checkOwn checks what of a state does not depend on the one before it.
func checkOwn(in State) error {
	if in.Version != CurrentVersion {
		return ErrVersion
	}
	if len(in.ActiveWatchlist) > MaxIDLen {
		return errors.New("active watchlist id too long")
	}
	if in.ActiveLayout != "" && !docs.ValidID(in.ActiveLayout) {
		return errors.New("invalid active layout id")
	}
	if b, err := json.Marshal(in.Prefs); err != nil {
		return errors.New("invalid prefs")
	} else if len(b) > MaxPrefsBytes {
		return fmt.Errorf("prefs exceed %d bytes", MaxPrefsBytes)
	} else if in.Prefs != nil {
		// On disk every level is indented: deep ones would take gigabytes.
		if err := docs.CheckJSON(b); err != nil {
			return fmt.Errorf("prefs: %w", err)
		}
	}
	return checkFlags(in.Prefs[PrefFlags])
}

func (s *Store) putLocked(in State) (Tagged, error) {
	if err := validateWatchlists(in.Watchlists, s.state.Watchlists); err != nil {
		return Tagged{}, err
	}
	if in.Watchlists == nil {
		in.Watchlists = s.state.Watchlists
	}
	if in.Prefs == nil {
		in.Prefs = s.state.Prefs
	}
	if in.ActiveLayout == "" {
		in.ActiveLayout = s.state.ActiveLayout
	}
	in = cloneState(in)
	s.normalize(&in)
	mergeDuplicates(in.Watchlists)
	in.Revision = CurrentRevision
	prev := s.state
	s.state = in
	if err := s.saveLocked(); err != nil {
		s.state = prev
		return Tagged{}, fmt.Errorf("%w: %w", ErrNotWritten, err)
	}
	s.saves++
	return s.taggedLocked(), nil
}

// validateWatchlists checks lists against the limits. What is over one already
// in the lists stored now may stay, so that nobody is locked out of changing
// anything else, but it may not grow.
func validateWatchlists(lists, stored []Watchlist) error {
	if len(lists) > MaxWatchlists {
		return errors.New("too many watchlists")
	}
	had, hadTotal := map[string]int{}, 0
	for _, wl := range stored {
		had[wl.ID] = wl.count()
		hadTotal += had[wl.ID]
	}
	seen := map[string]bool{}
	total := 0
	for _, wl := range lists {
		if len(wl.ID) > MaxIDLen {
			return errors.New("watchlist id too long")
		}
		if strings.HasPrefix(wl.ID, flagList) {
			return errors.New("reserved watchlist id")
		}
		if wl.ID != "" && seen[wl.ID] {
			return fmt.Errorf("duplicate watchlist id %q", wl.ID)
		}
		seen[wl.ID] = true
		if nameTooLong(wl.Name) {
			return errors.New("watchlist name too long")
		}
		if len(wl.Sections) > MaxSectionsPerWatchlist {
			return errors.New("too many sections in watchlist")
		}
		n := wl.count()
		if n > max(MaxSymbolsPerList, had[wl.ID]) {
			return fmt.Errorf("more than %d symbols in a watchlist", MaxSymbolsPerList)
		}
		if total += n; total > max(MaxTotalSymbols, hadTotal) {
			return errors.New("too many total symbols across watchlists")
		}
		for _, sec := range wl.Sections {
			if nameTooLong(sec.Name) {
				return errors.New("section name too long")
			}
			for _, sym := range sec.Symbols {
				if !provider.ValidSymbol(sym.Symbol) {
					return fmt.Errorf("invalid symbol %q", sym.Symbol)
				}
				if len(sym.Display) > symexpr.MaxLen {
					return errors.New("symbol display label too long")
				}
			}
		}
	}
	return nil
}

// nameTooLong leaves blanks around a name uncounted, but not without end.
func nameTooLong(s string) bool {
	return utf8.RuneCountInString(strings.TrimSpace(s)) > MaxNameLen || len(s) > 8*MaxNameLen
}

func (wl Watchlist) count() (n int) {
	for _, sec := range wl.Sections {
		n += len(sec.Symbols)
	}
	return n
}

func (s *Store) normalize(st *State) {
	st.Version = CurrentVersion
	normalizeWatchlists(&st.Watchlists, &st.ActiveWatchlist, s.mapper)
	if st.Prefs == nil {
		st.Prefs = Prefs{}
	}
	if st.ActiveLayout == "" {
		st.ActiveLayout = DefaultLayout
	}
}

func normalizeWatchlists(lists *[]Watchlist, active *string, mapper *provider.Mapper) {
	if len(*lists) == 0 {
		*lists = []Watchlist{{ID: "default", Name: "Watchlist", Sections: []Section{}}}
	}
	foundActive := false
	for i := range *lists {
		wl := &(*lists)[i]
		if wl.ID == "" {
			wl.ID = fmt.Sprintf("wl-%d", i+1)
		}
		if wl.Name == "" {
			wl.Name = "Watchlist"
		}
		if wl.ID == *active {
			foundActive = true
		}
		if wl.Sections == nil {
			wl.Sections = []Section{}
		}
		for j := range wl.Sections {
			sec := &wl.Sections[j]
			if sec.Symbols == nil {
				sec.Symbols = []WatchSymbol{}
			}
			for k := range sec.Symbols {
				if norm, ok := mapper.Normalize(sec.Symbols[k].Symbol); ok {
					sec.Symbols[k].Symbol = norm
				}
				if sec.Symbols[k].Display == "" {
					sec.Symbols[k].Display = provider.ShortName(sec.Symbols[k].Symbol)
				}
			}
		}
	}
	if !foundActive {
		*active = (*lists)[0].ID
	}
}

func (s *Store) saveLocked() error { return saveState(s.path, s.state) }

func saveState(path string, st State) error {
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(path, data)
}

func cloneState(s State) State {
	out := s
	out.Prefs = maps.Clone(s.Prefs) // the raw values are never written to
	if s.Watchlists == nil {
		return out
	}
	out.Watchlists = make([]Watchlist, len(s.Watchlists))
	for i, wl := range s.Watchlists {
		sections := make([]Section, len(wl.Sections))
		for j, sec := range wl.Sections {
			sec.Symbols = append([]WatchSymbol{}, sec.Symbols...)
			sections[j] = sec
		}
		wl.Sections = sections
		out.Watchlists[i] = wl
	}
	return out
}

func firstSymbol(wls []Watchlist) string {
	for _, wl := range wls {
		for _, sec := range wl.Sections {
			for _, sym := range sec.Symbols {
				if sym.Symbol != "" {
					return sym.Symbol
				}
			}
		}
	}
	return "US:SPY"
}
