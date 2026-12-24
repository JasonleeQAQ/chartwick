package docs

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Documents of these kinds are typed by hand over years. A deleted one is kept
// for a while in <data>/docs-deleted/<kind>/, outside of the lists, the room
// of the store and the backups.
var keepsDeleted = map[string]bool{"portfolio": true}

const (
	deletedFor       = 30 * 24 * time.Hour
	mostDeleted      = 50
	mostDeletedBytes = 40 << 20
)

// Deleted is a document that can be brought back.
type Deleted struct {
	Key  string `json:"key"` // names it to Restore
	ID   string `json:"id"`
	Name string `json:"name"`
	At   int64  `json:"at"` // when it was deleted, Unix seconds
	Size int64  `json:"size"`
}

func (s *Store) deletedDir(kind string) string { return filepath.Join(s.dir+"-deleted", kind) }

// deletedFile is the name of one: that of the document with the time.
func deletedFile(id string, at int64) string {
	return strings.TrimSuffix(fileName(id), ".json") + "." + strconv.FormatInt(at, 10) + ".json"
}

func ofDeletedFile(name string) (d Deleted, ok bool) {
	d.Key = strings.TrimSuffix(name, ".json")
	base, at, found := strings.Cut(d.Key, ".")
	if !found || d.Key == name {
		return d, false
	}
	var err error
	if d.At, err = strconv.ParseInt(at, 10, 64); err != nil || strconv.FormatInt(d.At, 10) != at {
		return d, false
	}
	d.ID, ok = idOfFile(base + ".json")
	return d, ok
}

// setAside moves a document that is deleted to where it can be brought back
// from.
func (s *Store) setAside(kind, id string) error {
	if err := os.MkdirAll(s.deletedDir(kind), 0o700); err != nil {
		return err
	}
	at := s.now().Unix()
	for { // the same one twice in a second
		to := filepath.Join(s.deletedDir(kind), deletedFile(id, at))
		if _, err := os.Lstat(to); err == nil {
			at++
			continue
		}
		return os.Rename(s.path(kind, id), to)
	}
}

// aside are those of a kind, the newest first, after the ones that are too
// old or too many are gone. A file of another name is left alone.
func (s *Store) aside(kind string) ([]Deleted, error) {
	ents, err := os.ReadDir(s.deletedDir(kind))
	if err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	list := []Deleted{}
	for _, ent := range ents {
		d, ok := ofDeletedFile(ent.Name())
		info, err := ent.Info()
		if !ok || err != nil || !info.Mode().IsRegular() {
			continue
		}
		d.Size = info.Size()
		list = append(list, d)
	}
	slices.SortFunc(list, func(a, b Deleted) int { return cmp.Or(cmp.Compare(b.At, a.At), strings.Compare(a.Key, b.Key)) })
	oldest, room, keep := s.now().Add(-deletedFor).Unix(), int64(mostDeletedBytes), list[:0]
	for i, d := range list {
		if room -= d.Size; i >= mostDeleted || d.At < oldest || room < 0 {
			if err := os.Remove(filepath.Join(s.deletedDir(kind), d.Key+".json")); err != nil {
				log.Printf("docs: a deleted %s stays: %v", kind, err)
			}
			continue
		}
		keep = append(keep, d)
	}
	return keep, nil
}

// Deleted lists the documents of kind that can be brought back, the newest
// first.
func (s *Store) Deleted(kind string) ([]Deleted, error) {
	if !keepsDeleted[kind] {
		return nil, ErrKind
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	list, err := s.aside(kind)
	if err != nil {
		return nil, fmt.Errorf("deleted documents: %w", err)
	}
	for i, d := range list {
		var named struct {
			Name string `json:"name"`
		}
		if doc, err := readFile(filepath.Join(s.deletedDir(kind), d.Key+".json"), d.ID); err == nil && json.Unmarshal(doc.Data, &named) == nil {
			list[i].Name = named.Name
		}
	}
	return list, nil
}

// Restore brings one back under the id it had. ErrConflict when there is one
// of that id again.
func (s *Store) Restore(kind, k string) (Doc, error) {
	if !keepsDeleted[kind] {
		return Doc{}, ErrKind
	}
	d, ok := ofDeletedFile(k + ".json")
	if !ok || d.Key != k {
		return Doc{}, ErrID
	}
	file := filepath.Join(s.deletedDir(kind), filepath.Base(k)+".json")
	old, err := readFile(file, d.ID)
	if errors.Is(err, os.ErrNotExist) {
		return Doc{}, ErrNotFound
	}
	if err != nil {
		return Doc{}, fmt.Errorf("read deleted document: %w", err)
	}
	// After a start nothing else knows which revisions the tabs have had.
	s.mu.Lock()
	s.gone[key{kind, d.ID}] = max(s.gone[key{kind, d.ID}], old.Rev+1)
	s.mu.Unlock()
	doc, err := s.Put(kind, d.ID, 0, old.Data)
	if err != nil {
		return Doc{}, err
	}
	if err := os.Remove(file); err != nil && !os.IsNotExist(err) {
		log.Printf("docs: a restored %s stays among the deleted: %v", kind, err)
	}
	return doc, nil
}
