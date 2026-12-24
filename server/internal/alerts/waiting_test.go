package alerts

import (
	"context"
	"testing"
	"time"
)

// The program stops in the seconds in which prices wait for the minutes before
// them. The next one judges them, whether the minutes come or not.
func TestPricesThatWaitedOutlastAStop(t *testing.T) {
	touched := testStart.Unix() + 604
	for name, c := range map[string]struct {
		trigger string
		answers bool
		n       int
	}{
		"a silent source":         {TriggerOnce, false, 1},
		"a silent source, twice":  {TriggerEvery, false, 2}, // up, and down again
		"minutes that have it":    {TriggerOnce, true, 1},
		"minutes that have it, 2": {TriggerEvery, true, 2},
	} {
		t.Run(name, func(t *testing.T) {
			b, l := waits(t)
			b.create(on("US:SPY", "", c.trigger, cond(OpCrossing, 105)))
			b.goes("US:SPY", 0, 100)
			for i := 1; i <= 12; i++ {
				b.minute(i, 99, map[bool]float64{true: 106, false: 101}[i == 10])
			}
			b.hold = hangs
			b.impatient(time.Minute, time.Minute)
			b.goes("US:SPY", 600, 100, 604, 106, 608, 100)
			b.Close()
			l.want(t, "before the stop", 0)
			if c.answers {
				b.hold = nil
			}
			b.open()
			b.later.Store(720)
			b.listens(l, 150*time.Millisecond, 150*time.Millisecond)
			b.resume()
			b.settled()
			got := l.want(t, "after the next start", c.n)
			if got[0].Price != 106 || got[0].DueAt != touched || got[0].FiredAt != testStart.Unix()+720 {
				t.Errorf("got %+v", got[0])
			}
			b.goes("US:SPY", 730, 100)
			b.settled()
			b.startAgain(l)
			l.want(t, "after another start", c.n)
		})
	}
}

// startAgain is a restart with nothing left that waits.
func (b *bench) startAgain(l *firings) {
	b.t.Helper()
	b.reopen()
	b.listens(l, 150*time.Millisecond, 150*time.Millisecond)
	if len(b.Manager.restored) != 0 {
		b.t.Error("prices wait that were judged")
	}
}

// The stop is a long one: what happened between the prices from before it and
// the first one after it is in the minutes, too.
func TestAStopBetweenPricesThatWait(t *testing.T) {
	b, l := waits(t)
	b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 105)))
	b.goes("US:SPY", 0, 100)
	for i := 1; i <= 30; i++ {
		b.minute(i, 99, map[bool]float64{true: 106, false: 101}[i == 20])
	}
	b.hold = hangs
	b.impatient(time.Minute, time.Minute)
	b.goes("US:SPY", 600, 100, 604, 101)
	open := make(chan struct{})
	b.Close()
	b.hold = func(ctx context.Context, _ string) error {
		select {
		case <-open:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	b.open()
	b.later.Store(1800)
	b.listens(l, time.Minute, 150*time.Millisecond)
	b.resume()
	b.goes("US:SPY", 1800, 100)
	l.want(t, "before the minutes are there", 0)
	close(open)
	b.settled()
	if e := l.want(t, "with the minutes", 1)[0]; e.DueAt != testStart.Add(20*time.Minute).Unix() {
		t.Errorf("got %+v", e)
	}
}
