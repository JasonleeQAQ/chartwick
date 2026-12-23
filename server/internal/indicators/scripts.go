package indicators

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"candle/pine"

	"chartwick/internal/fsutil"
)

const (
	MaxUserScripts = 200
	MaxSourceBytes = 256 * 1024
	MaxNameLength  = 100
	MaxAllSources  = 16 << 20 // of all scripts together
)

var (
	ErrScriptNotFound = errors.New("script not found")
	ErrInvalidScript  = errors.New("invalid script")
	ErrTooManyScripts = errors.New("maximum number of user scripts reached")
	ErrTooMuchSource  = fmt.Errorf("%w: all scripts together may have %d MB", ErrInvalidScript, MaxAllSources>>20)
)

// UserScript is a user-authored Pine script persisted under data/scripts/.
type UserScript struct {
	ID           string       `json:"id"`
	Name         string       `json:"name"`
	Source       string       `json:"source"`
	Pane         string       `json:"pane"` // "overlay" | "separate"
	Inputs       []InputSpec  `json:"inputs"`
	CompileError *ScriptError `json:"compileError,omitempty"`
	UpdatedAt    int64        `json:"updatedAt"`
	// Version counts the sources saved under this id, from 1; it is the N of
	// import user/Name/N. Kind is "indicator", "strategy" or "library", and
	// "" for one that does not compile.
	Version int    `json:"version"`
	Kind    string `json:"kind,omitempty"`

	imports bool
	library string // the title it has as one
	scan    bool
}

type storedScript struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Source    string `json:"source"`
	UpdatedAt int64  `json:"updatedAt"`
	Version   int    `json:"version,omitempty"` // 0 in files from before versions: the first
}

// ScriptStore manages user Pine scripts on disk under data/scripts/.
type ScriptStore struct {
	dir string

	mu      sync.RWMutex
	scripts map[string]*UserScript
	gen     int64                      // goes up with every change
	past    map[string][]ScriptVersion // the history without a directory: tests

	headMu sync.Mutex
	heads  map[string]map[int]ScriptVersion // the history as listed, by script and version
}

// OpenScriptStore loads existing user scripts from dataDir/scripts.
func OpenScriptStore(dataDir string) (*ScriptStore, error) {
	st := &ScriptStore{scripts: map[string]*UserScript{}, past: map[string][]ScriptVersion{}, heads: map[string]map[int]ScriptVersion{}}
	if dataDir == "" {
		return st, nil
	}
	st.dir = filepath.Join(dataDir, "scripts")
	if err := os.MkdirAll(st.dir, 0o700); err != nil {
		return nil, fmt.Errorf("scripts mkdir: %w", err)
	}
	entries, err := os.ReadDir(st.dir)
	if err != nil {
		return nil, fmt.Errorf("read scripts dir: %w", err)
	}
	for _, ent := range entries {
		if ent.IsDir() || !strings.HasSuffix(ent.Name(), ".json") {
			continue
		}
		data, err := os.ReadFile(filepath.Join(st.dir, ent.Name()))
		if err != nil {
			continue
		}
		var raw storedScript
		if json.Unmarshal(data, &raw) != nil || raw.ID == "" {
			continue
		}
		st.scripts[raw.ID] = &UserScript{ID: raw.ID, Name: raw.Name, Source: raw.Source, UpdatedAt: raw.UpdatedAt, Version: max(raw.Version, 1), library: libraryName(raw.Source)}
	}
	// Compiled once all are there, as they may import one another.
	for id, us := range st.scripts {
		st.scripts[id] = st.build(us)
	}
	return st, nil
}

// List returns all user scripts sorted newest-first.
func (s *ScriptStore) List() []UserScript {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]UserScript, 0, len(s.scripts))
	for _, sc := range s.scripts {
		out = append(out, cloneUserScript(sc))
	}
	slices.SortFunc(out, func(a, b UserScript) int {
		if a.UpdatedAt != b.UpdatedAt {
			if a.UpdatedAt > b.UpdatedAt {
				return -1
			}
			return 1
		}
		return strings.Compare(a.ID, b.ID)
	})
	return out
}

// Get fetches one user script by id (accepts with or without "user:" prefix).
func (s *ScriptStore) Get(id string) (UserScript, bool) {
	norm := normalizeUserID(id)
	if norm == "" {
		return UserScript{}, false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	sc, ok := s.scripts[norm]
	if !ok {
		return UserScript{}, false
	}
	return cloneUserScript(sc), true
}

// Create stores a new user script and returns it.
func (s *ScriptStore) Create(name, source string) (UserScript, error) {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > MaxNameLength {
		return UserScript{}, fmt.Errorf("%w: name must be 1..%d chars", ErrInvalidScript, MaxNameLength)
	}
	if len(source) == 0 || len(source) > MaxSourceBytes {
		return UserScript{}, fmt.Errorf("%w: source must be 1..%d bytes", ErrInvalidScript, MaxSourceBytes)
	}

	// Compile outside s.mu so readers are never blocked by Pine compilation.
	compiled := s.build(&UserScript{Name: name, Source: source, UpdatedAt: time.Now().Unix(), Version: 1})

	s.mu.Lock()
	if len(s.scripts) >= MaxUserScripts {
		s.mu.Unlock()
		return UserScript{}, ErrTooManyScripts
	}
	if !s.roomLocked("", source) {
		s.mu.Unlock()
		return UserScript{}, ErrTooMuchSource
	}
	compiled.ID = s.newIDLocked(name)
	err := errors.Join(s.keepLocked(compiled), s.saveLocked(compiled))
	if err == nil {
		s.scripts[compiled.ID] = compiled
		s.gen++
	}
	s.mu.Unlock()
	if err != nil {
		return UserScript{}, err
	}
	s.rebuildImporters(compiled.ID)
	return cloneUserScript(compiled), nil
}

// Update modifies an existing user script.
func (s *ScriptStore) Update(id, name, source string) (UserScript, error) {
	norm := normalizeUserID(id)
	if norm == "" {
		return UserScript{}, ErrScriptNotFound
	}
	name = strings.TrimSpace(name)
	if name == "" || len(name) > MaxNameLength {
		return UserScript{}, fmt.Errorf("%w: name must be 1..%d chars", ErrInvalidScript, MaxNameLength)
	}
	if len(source) == 0 || len(source) > MaxSourceBytes {
		return UserScript{}, fmt.Errorf("%w: source must be 1..%d bytes", ErrInvalidScript, MaxSourceBytes)
	}

	// Compile outside s.mu so readers are never blocked by Pine compilation.
	us := s.build(&UserScript{ID: norm, Name: name, Source: source, UpdatedAt: time.Now().Unix()})

	s.mu.Lock()
	was, ok := s.scripts[norm]
	if !ok {
		s.mu.Unlock()
		return UserScript{}, ErrScriptNotFound
	}
	if !s.roomLocked(norm, source) {
		s.mu.Unlock()
		return UserScript{}, ErrTooMuchSource
	}
	us.Version = was.Version
	var err error
	if was.Source != source {
		us.Version++
		err = errors.Join(s.keepLocked(was), s.keepLocked(us))
	}
	if err == nil {
		err = s.saveLocked(us)
	}
	if err == nil {
		s.scripts[norm] = us
		s.gen++
	}
	s.mu.Unlock()
	if err != nil {
		return UserScript{}, err
	}
	s.rebuildImporters(norm)
	return cloneUserScript(us), nil
}

// roomLocked is whether the script id may have source. One that does not grow
// always may.
func (s *ScriptStore) roomLocked(id, source string) bool {
	was := 0
	if us := s.scripts[id]; us != nil {
		was = len(us.Source)
	}
	return len(source) <= was || s.sizeLocked()-was+len(source) <= MaxAllSources
}

func (s *ScriptStore) sizeLocked() (n int) {
	for _, us := range s.scripts {
		n += len(us.Source)
	}
	return n
}

// Size is how many bytes the sources have together.
func (s *ScriptStore) Size() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.sizeLocked()
}

// Delete removes a user script.
func (s *ScriptStore) Delete(id string) error {
	norm := normalizeUserID(id)
	if norm == "" {
		return ErrScriptNotFound
	}
	s.mu.Lock()
	if _, ok := s.scripts[norm]; !ok {
		s.mu.Unlock()
		return ErrScriptNotFound
	}
	if s.dir != "" {
		err := os.Remove(s.filePath(norm))
		if err != nil && !os.IsNotExist(err) {
			s.mu.Unlock()
			return err
		}
	}
	s.forgetLocked(norm)
	delete(s.scripts, norm)
	s.gen++
	s.mu.Unlock()
	s.rebuildImporters(norm)
	return nil
}

// IndicatorInfos converts user scripts into IndicatorInfo catalog rows.
func (s *ScriptStore) IndicatorInfos() []IndicatorInfo {
	list := s.List()
	out := make([]IndicatorInfo, 0, len(list))
	for _, sc := range list {
		var errMsg, errZh string
		if sc.CompileError != nil {
			errMsg, errZh = sc.CompileError.Message, sc.CompileError.Zh
		}
		out = append(out, IndicatorInfo{
			ID:        sc.ID,
			Name:      sc.Name,
			Short:     sc.Name,
			Category:  "User Scripts",
			Kind:      "user",
			Pane:      sc.Pane,
			Inputs:    sc.Inputs,
			UpdatedAt: sc.UpdatedAt,
			Error:     errMsg,
			ErrorZh:   errZh,
			Scan:      sc.scan,
		})
	}
	return out
}

func (s *ScriptStore) saveLocked(us *UserScript) error {
	if s.dir == "" {
		return nil
	}
	raw := storedScript{
		ID:        us.ID,
		Name:      us.Name,
		Source:    us.Source,
		UpdatedAt: us.UpdatedAt,
		Version:   us.Version,
	}
	data, err := json.MarshalIndent(raw, "", "  ")
	if err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(s.filePath(us.ID), data)
}

func (s *ScriptStore) filePath(normID string) string {
	slug := strings.TrimPrefix(normID, "user:")
	return filepath.Join(s.dir, slug+".json")
}

func (s *ScriptStore) newIDLocked(name string) string {
	slug := slugify(name)
	if slug == "" {
		slug = "script"
	}
	if len(slug) > 32 {
		slug = slug[:32]
	}
	for range 16 {
		var b [4]byte
		_, _ = rand.Read(b[:])
		id := "user:" + slug + "-" + hex.EncodeToString(b[:])
		if _, exists := s.scripts[id]; !exists {
			return id
		}
	}
	return fmt.Sprintf("user:%s-%d", slug, time.Now().UnixNano())
}

// build is us with what compiling its source tells.
func (s *ScriptStore) build(us *UserScript) *UserScript {
	out := *us
	out.Pane, out.Kind, out.Inputs, out.CompileError, out.imports, out.scan = "overlay", "", []InputSpec{}, nil, false, false
	out.library = libraryName(us.Source)
	sc, err := compile(us.Source, func(user, name string, version int) (string, error) {
		out.imports = true
		return s.Resolve(user, name, version)
	})
	if err != nil {
		out.CompileError = toCompileError(err)
		return &out
	}
	if !sc.Overlay {
		out.Pane = "separate"
	}
	out.Kind, out.scan = scriptKind(sc), scannable(sc)
	out.Inputs = extractInputSpecs(sc, nil, nil)
	return &out
}

func scriptKind(s *pine.Script) string {
	switch {
	case s.IsLibrary:
		return "library"
	case s.IsStrategy:
		return "strategy"
	}
	return "indicator"
}

// rebuildImporters compiles again the scripts that import others, after id
// changed: what they import may be there now, or no longer.
func (s *ScriptStore) rebuildImporters(id string) {
	s.mu.RLock()
	var stale []*UserScript
	for _, us := range s.scripts {
		if us.imports && us.ID != id {
			stale = append(stale, us)
		}
	}
	s.mu.RUnlock()
	for _, us := range stale {
		built := s.build(us)
		s.mu.Lock()
		if s.scripts[us.ID] == us {
			s.scripts[us.ID] = built
		}
		s.mu.Unlock()
	}
}

func cloneUserScript(sc *UserScript) UserScript {
	out := *sc
	out.Inputs = slices.Clone(sc.Inputs)
	if sc.CompileError != nil {
		ce := *sc.CompileError
		out.CompileError = &ce
	}
	return out
}

func normalizeUserID(id string) string {
	id = strings.TrimSpace(id)
	id = strings.TrimPrefix(id, "user:")
	if id == "" || len(id) > 64 {
		return ""
	}
	for i := range len(id) {
		c := id[i]
		ok := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_'
		if !ok {
			return ""
		}
	}
	return "user:" + id
}

func slugify(s string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(s) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			prevDash = false
		} else if !prevDash && b.Len() > 0 {
			b.WriteByte('-')
			prevDash = true
		}
	}
	return strings.Trim(b.String(), "-")
}
