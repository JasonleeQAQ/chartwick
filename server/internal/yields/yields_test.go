package yields

import (
	"context"
	"errors"
	"os"
	"slices"
	"sync"
	"testing"
	"time"

	"chartwick/internal/fetch"
)

func TestTheTablesOfTheTreasury(t *testing.T) {
	read := func(name string) []Day {
		data, err := os.ReadFile("testdata/" + name)
		if err != nil {
			t.Fatal(err)
		}
		days, err := parseYear(data)
		if err != nil {
			t.Fatal(name, err)
		}
		return days
	}
	of := func(d Day, term string) float64 {
		if v := d.Values[slices.Index(Terms, term)]; v != nil {
			return *v
		}
		return -1
	}
	now := read("2026.csv")
	if d := now[0]; len(now) != 5 || d.Date != "2026-12-22" || of(d, "1M") != 4.34 || of(d, "1.5M") != 4.41 || of(d, "2Y") != 4.85 || of(d, "10Y") != 5.02 || of(d, "30Y") != 5.41 {
		t.Errorf("%+v", now)
	}
	if d := read("2005.csv")[0]; of(d, "20Y") != 4.61 || of(d, "30Y") != -1 || of(d, "2M") != -1 || of(d, "10Y") != 4.39 {
		t.Errorf("2005: %+v", d)
	}
	if d := read("1990.csv")[0]; d.Date != "1990-12-31" || of(d, "1M") != -1 || of(d, "30Y") != 8.26 {
		t.Errorf("1990: %+v", d)
	}
	for _, bad := range []string{"", "<html>", "Date\n", "Date,x,y\n", "Date,\"1 Mo\",\"2 Mo\",\"3 Mo\",\"6 Mo\",\"1 Yr\"\nsoon,1,2,3,4,5\n"} {
		if _, err := parseYear([]byte(bad)); err == nil {
			t.Errorf("%q was taken", bad)
		}
	}
}

type scripted struct {
	mu    sync.Mutex
	asked []int
	fails bool
	until string // the last day there is
}

func (s *scripted) Year(_ context.Context, y int, _ string) ([]Day, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.asked = append(s.asked, y)
	if s.fails {
		return nil, errors.New("refused")
	}
	if s.until[:4] < time.Date(y, 1, 1, 0, 0, 0, 0, time.UTC).Format("2006") {
		return nil, fetch.ErrNotFound
	}
	var out []Day
	for d := time.Date(y, 1, 2, 0, 0, 0, 0, time.UTC); d.Year() == y && d.Format(time.DateOnly) <= s.until; d = d.AddDate(0, 0, 1) {
		if d.Weekday() == time.Saturday || d.Weekday() == time.Sunday {
			continue
		}
		v := make([]*float64, len(Terms))
		two, ten := 4.0, 4.0+float64(y-2000)/10
		v[slices.Index(Terms, "2Y")], v[slices.Index(Terms, "10Y")] = &two, &ten
		out = append(out, Day{Date: d.Format(time.DateOnly), Values: v})
	}
	slices.Reverse(out) // as it comes
	return out, nil
}

func (s *scripted) took() []int {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.asked
	s.asked = nil
	return out
}

func TestYearsAreReadOnceAndTheDayWhenItIsOut(t *testing.T) {
	ny := func(day, clock string) time.Time {
		at, err := time.ParseInLocation("2006-01-02 15:04", day+" "+clock, Markets[0].loc)
		if err != nil {
			t.Fatal(err)
		}
		return at
	}
	now := ny("2026-12-16", "10:00")
	src := &scripted{until: "2026-12-15"}
	dir := t.TempDir()
	open := func() *Store {
		s, err := openStore(src, dir, func() time.Time { return now })
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(s.Close)
		return s
	}
	s := open()
	ctx := context.Background()
	got := s.Curves(ctx, []string{"2026-11-15", "2025-01-01", "1980-01-01"})
	if got.State.State != "ok" || got.Latest != "2026-12-15" || len(got.Curves) != 3 || got.Curves[1].Date != "2026-11-13" || got.Curves[1].Asked != "2026-11-15" || got.Curves[2].Date != "2024-12-31" {
		t.Fatalf("%+v", got)
	}
	if asked := src.took(); !slices.Equal(asked, []int{2026, 2025, 2024}) {
		t.Fatalf("asked %v", asked)
	}
	s.Curves(ctx, nil)
	if s.wg.Wait(); len(src.took()) != 0 {
		t.Error("asked again in the morning")
	}

	now = ny("2026-12-16", "15:45") // not out yet
	s.Curves(ctx, nil)
	s.wg.Wait()
	s.Curves(ctx, nil)
	s.wg.Wait()
	if asked := src.took(); !slices.Equal(asked, []int{2026}) {
		t.Fatalf("asked %v", asked)
	}
	now = ny("2026-12-16", "16:50")
	src.until = "2026-12-16"
	s = open() // from the disk
	s.Curves(ctx, nil)
	s.wg.Wait()
	if got = s.Curves(ctx, nil); got.Latest != "2026-12-16" {
		t.Errorf("%+v", got)
	}
	now = ny("2026-12-16", "23:00")
	s.Curves(ctx, nil)
	if s.wg.Wait(); len(src.took()) != 1 {
		t.Error("asked again although it is there")
	}

	// All years, one after the other, and never again.
	for range 60 {
		s.Spread("10Y", "2Y")
		s.wg.Wait()
	}
	all, ok := s.Spread("10Y", "2Y")
	if !ok || all.Missing != 0 || all.More || all.Dates[0] != "1990-01-02" || all.A[0]-all.B[0] != -1 || len(all.Dates) != len(all.B) {
		t.Errorf("%d days, %d missing", len(all.Dates), all.Missing)
	}
	if asked := src.took(); len(asked) != 2026-1990+1-3 {
		t.Errorf("asked %v", asked)
	}
	if _, ok := s.Spread("10Y", "9Y"); ok {
		t.Error("an unknown term was taken")
	}

	// New Year: there is no file yet, and that is no failure.
	now = ny("2027-01-01", "12:00")
	src.until = "2026-12-31"
	s.Curves(ctx, nil)
	s.wg.Wait()
	s.Curves(ctx, nil)
	s.wg.Wait()
	if got = s.Curves(ctx, nil); got.State.State != "ok" || got.Latest != "2026-12-31" {
		t.Errorf("%+v", got)
	}

	// Refused: the old ones are still there.
	src.fails = true
	now = ny("2027-01-05", "16:00")
	s.Curves(ctx, nil)
	s.wg.Wait()
	src.took()
	got = s.Curves(ctx, nil)
	if s.wg.Wait(); got.State.State != "unavailable" || got.Next != now.Add(time.Hour).Unix() || len(src.took()) != 0 {
		t.Errorf("%+v", got)
	}
}

// silent never answers.
type silent struct{}

func (silent) Year(ctx context.Context, _ int, _ string) ([]Day, error) {
	<-ctx.Done()
	return nil, ctx.Err()
}

// The page is told what there is after one wait, however many years it needs:
// the server ends an answer that takes longer than 30 seconds.
func TestOneWaitForAllYears(t *testing.T) {
	s, err := openStore(silent{}, t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	s.wait = 50 * time.Millisecond
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if got := s.Curves(ctx, []string{"2001-05-05", "2002-05-05"}); ctx.Err() != nil || !got.More || len(got.Curves) != 0 {
		t.Errorf("%v %+v", ctx.Err(), got)
	}
}

func TestADamagedYearIsReadAnew(t *testing.T) {
	now := time.Date(2026, 12, 16, 15, 0, 0, 0, time.UTC)
	dir := t.TempDir()
	if err := os.WriteFile(dir+"/2026.json", []byte(`{"year":2026,"asOf":1797433200,"days":[{"date":"2026-12-15","values":[1]}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	src := &scripted{until: "2026-12-15"}
	s, err := openStore(src, dir, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	s.Spread("10Y", "2Y")
	s.wg.Wait()
	if got, _ := s.Spread("10Y", "2Y"); len(got.Dates) == 0 {
		t.Errorf("%+v", got)
	}
}

// openStore is that of the United States.
func openStore(src Source, dir string, now func() time.Time) (*Store, error) {
	return open(Markets[0], src, dir, now)
}
