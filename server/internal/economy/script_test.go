package economy

import (
	"context"
	"errors"
	"testing"
	"time"

	"chartwick/internal/macro"
)

func TestKnownAt(t *testing.T) {
	for _, c := range []struct{ id, period, want string }{
		{"gdp", "2025", "2026-07-01"},
		{"growth-q", "2026-Q3", "2026-12-01"},
		{"growth-q", "2026-Q4", "2027-03-01"},
		{"inflation-m", "2026-11", "2027-01-01"},
		{"inflation-m", "2026-10", "2026-12-01"},
		{"rate-10y", "2026-12", "2027-01-01"},
	} {
		x := *byID[c.id]
		n, ok := periodOf(x.Step, c.period)
		if got := time.UnixMilli(knownAt(x, n)).UTC().Format(time.DateOnly); !ok || got != c.want {
			t.Errorf("%s of %s: %s, want %s", c.id, c.period, got, c.want)
		}
	}
}

func TestFigureForScripts(t *testing.T) {
	now := today
	s := open(t, &scripted{fails: map[string]bool{CentralBanks: true}}, t.TempDir(), &now)
	ctx := context.Background()
	for _, name := range []string{"gdp", "GDP", "inflation-m", "IRYY"} {
		list, err := s.Figure(ctx, "de", name)
		if err != nil || len(list) != 2 || list[0].V != 18 || list[1].V != 20 {
			t.Fatalf("%s: %v, %v", name, list, err)
		}
		for _, p := range list {
			if p.T > now.UnixMilli() {
				t.Errorf("%s: %v counts from %v, after it was read", name, p.V, time.UnixMilli(p.T))
			}
		}
	}
	for _, c := range [][2]string{{"DE", "NFP"}, {"XX", "gdp"}, {"", "GDP"}, {"DE", "../x"}, {"EU", "GDP"}, {"FR", "gdp"}} {
		if _, err := s.Figure(ctx, c[0], c[1]); !errors.Is(err, macro.ErrNone) {
			t.Errorf("%v: %v", c, err)
		}
	}
	if _, err := s.Figure(ctx, "US", "INTR"); err == nil || errors.Is(err, macro.ErrNone) {
		t.Errorf("a silent office: %v", err)
	}
}
