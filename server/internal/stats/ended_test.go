package stats

import (
	"testing"
	"time"
)

// A day counts as over with its last regular minute, on Christmas Eve at one.
func TestEnded(t *testing.T) {
	ny, _ := time.LoadLocation("America/New_York")
	for _, c := range []struct {
		symbol            string
		day, hour, minute int // of December 2026
		want              bool
	}{
		{"TVC:SPX", 23, 15, 59, false}, {"TVC:SPX", 23, 16, 0, true}, {"TVC:SPX", 24, 12, 59, false}, {"TVC:SPX", 24, 13, 0, true},
		{"US:NVDA", 24, 12, 59, false}, {"US:NVDA", 24, 13, 0, true}, {"CBOE:VIX", 24, 13, 0, false}, {"CBOE:VIX", 24, 13, 15, true},
		{"CME:NQ", 24, 13, 30, false}, {"CME:NQ", 24, 14, 0, true}, {"BITSTAMP:BTCUSD", 24, 23, 59, false},
	} {
		now := time.Date(2026, 12, c.day, c.hour, c.minute, 0, 0, ny)
		s := &Service{Now: func() time.Time { return now }}
		if got := s.ended(c.symbol, dateOf(now, ny), ny); got != c.want {
			t.Errorf("%s on the %dth at %02d:%02d: %v", c.symbol, c.day, c.hour, c.minute, got)
		}
	}
}
