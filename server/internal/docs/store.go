// Package docs is the server's document store: small JSON documents the
// front end owns (layouts, drawings, templates, notes, …), one file each in
// <data>/docs/<kind>/, with a revision number that catches lost updates.
package docs

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"chartwick/internal/fsutil"
)

// Limit is what one kind may hold.
type Limit struct {
	MaxBytes int // of one document's compacted data
	MaxCount int
}

// Envelope is the room a PUT body gets around its data.
const Envelope = 16 * 1024

// Kinds are the kinds of documents there are. A drawings document and its
// envelope together stay under the front proxy's 2,000,000 byte body limit.
var Kinds = map[string]Limit{
	"layout":             {512 << 10, 200},
	"drawings":           {2_000_000 - Envelope, 2000},
	"drawing_template":   {64 << 10, 500},
	"indicator_template": {64 << 10, 500},
	"chart_template":     {64 << 10, 500},
	"note":               {64 << 10, 2000},
	"screener":           {64 << 10, 200},
	"newsflow":           {16 << 10, 100},
	// What a new alert begins with, under a name.
	"alert_preset": {16 << 10, 100},
	"misc":         {256 << 10, 200},
	// The transactions of a portfolio, 10,000 at most.
	"portfolio": {2_000_000 - Envelope, 100},
}

// DefaultMaxTotal caps all documents together.
const DefaultMaxTotal = 200 << 20

var (
	ErrKind     = errors.New("unknown document kind")
	ErrID       = errors.New("invalid document id")
	ErrNotFound = errors.New("document not found")
	ErrConflict = errors.New("document changed since it was read")
	ErrTooLarge = errors.New("document too large")
	ErrTooMany  = errors.New("too many documents of this kind")
	ErrFull     = errors.New("document store is full")
	ErrInvalid  = errors.New("invalid document")
)

// Meta is a document without its data.
type Meta struct {
	ID        string `json:"id"`
	Rev       int64  `json:"rev"`
	UpdatedAt int64  `json:"updatedAt"` // Unix seconds
	Size      int    `json:"size,omitempty"`
}

// Doc is a document as it is stored and served.
type Doc struct {
	ID        string          `json:"id"`
	Rev       int64           `json:"rev"`
	UpdatedAt int64           `json:"updatedAt"`
	Data      json.RawMessage `json:"data"`
}

// encode is d as JSON with its data byte for byte (json.Marshal would escape
// HTML characters in it and change its size).
func (d Doc) encode() []byte {
	head, _ := json.Marshal(Meta{ID: d.ID, Rev: d.Rev, UpdatedAt: d.UpdatedAt})
	b := make([]byte, 0, len(head)+len(d.Data)+10)
	b = append(b, head[:len(head)-1]...)
	b = append(b, `,"data":`...)
	b = append(b, d.Data...)
	return append(b, '}')
}

type key struct{ kind, id string }

// Store keeps an index of all documents in memory and their data on disk.
type Store struct {
	dir      string
	maxTotal int64
	now      func() time.Time

	mu    sync.RWMutex
	index map[string]map[string]Meta // kind → id
	total int64
	// gone remembers the last revision of deleted documents, so one made
	// again under the same id does not repeat a revision a tab still holds.
	gone map[key]int64
	// floor is the highest of those that gone had no room for any more.
	floor int64
}

// Config configures a Store.
type Config struct {
	MaxTotal int64
	Now      func() time.Time
}

// Open reads the index of dataDir/docs. A file that cannot be read is set
// aside as *.corrupt, never deleted.
func Open(dataDir string, cfg Config) (*Store, error) {
	s := &Store{
		dir:      filepath.Join(dataDir, "docs"),
		maxTotal: cfg.MaxTotal,
		now:      cfg.Now,
		index:    map[string]map[string]Meta{},
		gone:     map[key]int64{},
	}
	if s.maxTotal <= 0 {
		s.maxTotal = DefaultMaxTotal
	}
	if s.now == nil {
		s.now = time.Now
	}
	for kind := range Kinds {
		s.index[kind] = map[string]Meta{}
		dir := filepath.Join(s.dir, kind)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, fmt.Errorf("docs mkdir: %w", err)
		}
		ents, err := os.ReadDir(dir)
		if err != nil {
			return nil, fmt.Errorf("docs read dir: %w", err)
		}
		for _, ent := range ents {
			id, ok := idOfFile(ent.Name())
			if !ok || ent.IsDir() {
				continue
			}
			d, err := readFile(filepath.Join(dir, ent.Name()), id)
			if err != nil {
				log.Printf("docs: setting aside unreadable %s document: %v", kind, err)
				p := filepath.Join(dir, ent.Name())
				_ = os.Rename(p, fmt.Sprintf("%s.corrupt-%d", p, s.now().Unix()))
				continue
			}
			m := metaOf(d)
			s.index[kind][id] = m
			s.total += int64(m.Size)
		}
	}
	for kind := range keepsDeleted {
		if _, err := s.aside(kind); err != nil { // those whose time is over go
			log.Printf("docs: deleted %s: %v", kind, err)
		}
	}
	return s, nil
}

func metaOf(d Doc) Meta {
	return Meta{ID: d.ID, Rev: d.Rev, UpdatedAt: d.UpdatedAt, Size: len(d.Data)}
}

func readFile(path, id string) (Doc, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return Doc{}, err
	}
	var d Doc
	if err := json.Unmarshal(b, &d); err != nil {
		return Doc{}, fmt.Errorf("parse: %w", err)
	}
	if d.ID != id || d.Rev <= 0 || len(d.Data) == 0 {
		return Doc{}, errors.New("not a document of this name")
	}
	return d, nil
}

func (s *Store) path(kind, id string) string { return filepath.Join(s.dir, kind, fileName(id)) }

func check(kind, id string) (Limit, error) {
	lim, ok := Kinds[kind]
	if !ok {
		return Limit{}, ErrKind
	}
	if !ValidID(id) {
		return Limit{}, ErrID
	}
	return lim, nil
}

// List returns the metadata of all documents of kind, by id.
func (s *Store) List(kind string) ([]Meta, error) {
	if _, ok := Kinds[kind]; !ok {
		return nil, ErrKind
	}
	s.mu.RLock()
	out := make([]Meta, 0, len(s.index[kind]))
	for _, m := range s.index[kind] {
		out = append(out, m)
	}
	s.mu.RUnlock()
	slices.SortFunc(out, func(a, b Meta) int { return strings.Compare(a.ID, b.ID) })
	return out, nil
}

// Get returns one document.
func (s *Store) Get(kind, id string) (Doc, error) {
	if _, err := check(kind, id); err != nil {
		return Doc{}, err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.getLocked(kind, id)
}

func (s *Store) getLocked(kind, id string) (Doc, error) {
	if _, ok := s.index[kind][id]; !ok {
		return Doc{}, ErrNotFound
	}
	d, err := readFile(s.path(kind, id), id)
	if err != nil {
		return Doc{}, fmt.Errorf("read document: %w", err)
	}
	return d, nil
}

// WriteAll writes all documents of kind as {"docs":[…]} to w, one in memory
// at a time.
func (s *Store) WriteAll(w io.Writer, kind string) error {
	list, err := s.List(kind)
	if err != nil {
		return err
	}
	if _, err := io.WriteString(w, `{"docs":[`); err != nil {
		return err
	}
	first := true
	for _, m := range list {
		d, err := s.Get(kind, m.ID)
		if errors.Is(err, ErrNotFound) {
			continue // deleted meanwhile
		}
		if err != nil {
			log.Printf("docs: list %s: %v", kind, err)
			continue
		}
		if !first {
			if _, err := io.WriteString(w, ","); err != nil {
				return err
			}
		}
		first = false
		if _, err := w.Write(d.encode()); err != nil {
			return err
		}
	}
	_, err = io.WriteString(w, "]}")
	return err
}

// Check is whether data could be stored under kind/id, room aside. It returns
// data as it would be stored.
func Check(kind, id string, data json.RawMessage) (json.RawMessage, error) {
	lim, err := check(kind, id)
	if err != nil {
		return nil, err
	}
	data = bytes.TrimSpace(data)
	if err := CheckJSON(data); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrInvalid, err)
	}
	var buf bytes.Buffer
	if err := json.Compact(&buf, data); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrInvalid, err)
	}
	if buf.Len() > lim.MaxBytes {
		return nil, ErrTooLarge
	}
	return buf.Bytes(), nil
}

// mostGone is how many deleted documents are remembered one by one.
const mostGone = 10_000

// Put stores data under kind/id if rev is the document's current revision (0
// for a new one). With ErrConflict it returns the current document, or a zero
// Doc when there is none.
func (s *Store) Put(kind, id string, rev int64, data json.RawMessage) (Doc, error) {
	return s.put(kind, id, &rev, data)
}

// Replace stores data under kind/id whatever is there now.
func (s *Store) Replace(kind, id string, data json.RawMessage) (Doc, error) {
	return s.put(kind, id, nil, data)
}

func (s *Store) put(kind, id string, rev *int64, data json.RawMessage) (Doc, error) {
	data, err := Check(kind, id, data)
	if err != nil {
		return Doc{}, err
	}
	lim := Kinds[kind]

	s.mu.Lock()
	defer s.mu.Unlock()
	cur, exists := s.index[kind][id]
	if rev != nil && *rev != cur.Rev {
		if !exists {
			return Doc{}, ErrConflict
		}
		d, err := s.getLocked(kind, id)
		if err != nil {
			return Doc{}, err
		}
		return d, ErrConflict
	}
	if !exists && len(s.index[kind]) >= lim.MaxCount {
		return Doc{}, ErrTooMany
	}
	if grow := int64(len(data) - cur.Size); grow > 0 && s.total+grow > s.maxTotal {
		return Doc{}, ErrFull
	}
	d := Doc{ID: id, Rev: cur.Rev + 1, UpdatedAt: s.now().Unix(), Data: data}
	if !exists {
		d.Rev = max(s.gone[key{kind, id}], s.floor) + 1
	}
	if err := fsutil.WriteFileAtomic(s.path(kind, id), d.encode()); err != nil {
		return Doc{}, fmt.Errorf("write document: %w", err)
	}
	m := metaOf(d)
	s.total += int64(m.Size - cur.Size)
	s.index[kind][id] = m
	delete(s.gone, key{kind, id})
	return d, nil
}

// Delete removes a document and returns the revision the deletion counts as.
func (s *Store) Delete(kind, id string) (int64, error) {
	if _, err := check(kind, id); err != nil {
		return 0, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	cur, ok := s.index[kind][id]
	if !ok {
		return 0, ErrNotFound
	}
	remove := func() error { return os.Remove(s.path(kind, id)) }
	if keepsDeleted[kind] {
		remove = func() error { return s.setAside(kind, id) }
	}
	if err := remove(); err != nil && !os.IsNotExist(err) {
		return 0, fmt.Errorf("delete document: %w", err)
	}
	if keepsDeleted[kind] {
		if _, err := s.aside(kind); err != nil {
			log.Printf("docs: deleted %s: %v", kind, err)
		}
	}
	delete(s.index[kind], id)
	s.total -= int64(cur.Size)
	if len(s.gone) >= mostGone {
		for _, rev := range s.gone {
			s.floor = max(s.floor, rev)
		}
		clear(s.gone)
	}
	s.gone[key{kind, id}] = cur.Rev + 1
	return cur.Rev + 1, nil
}

// Total is the size of all documents together.
func (s *Store) Total() int64 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.total
}
