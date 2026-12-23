package derivs

import (
	"testing"
	"time"
)

// Reports are out on Friday afternoon, after a holiday on Monday.
func TestReleased(t *testing.T) {
	for tuesday, want := range map[string]string{
		"2026-12-15": "2026-12-18", "2026-01-20": "2026-01-23", // Martin Luther King's day was the Monday before
		"2026-12-22": "2026-12-28", "2026-11-24": "2026-11-30", "2025-07-01": "2025-07-07", "2025-06-17": "2025-06-23",
		"2020-06-16": "2020-06-19", "2026-06-30": "2026-07-06", // the 4th is a Saturday
	} {
		at, _ := time.Parse(time.DateOnly, tuesday)
		if got := time.UnixMilli(released(at)).UTC(); got.Format(time.DateOnly) != want || got.Hour() != 20 {
			t.Errorf("the report of %s is out on %s, want %s", tuesday, got, want)
		}
	}
}
