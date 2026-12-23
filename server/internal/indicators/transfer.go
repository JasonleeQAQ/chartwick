package indicators

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// SavedScript is a user script in a backup file.
type SavedScript struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Source    string `json:"source"`
	Version   int    `json:"version"`
	UpdatedAt int64  `json:"updatedAt,omitempty"`
	// Past are the older versions that other scripts import.
	Past []ScriptVersion `json:"past,omitempty"`
}

// maxScriptVersion bounds the numbers a file may give a version.
const maxScriptVersion = 1_000_000

var importLine = regexp.MustCompile(`(?m)^\s*import\s+[\w.-]+/([^/\s]+)/(\d+)`)

// Save returns all scripts for a backup, by id.
func (s *ScriptStore) Save() []SavedScript {
	s.mu.RLock()
	defer s.mu.RUnlock()
	wanted := map[string][]int{} // by name or title
	for _, us := range s.scripts {
		for _, m := range importLine.FindAllStringSubmatch(us.Source, -1) {
			if n, err := strconv.Atoi(m[2]); err == nil && !slices.Contains(wanted[m[1]], n) {
				wanted[m[1]] = append(wanted[m[1]], n)
			}
		}
	}
	out := make([]SavedScript, 0, len(s.scripts))
	for _, us := range s.scripts {
		x := SavedScript{ID: us.ID, Name: us.Name, Source: us.Source, Version: us.Version, UpdatedAt: us.UpdatedAt}
		names := []string{us.Name}
		if us.library != "" && us.library != us.Name {
			names = append(names, us.library)
		}
		for _, name := range names {
			for _, n := range wanted[name] {
				if n == us.Version || slices.ContainsFunc(x.Past, func(v ScriptVersion) bool { return v.Version == n }) {
					continue
				}
				if v, ok := s.versionLocked(us.ID, n); ok {
					x.Past = append(x.Past, v)
				}
			}
		}
		slices.SortFunc(x.Past, func(a, b ScriptVersion) int { return a.Version - b.Version })
		out = append(out, x)
	}
	slices.SortFunc(out, func(a, b SavedScript) int { return strings.Compare(a.ID, b.ID) })
	return out
}

// CheckSaved is whether x could be put back, and whether there is a script
// with its id now, and one just like it.
func (s *ScriptStore) CheckSaved(x SavedScript) (exists, same bool, err error) {
	if normalizeUserID(x.ID) != x.ID {
		return false, false, fmt.Errorf("%w: invalid id", ErrInvalidScript)
	}
	texts := []ScriptVersion{{Version: x.Version, Name: x.Name, Source: x.Source}}
	texts = append(texts, x.Past...)
	if len(x.Past) > MaxScriptVersions {
		return false, false, fmt.Errorf("%w: too many versions", ErrInvalidScript)
	}
	for i, v := range texts {
		if name := strings.TrimSpace(v.Name); name == "" || len(name) > MaxNameLength {
			return false, false, fmt.Errorf("%w: name must be 1..%d chars", ErrInvalidScript, MaxNameLength)
		}
		if len(v.Source) == 0 || len(v.Source) > MaxSourceBytes {
			return false, false, fmt.Errorf("%w: source must be 1..%d bytes", ErrInvalidScript, MaxSourceBytes)
		}
		if (v.Version < 1 && i > 0) || v.Version < 0 || v.Version > maxScriptVersion {
			return false, false, fmt.Errorf("%w: invalid version", ErrInvalidScript)
		}
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	us, ok := s.scripts[x.ID]
	return ok, ok && us.Name == strings.TrimSpace(x.Name) && us.Source == x.Source, nil
}

// PutBack stores x under its id. Where there is a script with that id, x
// becomes its newest version; the others stay in its history.
func (s *ScriptStore) PutBack(x SavedScript) error {
	exists, same, err := s.CheckSaved(x)
	if err != nil {
		return err
	}
	if same {
		return s.keepPast(x)
	}
	if exists {
		if err := s.keepPast(x); err != nil {
			return err
		}
		_, err = s.Update(x.ID, x.Name, x.Source)
		return err
	}
	us := s.build(&UserScript{ID: x.ID, Name: strings.TrimSpace(x.Name), Source: x.Source, UpdatedAt: time.Now().Unix(), Version: max(x.Version, 1)})
	s.mu.Lock()
	if len(s.scripts) >= MaxUserScripts {
		s.mu.Unlock()
		return ErrTooManyScripts
	}
	if !s.roomLocked(x.ID, x.Source) {
		s.mu.Unlock()
		return ErrTooMuchSource
	}
	if err = errors.Join(s.keepLocked(us), s.saveLocked(us)); err == nil {
		s.scripts[x.ID] = us
		s.gen++
	}
	s.mu.Unlock()
	if err != nil {
		return err
	}
	if err := s.keepPast(x); err != nil {
		return err
	}
	s.rebuildImporters(x.ID)
	return nil
}

// keepPast adds the older versions of x to the history. A version that is
// there stays: its text is never changed.
func (s *ScriptStore) keepPast(x SavedScript) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	us, ok := s.scripts[x.ID]
	if !ok {
		return nil
	}
	for _, v := range x.Past {
		if v.Version >= us.Version {
			continue
		}
		if err := s.keepLocked(&UserScript{ID: x.ID, Name: strings.TrimSpace(v.Name), Source: v.Source, UpdatedAt: v.SavedAt, Version: v.Version}); err != nil {
			return err
		}
	}
	return nil
}
