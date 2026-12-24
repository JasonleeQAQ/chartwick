package macro

import (
	"context"
	"testing"
	"time"
)

func TestReleaseDays(t *testing.T) {
	zone, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		in          *release
		month, want string
	}{
		{prices, "2015-01", "2015-02-26 08:30"}, // ten days after the usual ones
		{prices, "2015-12", "2016-01-20 08:30"},
		{jobs, "2013-09", "2013-10-22 08:30"},
		{jobs, "2025-10", "2025-12-16 08:30"}, // came with November
		{makers, "2025-10", "2026-01-14 08:30"},
		{makers, "2026-01", "2026-02-27 08:30"},
		{trade, "2025-12", "2026-02-10 08:30"},
		{openings, "2025-09", "2025-12-09 10:00"},
		{openings, "2022-02", "2022-03-29 10:00"},
		{prices, "2030-03", "2030-04-16 00:00"}, // not in the list yet
		{openings, "2030-03", "2030-05-17 00:00"},
	} {
		m, _ := time.Parse(monthForm, c.month)
		if got := time.UnixMilli(c.in.out(m, zone)).In(zone).Format("2006-01-02 15:04"); got != c.want {
			t.Errorf("%s of %s: %s, want %s", c.in.name, c.month, got, c.want)
		}
	}
	// Every month of the list is out after its end and before the day it is
	// out in any case, but for the months in which the government had shut.
	last := map[string]time.Time{}
	for _, r := range []*release{prices, jobs, makers, trade, openings} {
		for m := time.Date(2006, 1, 1, 0, 0, 0, 0, time.UTC); m.Year() < 2026; m = m.AddDate(0, 1, 0) {
			d, ok := outOn[r.name+" "+m.Format(monthForm)]
			if !ok || d.Before(m.AddDate(0, 0, 28)) || d.After(m.AddDate(0, 0, 110)) || d.Before(last[r.name]) || d.Weekday()%6 == 0 {
				t.Errorf("%s of %s: %v", r.name, m.Format(monthForm), d)
			}
			last[r.name] = d
		}
	}
}

// Figures that a later version has are asked for with all their years, and
// a series that the bureau does not have only once.
func TestNewSeries(t *testing.T) {
	src := &table{months: map[string]map[string]float64{"LNS14000000": {"2010-05": 9.6, "2026-05": 4.2}, "CES0500000002": {"2010-05": 34.2}}}
	now := time.Date(2026, 6, 20, 0, 0, 0, 0, time.UTC)
	s, err := New(src, t.TempDir(), func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	s.have = kept{Asked: now, Series: map[string]map[string]float64{"LNS14000000": {"2010-05": 9.6}}}
	for range 3 {
		if got, err := s.Figure(context.Background(), "US", "AWH"); err != nil || len(got) != 1 || got[0].V != 34.2 {
			t.Fatalf("%v %v", got, err)
		}
	}
	if _, err := s.Figure(context.Background(), "US", "JO"); err == nil {
		t.Error("a series without values has some")
	}
	if len(src.asked) != 2 || src.asked[0] != [2]int{2007, 2016} {
		t.Errorf("asked for %v", src.asked)
	}
	series := map[string]bool{}
	for _, f := range figures {
		series[f.series] = true
	}
	if len(series) > 25 {
		t.Errorf("%d series, the bureau answers for 25", len(series))
	}
}
