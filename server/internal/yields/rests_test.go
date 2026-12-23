package yields

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"chartwick/internal/fetch"
)

// answers is what an office gives.
type answers struct {
	asked []int
	of    func(y int) ([]Day, error)
}

func (a *answers) Year(_ context.Context, y int, _ string) ([]Day, error) {
	a.asked = append(a.asked, y)
	return a.of(y)
}

func dayOf(date string) Day {
	v := make([]*float64, len(Terms))
	v[slices.Index(Terms, "2Y")], v[slices.Index(Terms, "10Y")] = new(4.0), new(5.0)
	return Day{Date: date, Values: v}
}

func openAt(t *testing.T, src Source, dir string, now *time.Time) *Store {
	t.Helper()
	s, err := openStore(src, dir, func() time.Time { return *now })
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

func TestAnOfficeThatRefusesRestsLongerEachTime(t *testing.T) {
	now := time.Date(2026, 12, 16, 15, 0, 0, 0, time.UTC)
	src := &answers{of: func(int) ([]Day, error) { return nil, fetch.Status(502) }}
	s := openAt(t, src, t.TempDir(), &now)
	for range 7 * 24 * 4 { // somebody looks every quarter of an hour, for a week
		s.Curves(t.Context(), nil)
		s.Spread("10Y", "2Y")
		s.wg.Wait()
		now = now.Add(15 * time.Minute)
	}
	if n := len(src.asked); n < 8 || n > 11 {
		t.Errorf("asked %d times in a week", n)
	}
}

// A year nobody can read does not stop the others, nor is it asked for on and on.
func TestOneBrokenYear(t *testing.T) {
	now := time.Date(2026, 12, 16, 15, 0, 0, 0, time.UTC)
	src := &answers{of: func(y int) ([]Day, error) {
		if y == 2020 {
			return nil, fetch.Broken("x")
		}
		return []Day{dayOf(time.Date(y, 6, 1, 0, 0, 0, 0, time.UTC).Format(time.DateOnly))}, nil
	}}
	s := openAt(t, src, t.TempDir(), &now)
	for range 60 {
		got, _ := s.Spread("10Y", "2Y")
		if got.More && got.State.State != "ok" {
			t.Fatalf("%+v", got.State)
		}
		s.wg.Wait()
	}
	got, _ := s.Spread("10Y", "2Y")
	if got.Missing != 1 || got.State.State != "unavailable" || got.Next != now.Add(time.Hour).Unix() || len(src.asked) != 2026-1990+1 {
		t.Errorf("%d missing, %+v, asked %d times", got.Missing, got.State, len(src.asked))
	}
	if c := s.Curves(t.Context(), nil); c.State.State != "ok" {
		t.Errorf("%+v", c.State)
	}
}

func TestADayThatHasNotCome(t *testing.T) {
	now := time.Date(2026, 12, 17, 3, 0, 0, 0, time.UTC) // still the 16th in New York
	src := &answers{of: func(int) ([]Day, error) {
		return []Day{dayOf("2026-12-31"), dayOf("2026-12-17"), dayOf("2026-12-16"), dayOf("2026-12-15")}, nil
	}}
	dir := t.TempDir()
	s := openAt(t, src, dir, &now)
	if got := s.Curves(t.Context(), nil); got.Latest != "2026-12-16" {
		t.Errorf("the newest is %s", got.Latest)
	}
	s.wg.Wait()
	if data, err := os.ReadFile(filepath.Join(dir, "2026.json")); err != nil || strings.Contains(string(data), "2026-12-17") || strings.Contains(string(data), "2026-12-31") {
		t.Errorf("%v %s", err, data)
	}
	// One that is on the disk from before is dropped as well.
	nulls := strings.TrimSuffix(strings.Repeat("null,", len(Terms)-1), ",")
	text := `{"year":2026,"asOf":1797433200,"days":[{"date":"2026-12-15","values":[1,` + nulls + `]},{"date":"2026-12-31","values":[1,` + nulls + `]}]}`
	dir = t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "2026.json"), []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	s = openAt(t, src, dir, &now)
	s.load([]int{2026})
	if got := s.years[2026]; got == nil || got.last() != "2026-12-15" {
		t.Errorf("%+v", got)
	}
}

// A slow disk keeps only those waiting that need it: the file of a year is a
// pipe here, which nobody writes to for a while.
func TestTheDiskIsReadWithoutTheLock(t *testing.T) {
	now := time.Date(2026, 12, 16, 15, 0, 0, 0, time.UTC)
	dir := t.TempDir()
	pipe := filepath.Join(dir, "2026.json")
	if err := syscall.Mkfifo(pipe, 0o600); err != nil {
		t.Skip(err)
	}
	src := &answers{of: func(int) ([]Day, error) { return nil, nil }}
	s := openAt(t, src, dir, &now)
	done := make(chan struct{})
	go func() {
		s.Spread("10Y", "2Y")
		close(done)
	}()
	w, err := os.OpenFile(pipe, os.O_WRONLY, 0) // waits until it is being read
	if err != nil {
		t.Fatal(err)
	}
	free := false
	for range 100 {
		if free = s.mu.TryLock(); free {
			s.mu.Unlock()
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if !free {
		t.Error("the lock is held while the disk is read")
	}
	w.Close()
	<-done
}
