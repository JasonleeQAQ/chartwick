package alerts

import (
	"testing"
	"time"
)

// An alert that is made while only a price of a session before is known says what it
// waits for, and is no error: a day would pass before the first price.
func TestANewAlertBeforeTheSession(t *testing.T) {
	ny, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	for name, c := range map[string]struct {
		at       time.Time
		outdated bool
		status   string
		hint     bool
	}{
		"at night":                       {time.Date(2027, 1, 26, 1, 0, 0, 0, ny), true, StatusActive, true},
		"on a Sunday":                    {time.Date(2027, 1, 24, 12, 0, 0, 0, ny), true, StatusActive, true},
		"right after the open":           {time.Date(2027, 1, 26, 9, 35, 0, 0, ny), true, StatusActive, true},
		"an hour after the open":         {time.Date(2027, 1, 26, 10, 30, 0, 0, ny), true, StatusError, false},
		"at night, and nothing is known": {time.Date(2027, 1, 26, 1, 0, 0, 0, ny), false, StatusError, false},
	} {
		t.Run(name, func(t *testing.T) {
			b := newBench(t)
			b.bars = nil
			b.later.Store(int64(c.at.Sub(testStart).Seconds()))
			a := b.create(on("US:SPY", "", TriggerOnce, cond(OpGreater, 100)))
			if c.outdated {
				b.OnOutdatedQuote("US:SPY")
			}
			b.mu.Lock()
			b.states[stateKey(a.ID, "US:SPY")].since = time.Now().Add(-patience - time.Second)
			told := b.troubles()
			b.mu.Unlock()
			got := b.get(a.ID)
			if h := got.Hint != nil && got.Hint.Code == HintSession; got.Status != c.status || h != c.hint {
				t.Errorf("%s, %+v, %+v", got.Status, got.Error, got.Hint)
			}
			if told == "" {
				t.Error("the pages are not told")
			}
			b.OnQuote("US:SPY", 99)
			if got := b.get(a.ID); got.Status != StatusActive || got.Hint != nil {
				t.Errorf("with a price: %s, %+v", got.Status, got.Hint)
			}
		})
	}
}
