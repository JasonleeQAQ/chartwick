package indicators

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"chartwick/internal/fsutil"
)

// MaxScriptVersions is how many versions of a script are kept, the newest.
const MaxScriptVersions = 50

// ErrVersionNotFound is for a version never made, or no longer kept.
var ErrVersionNotFound = errors.New("script version not found")

// ScriptVersion is a source once saved. Its files are never changed, so that
// import user/Name/N always means the same text.
type ScriptVersion struct {
	Version int    `json:"version"`
	Name    string `json:"name"`
	SavedAt int64  `json:"savedAt"`
	Source  string `json:"source,omitempty"` // left out of a list
	Lines   int    `json:"lines"`
}

func versionOf(us *UserScript) ScriptVersion {
	return ScriptVersion{Version: us.Version, Name: us.Name, SavedAt: us.UpdatedAt, Source: us.Source, Lines: strings.Count(us.Source, "\n") + 1}
}

// History is the versions kept of a script, the newest first, without their
// sources.
func (s *ScriptStore) History(id string) ([]ScriptVersion, error) {
	norm := normalizeUserID(id)
	s.mu.RLock()
	defer s.mu.RUnlock()
	us, ok := s.scripts[norm]
	if !ok {
		return nil, ErrScriptNotFound
	}
	now := versionOf(us)
	now.Source = ""
	list := []ScriptVersion{now}
	for _, n := range s.keptLocked(norm) {
		if n == us.Version {
			continue
		}
		if v, ok := s.headLocked(norm, n); ok {
			list = append(list, v)
		}
	}
	slices.SortFunc(list, func(a, b ScriptVersion) int { return b.Version - a.Version })
	return list, nil
}

// headLocked is version n without its source. Its file is read once: it never
// changes.
func (s *ScriptStore) headLocked(normID string, n int) (ScriptVersion, bool) {
	s.headMu.Lock()
	defer s.headMu.Unlock()
	if v, ok := s.heads[normID][n]; ok {
		return v, true
	}
	v, ok := s.versionLocked(normID, n)
	if ok {
		v.Source = ""
		v.Name = strings.Clone(v.Name)
		s.setHead(normID, v)
	}
	return v, ok
}

func (s *ScriptStore) setHead(normID string, v ScriptVersion) {
	if s.heads[normID] == nil {
		s.heads[normID] = map[int]ScriptVersion{}
	}
	s.heads[normID][v.Version] = v
}

// Version is version n of a script, with its source.
func (s *ScriptStore) Version(id string, n int) (ScriptVersion, error) {
	norm := normalizeUserID(id)
	s.mu.RLock()
	defer s.mu.RUnlock()
	us, ok := s.scripts[norm]
	if !ok {
		return ScriptVersion{}, ErrScriptNotFound
	}
	if n == us.Version {
		return versionOf(us), nil
	}
	if v, ok := s.versionLocked(norm, n); ok {
		return v, nil
	}
	return ScriptVersion{}, ErrVersionNotFound
}

// Restore saves version n of a script again, as its newest.
func (s *ScriptStore) Restore(id string, n int) (UserScript, error) {
	v, err := s.Version(id, n)
	if err != nil {
		return UserScript{}, err
	}
	us, ok := s.Get(id)
	if !ok {
		return UserScript{}, ErrScriptNotFound
	}
	return s.Update(id, us.Name, v.Source)
}

var libraryTitle = regexp.MustCompile(`(?m)^library\s*\(\s*(?:title\s*=\s*)?["']([^"'\n]+)["']`)

// libraryName is the title source gives itself as a library, "" for none.
func libraryName(source string) string {
	if m := libraryTitle.FindStringSubmatch(source); m != nil {
		return m[1]
	}
	return ""
}

// Resolve is the source that import user/name/version means: that version of
// the saved library with the title name, or of the script with that name.
// There is one user, so whose it is said to be does not matter.
func (s *ScriptStore) Resolve(_, name string, version int) (string, error) {
	if s == nil {
		return "", errors.New("there are no saved scripts here")
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	var found *UserScript
	exact := false
	for _, us := range s.scripts {
		byTitle := us.library != "" && us.library == name
		if !byTitle && us.Name != name {
			continue
		}
		if found == nil || byTitle && !exact || byTitle == exact && (us.UpdatedAt > found.UpdatedAt || us.UpdatedAt == found.UpdatedAt && us.ID > found.ID) {
			found, exact = us, byTitle
		}
	}
	if found == nil {
		return "", fmt.Errorf("no saved script is a library named %q", name)
	}
	if version == found.Version {
		return found.Source, nil
	}
	if v, ok := s.versionLocked(found.ID, version); ok {
		return v.Source, nil
	}
	if version > found.Version {
		return "", fmt.Errorf("library %q has no version %d yet, the newest is %d", name, version, found.Version)
	}
	return "", fmt.Errorf("version %d of library %q is no longer kept, the newest is %d", version, name, found.Version)
}

func (s *ScriptStore) historyDir(normID string) string {
	return filepath.Join(s.dir, "history", strings.TrimPrefix(normID, "user:"))
}

func (s *ScriptStore) versionLocked(normID string, n int) (ScriptVersion, bool) {
	if s.dir == "" {
		i := slices.IndexFunc(s.past[normID], func(v ScriptVersion) bool { return v.Version == n })
		if i < 0 {
			return ScriptVersion{}, false
		}
		return s.past[normID][i], true
	}
	data, err := os.ReadFile(filepath.Join(s.historyDir(normID), strconv.Itoa(n)+".json"))
	var v ScriptVersion
	if err != nil || json.Unmarshal(data, &v) != nil || v.Version != n {
		return ScriptVersion{}, false
	}
	return v, true
}

// keptLocked is the numbers of the versions kept, the oldest first.
func (s *ScriptStore) keptLocked(normID string) []int {
	var out []int
	if s.dir == "" {
		for _, v := range s.past[normID] {
			out = append(out, v.Version)
		}
		return out
	}
	files, _ := os.ReadDir(s.historyDir(normID))
	for _, f := range files {
		if n, err := strconv.Atoi(strings.TrimSuffix(f.Name(), ".json")); err == nil {
			out = append(out, n)
		}
	}
	slices.Sort(out)
	return out
}

// keepLocked writes us to the history, unless its version is there, and lets
// go of the oldest beyond MaxScriptVersions.
func (s *ScriptStore) keepLocked(us *UserScript) error {
	kept := s.keptLocked(us.ID)
	if slices.Contains(kept, us.Version) {
		return nil
	}
	v := versionOf(us)
	if s.dir == "" {
		s.past[us.ID] = append(s.past[us.ID], v)
		s.past[us.ID] = s.past[us.ID][max(len(s.past[us.ID])-MaxScriptVersions, 0):]
		return nil
	}
	dir := s.historyDir(us.ID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	if err := fsutil.WriteFileAtomic(filepath.Join(dir, strconv.Itoa(v.Version)+".json"), data); err != nil {
		return err
	}
	kept = append(kept, v.Version)
	s.headMu.Lock()
	defer s.headMu.Unlock()
	v.Source = ""
	s.setHead(us.ID, v)
	for _, n := range kept[:max(len(kept)-MaxScriptVersions, 0)] {
		delete(s.heads[us.ID], n)
		_ = os.Remove(filepath.Join(dir, strconv.Itoa(n)+".json"))
	}
	return nil
}

func (s *ScriptStore) forgetLocked(normID string) {
	delete(s.past, normID)
	s.headMu.Lock()
	delete(s.heads, normID)
	s.headMu.Unlock()
	if s.dir != "" && normID != "" {
		_ = os.RemoveAll(s.historyDir(normID))
	}
}
