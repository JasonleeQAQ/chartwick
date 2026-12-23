package calendar

import (
	"testing"
	"time"

	"chartwick/internal/events"
)

func TestAReportWithoutItsEarningsIsAskedForSooner(t *testing.T) {
	now := time.Date(2026, 12, 17, 1, 0, 0, 0, time.UTC)
	eps := 1.5
	reply := func(day string, eps *float64) events.Reply {
		return events.Reply{Symbol: "US:ZZAX", AsOf: now.Add(-4 * time.Hour).Unix(), Events: []events.Event{{Kind: events.Earnings, Date: "2026-09-16", EPS: new(float64)}, {Kind: events.Earnings, Date: day, EPS: eps}}}
	}
	for name, x := range map[string]struct {
		r    events.Reply
		want bool
	}{
		"out, no figure": {reply("2026-12-16", nil), true},
		"with it":        {reply("2026-12-16", &eps), false},
		"long out":       {reply("2026-12-10", nil), false},
	} {
		if got := stale(x.r, true, now); got != x.want {
			t.Errorf("%s: %v", name, got)
		}
	}
}
