package docs

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestADeletedPortfolioCanBeBroughtBack(t *testing.T) {
	now := time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)
	dir := t.TempDir()
	s, err := Open(dir, Config{Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	data := json.RawMessage(`{"name":"Savings","txs":[{"id":"a"}]}`)
	const id = "p-one:two"
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	put := func() {
		t.Helper()
		_, err := s.Put("portfolio", id, 0, data)
		must(err)
	}
	put()
	_, err = s.Put("note", "n", 0, json.RawMessage(`{}`))
	must(err)
	_, err = s.Delete("note", "n")
	must(err)
	_, err = s.Delete("portfolio", id)
	must(err)
	if s.Total() != 0 {
		t.Errorf("a deleted one takes room: %d", s.Total())
	}
	list, err := s.Deleted("portfolio")
	must(err)
	if len(list) != 1 || list[0].ID != id || list[0].Name != "Savings" || list[0].At != now.Unix() {
		t.Fatalf("%+v", list)
	}
	if _, err := s.Deleted("note"); !errors.Is(err, ErrKind) {
		t.Error(err)
	}
	// Also after a start; and it comes back whole, with a revision no tab has had.
	s, err = Open(dir, Config{Now: func() time.Time { return now }})
	must(err)
	if l, _ := s.List("portfolio"); len(l) != 0 {
		t.Errorf("listed: %+v", l)
	}
	doc, err := s.Restore("portfolio", list[0].Key)
	must(err)
	if string(doc.Data) != string(data) || doc.Rev != 3 {
		t.Errorf("%d %s", doc.Rev, doc.Data)
	}
	if l, _ := s.Deleted("portfolio"); len(l) != 0 {
		t.Errorf("still deleted: %+v", l)
	}
	if _, err := s.Restore("portfolio", list[0].Key); !errors.Is(err, ErrNotFound) {
		t.Error(err)
	}
	// Deleted and made again: neither is written over.
	_, err = s.Delete("portfolio", id)
	must(err)
	put()
	list, _ = s.Deleted("portfolio")
	if _, err := s.Restore("portfolio", list[0].Key); !errors.Is(err, ErrConflict) {
		t.Error(err)
	}
	// Twice in one second both are kept.
	_, err = s.Delete("portfolio", id)
	must(err)
	if list, _ = s.Deleted("portfolio"); len(list) != 2 {
		t.Errorf("%+v", list)
	}
	now = now.Add(deletedFor + time.Minute)
	if _, err = Open(dir, Config{Now: func() time.Time { return now }}); err != nil {
		t.Fatal(err)
	}
	if left, _ := os.ReadDir(filepath.Join(dir, "docs-deleted", "portfolio")); len(left) != 0 {
		t.Errorf("after a month: %d files", len(left))
	}
}

func TestDeletedHaveACap(t *testing.T) {
	now := time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)
	dir := t.TempDir()
	s, err := Open(dir, Config{Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	folder := filepath.Join(dir, "docs-deleted", "portfolio")
	if err := os.MkdirAll(folder, 0o700); err != nil {
		t.Fatal(err)
	}
	aside := func(i int, size int64) { // as if deleted a minute after the one before
		now = now.Add(time.Minute)
		f, err := os.Create(filepath.Join(folder, deletedFile(fmt.Sprintf("p-%d", i), now.Unix())))
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if err := f.Truncate(size); err != nil {
			t.Fatal(err)
		}
	}
	// Deleting one more is what clears the folder.
	remove := func(id string) []os.DirEntry {
		t.Helper()
		now = now.Add(time.Minute)
		if _, err := s.Put("portfolio", id, 0, json.RawMessage(`{}`)); err != nil {
			t.Fatal(err)
		}
		if _, err := s.Delete("portfolio", id); err != nil {
			t.Fatal(err)
		}
		left, _ := os.ReadDir(folder)
		return left
	}
	for i := range mostDeleted + 3 {
		aside(i, 2)
	}
	left := remove("p-last")
	list, _ := s.Deleted("portfolio")
	if len(left) != mostDeleted || len(list) != mostDeleted || list[0].ID != "p-last" {
		t.Errorf("%d files, %d listed", len(left), len(list))
	}
	for i := range 9 {
		aside(100+i, 5<<20)
	}
	if left = remove("p-later"); len(left) != 8 { // seven of 5 MB and the small one
		t.Errorf("%d files of 5 MB", len(left))
	}
}

func TestKeysOfDeletedStayInTheirFolder(t *testing.T) {
	s, err := Open(t.TempDir(), Config{})
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"", ".", "..", "../portfolio/a.1", "a/b.1", "a.+1", "a.01", "a.1.2", "a", `a\b.1`, "a.1\x00"} {
		if _, err := s.Restore("portfolio", k); !errors.Is(err, ErrID) {
			t.Errorf("%q: %v", k, err)
		}
	}
}
