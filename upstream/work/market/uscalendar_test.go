package market

import (
	"os"
	"strings"
	"testing"
	"time"
)

// Every weekday from 1928 to 2025, both ways: a day of a rule had no trading,
// and a day without trading is of a rule or marked as a single closure.
func TestUSHolidaysOfAllYears(t *testing.T) {
	raw, err := os.ReadFile("testdata/nyse-closed.txt")
	if err != nil {
		t.Fatal(err)
	}
	closed, single := map[string]bool{}, map[string]bool{}
	for line := range strings.Lines(string(raw)) {
		if f := strings.Fields(line); f[0] != "#" {
			for _, day := range f[1:] {
				d, once := strings.CutSuffix(day, "*")
				closed[f[0]+"-"+d], single[f[0]+"-"+d] = true, once
			}
		}
	}
	rules := 0
	for d := time.Date(1928, 1, 1, 12, 0, 0, 0, newYork); d.Year() < 2026; d = d.AddDate(0, 0, 1) {
		if wd := d.Weekday(); wd == time.Saturday || wd == time.Sunday {
			continue
		}
		day := d.Format(time.DateOnly)
		_, _, open := USSessionOf(d.UnixMilli())
		if want := !closed[day] || single[day]; open != want {
			t.Errorf("%s %s: open %v, want %v", d.Weekday(), day, open, want)
		}
		if !open {
			rules++
		}
	}
	if len(closed) != 952 || rules != 891 {
		t.Errorf("%d days without trading, %d by a rule", len(closed), rules)
	}
}

// The page has the same days (sessions.test.ts). In 1933 Thanksgiving was on the last day of November.
func TestUSShortDays(t *testing.T) {
	for year, want := range map[int]string{1933: "07-03 12-01", 1939: "07-03 11-24", 2025: "07-03 11-28 12-24", 2026: "11-27 12-24"} {
		var short []string
		for d := time.Date(year, 1, 1, 12, 0, 0, 0, newYork); d.Year() == year; d = d.AddDate(0, 0, 1) {
			if _, closes, open := USSessionOf(d.UnixMilli()); open && time.UnixMilli(closes).In(newYork).Hour() < 16 {
				short = append(short, d.Format("01-02"))
			}
		}
		if got := strings.Join(short, " "); got != want {
			t.Errorf("%d: %s, want %s", year, got, want)
		}
	}
}
