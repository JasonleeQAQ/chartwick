package app

import (
	"slices"
	"testing"
	"time"

	"chartwick/internal/alerts"
	"chartwick/internal/markets"
)

// Every column of the companies' reports can have an alert, and every figure
// of an alert is one the table can work out.
func TestFiguresOfAlertsAreThoseOfTheTable(t *testing.T) {
	ids := alerts.FigureIDs()
	for id := range markets.Fundamental() {
		if !slices.Contains(ids, id) {
			t.Errorf("no alert on the column %s: a line in figureNames is missing", id)
		}
	}
	for _, id := range ids {
		if !markets.IsValuation(id) {
			t.Errorf("the table knows nothing of %s", id)
		}
	}
}

func TestSourceOfAFigure(t *testing.T) {
	for _, x := range [][3]string{
		{"pe", "", "SEC, Sina"}, {"pe", "quote", "Sina"}, {"cap", "", "Sina"}, {"fromHigh", "", "Sina"}, {"divYield", "", "Nasdaq"}, {"roe.t", "", "SEC"}, {"ps", "", "SEC, Sina"},
	} {
		if got := sourceOf(x[0], x[1]); got != x[2] {
			t.Errorf("%s from %q: %s, not %s", x[0], x[1], got, x[2])
		}
	}
}

func TestMonthOfAReport(t *testing.T) {
	if got := monthOf("2026-09-26"); got != "Sep 2026" {
		t.Error(got)
	}
	if got := monthOf(""); got != "" {
		t.Error(got)
	}
}

// Somebody trying many stocks in the editor has only the newest followed.
func TestLookKeepsFewStocks(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	v := &valuations{now: func() time.Time { return now }}
	for i := range 9 {
		now = now.Add(time.Second)
		v.look(string(rune('A' + i)))
	}
	if len(v.looked) != lookedMost {
		t.Fatalf("%d stocks", len(v.looked))
	}
	if _, ok := v.looked["I"]; !ok {
		t.Error("the newest is gone")
	}
	if _, ok := v.looked["A"]; ok {
		t.Error("the oldest is still there")
	}
}
