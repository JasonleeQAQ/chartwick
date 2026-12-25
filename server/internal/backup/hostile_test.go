package backup

import (
	"errors"
	"os"
	"runtime"
	"strings"
	"testing"
	"time"

	"chartwick/internal/alerts"
	"chartwick/internal/indicators"
	"chartwick/internal/state"
)

// begun is a file up to its first part.
const begun = `{"format":"chartwick-backup","version":1,"madeAt":1,"parts":["alerts"]`

func allocated(fn func()) uint64 {
	var a, b runtime.MemStats
	runtime.ReadMemStats(&a)
	fn()
	runtime.ReadMemStats(&b)
	return b.TotalAlloc - a.TotalAlloc
}

// Three bytes of a file can be a structure of hundreds in memory.
func TestReadingAFileTakesLittleMemory(t *testing.T) {
	many := func(s string) string {
		return strings.TrimSuffix(strings.Repeat(s+",", (maxItem-4096)/(len(s)+1)), ",")
	}
	for name, part := range map[string]string{
		"conditions": `"alerts":[{"id":"a","conditions":[` + many("{}") + `]}]`,
		"watchlists": `"watchlists":{"lists":[` + many("{}") + `]}`,
		"sections":   `"watchlists":{"lists":[{"sections":[` + many("{}") + `]}]}`,
		"versions":   `"scripts":[{"id":"user:a","past":[` + many("{}") + `]}]`,
		"settings":   `"settings":{"a":[` + many("[]") + `]}`,
		"parts":      `"parts":[` + many(`""`) + `]`,
	} {
		file := begun + "," + part + "}"
		var err error
		took := allocated(func() {
			err = read(strings.NewReader(file), visitor{
				header: func(header) error { return nil }, settings: func(state.Prefs) error { return nil }, lists: func(lists) error { return nil },
				script: func(indicators.SavedScript) error { return nil }, alert: func(alerts.Saved) error { return nil },
			})
		})
		t.Logf("%s: %d MB for a file of %d, err=%v", name, took>>20, len(file)>>20, err)
		if took > 64<<20 {
			t.Errorf("%s: %d MB for a file of %d", name, took>>20, len(file)>>20)
		}
		if !errors.Is(err, ErrDamaged) {
			t.Errorf("%s: %v, want it refused", name, err)
		}
	}
}

func TestAPartIsInAFileOnce(t *testing.T) {
	for _, part := range []string{`"settings":{}`, `"watchlists":{}`, `"alerts":[]`, `"scripts":[]`, `"docs":[]`, `"activeLayout":"x"`} {
		err := read(strings.NewReader(begun+","+part+","+part+"}"), visitor{header: func(header) error { return nil }})
		if !errors.Is(err, ErrDamaged) {
			t.Errorf("%s twice: %v", part, err)
		}
		if err := read(strings.NewReader(begun+","+part+"}"), visitor{header: func(header) error { return nil }}); err != nil {
			t.Errorf("%s once: %v", part, err)
		}
	}
}

func TestAnUploadIsForgotten(t *testing.T) {
	now := time.Unix(1e9, 0)
	k := New(Config{DataDir: t.TempDir(), Now: func() time.Time { return now }})
	id, err := k.Receive()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := k.open(Source{Upload: id}); err != nil {
		t.Fatal(err)
	}
	now = now.Add(uploadLife + time.Second)
	if _, err := k.open(Source{Upload: id}); !errors.Is(err, ErrNotFound) {
		t.Errorf("after an hour: %v", err)
	}
	if left, _ := os.ReadDir(k.dir()); len(left) != 0 {
		t.Errorf("left on the disk: %v", left)
	}
	// Without another request it goes too.
	if id, err = k.Receive(); err != nil {
		t.Fatal(err)
	}
	k.expire("another")
	if left, _ := os.ReadDir(k.dir()); len(left) != 1 {
		t.Errorf("another one's end removed it: %v", left)
	}
	k.expire(id)
	if left, _ := os.ReadDir(k.dir()); len(left) != 0 {
		t.Errorf("left on the disk: %v", left)
	}
}

// A program made from this one may have another name, and so its files.
func TestFilesOfAProgramOfAnotherName(t *testing.T) {
	for name, want := range map[string]error{"mycharts-backup": nil, format: nil, "backup": ErrFormat, "-backup": ErrFormat, "My Charts-backup": ErrFormat, "mycharts-list": ErrFormat} {
		file := `{"format":"` + name + `","version":1,"madeAt":1,"parts":["notes"]}`
		err := read(strings.NewReader(file), visitor{header: func(header) error { return nil }})
		if !errors.Is(err, want) {
			t.Errorf("%s: %v", name, err)
		}
	}
}
