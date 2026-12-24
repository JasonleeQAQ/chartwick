package docs

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func openTest(t *testing.T, dir string, max int64) *Store {
	t.Helper()
	s, err := Open(dir, Config{MaxTotal: max})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestIDsMapToSafeDistinctFiles(t *testing.T) {
	const allowed = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.:~|-"
	seen := map[string]string{}
	ids := []string{".", "..", "...", "a.b", "a:b", "a|b", "a~b", "a_b", "a-b", "default~BITSTAMP:BTCUSD", strings.Repeat("|", MaxIDLen)}
	for _, c := range allowed {
		ids = append(ids, string(c), "x"+string(c)+"y")
	}
	for _, id := range ids {
		if !ValidID(id) {
			t.Fatalf("%q refused", id)
		}
		f := fileName(id)
		if other, ok := seen[f]; ok && other != id {
			t.Fatalf("%q and %q share %q", id, other, f)
		}
		seen[f] = id
		if f != filepath.Base(f) || strings.HasPrefix(f, ".") || len(f) > 255 || strings.ContainsAny(f, `/\:|`) {
			t.Fatalf("%q → unsafe file %q", id, f)
		}
		if back, ok := idOfFile(f); !ok || back != id {
			t.Fatalf("%q → %q → %q", id, f, back)
		}
	}
	for _, id := range []string{"", "a/b", "../x", `a\b`, "a b", "a\x00", "é", "a,b", "a=b", "a+b", strings.Repeat("a", MaxIDLen+1)} {
		if ValidID(id) {
			t.Errorf("%q accepted", id)
		}
	}
}

func TestPutGetRevisionsAndReopen(t *testing.T) {
	dir := t.TempDir()
	s := openTest(t, dir, 0)
	d, err := s.Put("note", "US:SPY", 0, json.RawMessage(` {"a": "<b>&",  "n": 1.50}`))
	if err != nil || d.Rev != 1 {
		t.Fatalf("%+v %v", d, err)
	}
	fi, err := os.Stat(filepath.Join(dir, "docs", "note", "US=SPY.json"))
	if err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v err %v", fi, err)
	}
	if cur, err := s.Put("note", "US:SPY", 0, json.RawMessage(`{}`)); !errors.Is(err, ErrConflict) || cur.Rev != 1 || string(cur.Data) != `{"a":"<b>&","n":1.50}` {
		t.Fatalf("stale put: %+v %v", cur, err)
	}
	if cur, err := s.Put("note", "nope", 4, json.RawMessage(`{}`)); !errors.Is(err, ErrConflict) || cur.Rev != 0 {
		t.Fatalf("put on a missing document: %+v %v", cur, err)
	}
	if d, err = s.Put("note", "US:SPY", 1, json.RawMessage(`[2]`)); err != nil || d.Rev != 2 {
		t.Fatalf("%+v %v", d, err)
	}

	s = openTest(t, dir, 0)
	if d, err = s.Get("note", "US:SPY"); err != nil || d.Rev != 2 || string(d.Data) != `[2]` || s.Total() != 3 {
		t.Fatalf("after reopen: %+v %v total=%d", d, err, s.Total())
	}
	if rev, err := s.Delete("note", "US:SPY"); err != nil || rev != 3 {
		t.Fatalf("delete: %d %v", rev, err)
	}
	if _, err := s.Get("note", "US:SPY"); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
	if d, err = s.Put("note", "US:SPY", 0, json.RawMessage(`{}`)); err != nil || d.Rev != 4 {
		t.Fatalf("a document made again repeats revision %d (%v)", d.Rev, err)
	}
}

func TestLimitsAndInvalidJSON(t *testing.T) {
	s := openTest(t, t.TempDir(), 150<<10)
	put := func(kind, id, data string) error {
		_, err := s.Put(kind, id, 0, json.RawMessage(data))
		return err
	}
	deep := func(n int) string { return strings.Repeat("[", n) + strings.Repeat("]", n) }
	for data, want := range map[string]error{
		"":                     ErrInvalid,
		"null":                 ErrInvalid,
		`"text"`:               ErrInvalid,
		`{"a":}`:               ErrInvalid,
		`{} {}`:                ErrInvalid,
		deep(MaxDepth + 1):     ErrInvalid,
		deep(MaxDepth):         nil,
		`{"s":"[[[[\"{{{{\\"}`: nil,
		str(64<<10 - 8):        nil, // {"a":"…"} is 8 bytes around
		str(64<<10 - 7):        ErrTooLarge,
	} {
		id := fmt.Sprintf("d%d", len(data))
		if err := put("note", id, data); !errors.Is(err, want) {
			t.Errorf("%.40q: %v, want %v", data, err, want)
		}
	}
	if err := put("secret", "a", "{}"); !errors.Is(err, ErrKind) {
		t.Error(err)
	}
	if err := put("note", "../a", "{}"); !errors.Is(err, ErrID) {
		t.Error(err)
	}
	if err := put("misc", "big", str(100<<10)); !errors.Is(err, ErrFull) {
		t.Errorf("over the total: %v", err)
	}
	for i := range Kinds["screener"].MaxCount {
		if err := put("screener", fmt.Sprint(i), "{}"); err != nil {
			t.Fatal(err)
		}
	}
	if err := put("screener", "one-more", "{}"); !errors.Is(err, ErrTooMany) {
		t.Error(err)
	}
}

func str(n int) string { return `{"a":"` + strings.Repeat("x", n) + `"}` }

func TestUnreadableFilesAreSetAside(t *testing.T) {
	dir := t.TempDir()
	s := openTest(t, dir, 0)
	for _, id := range []string{"good", "broken", "moved"} {
		if _, err := s.Put("layout", id, 0, json.RawMessage(`{}`)); err != nil {
			t.Fatal(err)
		}
	}
	p := filepath.Join(dir, "docs", "layout")
	_ = os.WriteFile(filepath.Join(p, "broken.json"), []byte(`{"id":"broken","rev":1,"da`), 0o600)
	_ = os.Rename(filepath.Join(p, "moved.json"), filepath.Join(p, "other.json"))
	s = openTest(t, dir, 0)
	if list, _ := s.List("layout"); len(list) != 1 || list[0].ID != "good" {
		t.Fatalf("%+v", list)
	}
	if kept, _ := filepath.Glob(filepath.Join(p, "*.corrupt-*")); len(kept) != 2 {
		t.Fatalf("set aside: %v", kept)
	}
}

func TestConcurrentWritersLoseNothing(t *testing.T) {
	s := openTest(t, t.TempDir(), 0)
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			for range 10 {
				for {
					var n, rev int64
					if d, err := s.Get("misc", "n"); err == nil {
						rev = d.Rev
						var v []int64
						_ = json.Unmarshal(d.Data, &v)
						n = v[0]
					}
					_, err := s.Put("misc", "n", rev, json.RawMessage(fmt.Sprintf("[%d]", n+1)))
					if err == nil {
						break
					}
					if !errors.Is(err, ErrConflict) {
						t.Error(err)
						return
					}
				}
			}
		})
	}
	wg.Wait()
	if d, _ := s.Get("misc", "n"); string(d.Data) != "[80]" || d.Rev != 80 {
		t.Fatalf("%s rev %d", d.Data, d.Rev)
	}
}

// Whoever follows a document by its revisions takes a lower one for an older
// document: one that is made again must not begin below, whatever was deleted
// since.
func TestADocumentMadeAgainGoesOnWithItsRevisions(t *testing.T) {
	s := openTest(t, t.TempDir(), 0)
	for rev := range int64(5) {
		if _, err := s.Put("drawings", "a", rev, json.RawMessage(`{}`)); err != nil {
			t.Fatal(err)
		}
	}
	last, err := s.Delete("drawings", "a")
	if err != nil {
		t.Fatal(err)
	}
	for i := range mostGone {
		s.gone[key{"drawings", fmt.Sprint("other", i)}] = 1
	}
	if _, err := s.Put("drawings", "b", 0, json.RawMessage(`{}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Delete("drawings", "b"); err != nil {
		t.Fatal(err)
	}
	if len(s.gone) > 1 {
		t.Fatalf("%d are remembered", len(s.gone))
	}
	d, err := s.Put("drawings", "a", 0, json.RawMessage(`{}`))
	if err != nil || d.Rev <= last {
		t.Fatalf("revision %d after %d: %v", d.Rev, last, err)
	}
}
