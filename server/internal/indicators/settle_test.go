package indicators

import (
	"fmt"
	"testing"
	"time"

	"chartwick/internal/provider"
)

func TestWhenABarIsComplete(t *testing.T) {
	end := time.Date(2026, 12, 16, 15, 35, 0, 0, time.UTC).UnixMilli()
	late := time.Duration(0)
	e := NewEngine(nil, nil, nil, Config{Late: func(string, string) provider.Lateness { return provider.Lateness{Source: late} }})
	step := func(what string, end int64, after time.Duration, over bool) {
		t.Helper()
		if _, got := e.Settled("CME:NQ", "5m", end, end+after.Milliseconds()); got != over {
			t.Errorf("%s, %s after its end: complete %v", what, after, got)
		}
	}
	const five = 5 * 60_000
	step("a source that is not late", end, -time.Second, false)
	step("a source that is not late", end, 0, true)
	late = 10 * time.Minute
	step("once complete", end, time.Second, true)

	end += five
	step("a late source", end, time.Second, false)
	step("a late source", end-five, 5*time.Minute+time.Second, true) // there is a newer one
	late = 0
	step("the late one was asked for this bar", end, time.Minute, false)
	step("the late one was asked for this bar", end, 10*time.Minute, true)

	end += 3 * five
	step("not late again", end, 0, true)
	end += five
	step("not late again", end, -time.Minute, false)
	late = 15 * time.Minute
	step("late before it was complete", end, 0, false)
	late = 10 * time.Minute
	step("late before it was complete", end, 14*time.Minute, false)
	step("late before it was complete", end, 15*time.Minute, true)
	late = 1000 * time.Hour
	step("nobody is later than an hour", end+five, time.Hour, true)

	for i := range 5 * mostSettled {
		e.Settled(fmt.Sprint("US:", i), "5m", end, end+1)
	}
	if n := len(e.settler.bars); n > 2*mostSettled {
		t.Errorf("remembers %d series", n)
	}
}

// Without a word of the source in use its usual delay counts, and a day of an
// exchange has another minute.
func TestCompleteAsTheUsualSourceHasIt(t *testing.T) {
	e := NewEngine(nil, nil, nil, Config{})
	for _, c := range []struct {
		symbol, interval string
		after            time.Duration
	}{
		{"US:SPY", "5m", 0}, {"CME:NQ", "5m", 10 * time.Minute}, {"CBOE:VIX", "5m", 15 * time.Minute}, {"BTCUSDT", "1d", 0},
		{"US:SPY", "1d", time.Minute}, {"CME:NQ", "1d", 11 * time.Minute}, {"US:SPY/CME:NQ", "5m", 10 * time.Minute},
	} {
		end := BarEnd(c.symbol, c.interval, time.Date(2026, 12, 16, 15, 0, 0, 0, time.UTC).UnixMilli())
		if due, _ := e.Settled(c.symbol, c.interval, end, end); time.Duration(due-end)*time.Millisecond != c.after {
			t.Errorf("%s %s is complete %s after its end, want %s", c.symbol, c.interval, time.Duration(due-end)*time.Millisecond, c.after)
		}
	}
}
