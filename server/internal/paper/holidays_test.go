package paper

import (
	"encoding/json"
	"os"
	"testing"
	"time"

	"chartwick/internal/provider"
)

// Orders wait where the page says that the market is closed.
func TestClosedOnHolidays(t *testing.T) {
	raw, err := os.ReadFile("../alerts/testdata/hours.json")
	if err != nil {
		t.Fatal(err)
	}
	var want struct {
		Moments []struct {
			At string
			Is map[string]struct{ State string }
		}
	}
	if err := json.Unmarshal(raw, &want); err != nil || len(want.Moments) == 0 {
		t.Fatal(err)
	}
	for _, m := range want.Moments {
		at, err := time.Parse("2006-01-02T15:04Z", m.At)
		if err != nil {
			t.Fatal(err)
		}
		for sym, is := range m.Is {
			info, err := provider.StaticInfo(sym)
			if err != nil {
				t.Fatal(err)
			}
			h := scheduleOf(info)
			if got := h.Open(at.Unix(), true); got != (is.State != "closed") {
				t.Errorf("%s at %s: open %v, want %s", sym, m.At, got, is.State)
			}
			if got := h.Open(at.Unix(), false); info.Kind == "stock" && got != (is.State == "regular") {
				t.Errorf("%s at %s in regular hours: open %v, want %s", sym, m.At, got, is.State)
			}
		}
	}
	// An order for the day, given on Christmas Eve, ends at one o'clock.
	info, _ := provider.StaticInfo("US:NVDA")
	at := time.Date(2026, 12, 24, 15, 0, 0, 0, time.UTC).Unix()
	if got := scheduleOf(info).DayEnd(at, false); got != at+3*3600 {
		t.Errorf("a day order ends %s", time.Unix(got, 0).UTC())
	}
}
