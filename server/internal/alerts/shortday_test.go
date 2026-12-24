package alerts

import (
	"context"
	"testing"
	"time"

	"chartwick/internal/provider"
)

// An alert at the close of a day comes when the session ends: at four, and on
// Christmas Eve at one. It comes once, whether the server restarts after it or
// runs through, and comes too when the server was off at the close.
func TestDayAlertsOnAShortDay(t *testing.T) {
	ny, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name       string
		day, close int
	}{{"a normal day", 23, 16}, {"Christmas Eve", 24, 13}} {
		at := func(hour, minute int) time.Time { return time.Date(2026, 12, c.day, hour, minute, 0, 0, ny) }
		day := func(d int, price float64) provider.Bar {
			return provider.Bar{T: time.Date(2026, 12, d, 9, 30, 0, 0, ny).UnixMilli(), O: price, H: price, L: price, C: price, V: 1}
		}
		begin := func() *bench {
			b := newBench(t)
			b.setClock(at(10, 0))
			b.bars = nil
			for _, d := range []int{14, 15, 16, 17, 18, 21, 22, 23} {
				if d < c.day {
					b.bars = append(b.bars, day(d, 100))
				}
			}
			b.bars = append(b.bars, day(c.day, 106)) // over the level since the morning
			b.create(on("TVC:SPX", "1d", TriggerBarClose, cond(OpGreater, 105)))
			return b
		}
		look := func(b *bench, when time.Time, want int, what string) {
			t.Helper()
			b.setClock(when)
			s, err := provider.ResolveSeries(b.mapper, "TVC:SPX", "1d", "")
			if err != nil {
				t.Fatal(err)
			}
			if got := len(b.OnBars(context.Background(), s, 0)); got != want {
				t.Errorf("%s, %s: fired %d times, want %d", c.name, what, got, want)
			}
		}

		b := begin()
		look(b, at(10, 1), 0, "in the morning")
		look(b, at(c.close-1, 59), 0, "a minute before the close")
		look(b, at(c.close, 2), 1, "after the close")
		look(b, at(c.close, 30), 0, "half an hour later")
		b.reopen()
		look(b, at(c.close+1, 0), 0, "after a restart")
		look(b, at(17, 30), 0, "in the evening")

		b = begin()
		look(b, at(10, 1), 0, "in the morning")
		b.reopen()
		look(b, at(c.close-1, 30), 0, "restarted before the close")
		b.reopen()
		look(b, at(c.close, 45), 1, "off at the close")
		look(b, at(17, 30), 0, "in the evening again")
	}
}
