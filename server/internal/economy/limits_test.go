package economy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"testing"
	"time"

	"chartwick/internal/fetch"
)

// allocated is how many MB f takes, also those it gives back.
func allocated(f func()) uint64 {
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	f()
	runtime.ReadMemStats(&after)
	return (after.TotalAlloc - before.TotalAlloc) >> 20
}

// One line of commas took 60 times its length.
func TestALineOfCommasTakesNoMemory(t *testing.T) {
	commas := strings.Repeat(",", mostCSV-1)
	small := zipped(t, map[string]string{"API_X.csv": commas})
	row := zipped(t, map[string]string{"API_X.csv": bankText + commas[:mostCSV-len(bankText)]})
	long := []byte("REF_AREA,TIME_PERIOD,OBS_VALUE\nUS,2026-01,1\n" + commas)
	for name, read := range map[string]func() error{
		"World Bank":       func() error { _, err := parseBank(small, today); return err },
		"World Bank, late": func() error { _, err := parseBank(row, today); return err },
		"OECD":             func() error { return parseSDMX(build(Month, today), []byte(commas)) },
		"OECD, late":       func() error { return parseSDMX(build(Month, today), long) },
	} {
		var err error
		if mb := allocated(func() { err = read() }); !errors.Is(err, fetch.ErrForm) || mb > 16 {
			t.Errorf("%s: %d MB, %v", name, mb, err)
		}
	}
}

func TestLongListsOfDimensions(t *testing.T) {
	for _, name := range []string{"id", "size"} {
		body := []byte(`{"` + name + `":[` + strings.Repeat(`"",`, 4<<20) + `""]}`)
		var err error
		if mb := allocated(func() { err = parseStat(t.Context(), build(Month, today), body) }); !errors.Is(err, fetch.ErrForm) || mb > 64 {
			t.Errorf("%s: %d MB, %v", name, mb, err)
		}
	}
}

func statOf(areas, months int) []byte {
	names := func(form string, n int) map[string]int {
		out := map[string]int{}
		for i := range n {
			out[fmt.Sprintf(form, i)] = i
		}
		return out
	}
	category := func(m map[string]int) any { return map[string]any{"category": map[string]any{"index": m}} }
	body, _ := json.Marshal(map[string]any{
		"value": map[string]float64{"0": 1}, "id": []string{"geo", "time"}, "size": []int{1, 1},
		"dimension": map[string]any{"geo": category(names("A%d", areas)), "time": category(names("M%d", months))},
	})
	return body
}

func TestNamesThatAreNotInTheTableOfEurostat(t *testing.T) {
	body := statOf(4000, 4000)
	start := time.Now()
	if err := parseStat(t.Context(), build(Month, today), body); !errors.Is(err, fetch.ErrForm) {
		t.Error(err)
	}
	if took := time.Since(start); took > 300*time.Millisecond {
		t.Errorf("took %v", took)
	}
	for name, text := range map[string]string{
		"many countries":    strings.Replace(stat, "[1,4,2]", "[1,401,2]", 1),
		"many months":       strings.Replace(stat, "[1,4,2]", "[1,4,1001]", 1),
		"a place outside":   strings.Replace(stat, `"NO":3`, `"NO":4`, 1),
		"a dimension twice": strings.Replace(strings.Replace(stat, `"freq","geo"`, `"geo","geo"`, 1), "[1,4,2]", "[4,4,2]", 1),
		"many values":       strings.Replace(stat, `"0":2.1`, `"0":2.1,"0":1,"0":1,"0":1,"0":1`, 1),
	} {
		if err := parseStat(t.Context(), build(Month, today), []byte(text)); !errors.Is(err, fetch.ErrForm) {
			t.Errorf("%s: %v", name, err)
		}
	}
	ctx, stop := context.WithCancel(t.Context())
	stop()
	if err := parseStat(ctx, build(Month, today), []byte(stat)); !errors.Is(err, context.Canceled) {
		t.Errorf("went on after the end: %v", err)
	}
}

// One table nobody can read does not keep the others of its office waiting.
func TestOneBrokenTable(t *testing.T) {
	now, src := today, &scripted{wrong: map[string]bool{"gdp": true}}
	s := open(t, src, t.TempDir(), &now)
	s.Country("DE")
	s.wg.Wait()
	if asked := src.took(); len(asked) != len(Indicators) {
		t.Fatalf("asked for %d of %d", len(asked), len(Indicators))
	}
	got, _ := s.Country("DE")
	for _, r := range got.Rows {
		if (r.State.State == "ok") != (r.ID != "gdp") || (r.Value == nil) != (r.ID == "gdp") {
			t.Errorf("%s: %+v", r.ID, r.State)
		}
	}
	// After a week all are due, the broken one last.
	now = now.Add(freshYear)
	s.Country("DE")
	s.wg.Wait()
	if asked := src.took(); len(asked) != len(Indicators) || asked[len(asked)-1] != "gdp" {
		t.Errorf("asked %v", asked)
	}
	n := 0
	for range 30 {
		now = now.Add(time.Hour)
		s.Country("DE")
		s.wg.Wait()
		for _, id := range src.took() {
			if id == "gdp" {
				n++
			}
		}
	}
	if n < 2 || n > 5 {
		t.Errorf("asked for the broken one %d times in 30 hours", n)
	}
}

// The second office is not to blame for the first, nor the other way round.
func TestTheSecondOfficeRestsForItself(t *testing.T) {
	now := today
	src := &second{scripted: &scripted{}}
	s := open(t, src, t.TempDir(), &now)
	ctx := context.Background()
	if got, _ := s.Indicator(ctx, "inflation-m"); got.State.State != "unavailable" {
		t.Errorf("%+v", got.State)
	}
	if got, _ := s.Indicator(ctx, "unemployment-m"); got.State.State != "unavailable" || src.both != 1 {
		t.Errorf("Eurostat was asked again: %+v", got.State)
	}
	if got, _ := s.Indicator(ctx, "growth-q"); got.State.State != "ok" {
		t.Errorf("%+v", got.State)
	}
}

type second struct {
	*scripted
	both int // how often two offices were asked
}

func (s *second) Read(ctx context.Context, x Indicator) (Table, error) {
	if x.also != "" {
		s.both++
		return Table{}, fmt.Errorf("%w: x: %w", errSecond, fetch.Status(502))
	}
	return s.scripted.Read(ctx, x)
}
