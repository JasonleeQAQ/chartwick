package fixture

import (
	"context"
	"testing"
	"time"

	"chartwick/internal/events"
)

// A split a test makes is of today in New York, and of that stock only.
func TestASplitMadeByATest(t *testing.T) {
	p := New(time.Date(2027, 1, 28, 2, 0, 0, 0, time.UTC), 0) // still the 27th there
	desk := &NewsDesk{P: p}
	desk.Publish(Published{Code: "SPY", Split: "4:1"})
	for symbol, want := range map[string]int{"US:SPY": 1, "US:AAPL": 0} {
		found, err := EventSource{P: p, Desk: desk}.Events(context.Background(), symbol)
		if err != nil {
			t.Fatal(err)
		}
		got := 0
		for _, e := range found.Events {
			if e.Kind == events.Split && e.Date == "2027-01-27" && e.Ratio == "4:1" {
				got++
			}
		}
		if got != want {
			t.Errorf("%s: %d splits of today, want %d", symbol, got, want)
		}
	}
}
