package alerts

import (
	"context"
	"testing"
	"time"

	"chartwick/internal/provider"
)

// bothHours are an alert on the regular hours and one on all of them, which
// both stand at 500 before the split.
func (b *bench) bothHours() (day, early Alert) {
	b.t.Helper()
	in := on("US:SPY", "", TriggerOnce, cond(OpCrossingDown, 480))
	day = b.create(in)
	in.Session = provider.SessionETH
	early = b.create(in)
	b.goes("US:SPY", 0, 500)
	b.OnAllDayQuote("US:SPY", 500)
	return day, early
}

// answering has the source answer by f; asked gets a word with each question.
func (b *bench) answering(f func(context.Context) []Split) (asked chan struct{}) {
	asked = make(chan struct{}, 10)
	b.Manager.mu.Lock()
	defer b.Manager.mu.Unlock()
	b.Manager.splits = func(ctx context.Context, _ string, _ time.Time) []Split {
		asked <- struct{}{}
		return f(ctx)
	}
	return asked
}

// first has the first prices after the night come for both kinds of alerts, the
// one or the other a moment earlier.
func (b *bench) first(dayFirst bool, price float64) {
	list := []func(string, float64) []LogEntry{b.OnAllDayQuote, b.OnQuote}
	if dayFirst {
		list[0], list[1] = list[1], list[0]
	}
	for _, f := range list {
		f("US:SPY", price)
	}
}

func (b *bench) divided(t *testing.T, list ...Alert) {
	t.Helper()
	for _, a := range list {
		if a = b.get(a.ID); values(a)[0] != 120 || !a.Enabled || a.Hint == nil {
			t.Errorf("waits at %v, on %v, says %+v", values(a), a.Enabled, a.Hint)
		}
	}
}

// Both kinds get their first price after the split while the source is being
// asked: neither is judged before the answer.
func TestSplitWithBothHoursAtOnce(t *testing.T) {
	for name, c := range map[string]struct {
		dayFirst bool
		takes    time.Duration
	}{
		"regular hours first":          {true, 0},
		"regular hours first, slowly":  {true, 60 * time.Millisecond},
		"extended hours first":         {false, 0},
		"extended hours first, slowly": {false, 60 * time.Millisecond},
	} {
		t.Run(name, func(t *testing.T) {
			for range 5 {
				b, l := waits(t)
				b.bars = nil
				asked := b.answering(func(context.Context) []Split { time.Sleep(c.takes); return []Split{fourForOne()} })
				day, early := b.bothHours()
				b.later.Store(splitOpen)
				b.first(c.dayFirst, 126)
				b.settled()
				l.want(t, "the split itself", 0)
				b.divided(t, day, early)
				if len(asked) != 1 {
					t.Errorf("asked %d times", len(asked))
				}
				b.later.Store(splitOpen + 5)
				b.first(c.dayFirst, 119)
				b.settled()
				for _, e := range l.want(t, "at the new price", 2) {
					if e.Level != 120 {
						t.Errorf("%+v", e)
					}
				}
			}
		})
	}
}

// The second kind gets its price only after the answer.
func TestSplitWithTheOtherHoursLater(t *testing.T) {
	for _, dayFirst := range []bool{true, false} {
		b, l := waits(t)
		b.bars = nil
		asked := b.answering(func(context.Context) []Split { return []Split{fourForOne()} })
		day, early := b.bothHours()
		b.later.Store(splitOpen)
		one, other := b.OnQuote, b.OnAllDayQuote
		if !dayFirst {
			one, other = other, one
		}
		one("US:SPY", 126)
		b.settled()
		b.later.Store(splitOpen + 600)
		other("US:SPY", 127)
		b.settled()
		l.want(t, "the split itself", 0)
		b.divided(t, day, early)
		if len(asked) != 1 {
			t.Errorf("asked %d times", len(asked))
		}
	}
}

// A source that fails or does not answer in time: it is a price like any other
// for both of them, and none waits for good.
func TestSplitNobodyAnswersFor(t *testing.T) {
	for name, f := range map[string]func(context.Context) []Split{
		"it fails":     func(context.Context) []Split { return nil },
		"it is silent": func(ctx context.Context) []Split { <-ctx.Done(); return nil },
	} {
		for _, dayFirst := range []bool{true, false} {
			t.Run(name, func(t *testing.T) {
				b, l := waits(t)
				b.bars = nil
				asked := b.answering(f)
				b.bothHours()
				b.later.Store(splitOpen)
				b.first(dayFirst, 126)
				b.settled()
				for _, e := range l.want(t, "a fall", 2) {
					if e.Level != 480 {
						t.Errorf("%+v", e)
					}
				}
				if len(asked) != 1 {
					t.Errorf("asked %d times", len(asked))
				}
			})
		}
	}
}

// The program stops while both wait for the answer: the next one asks again.
func TestAStopWhileASplitIsAsked(t *testing.T) {
	for _, dayFirst := range []bool{true, false} {
		b, l := waits(t)
		b.bars = nil
		b.impatient(time.Minute, time.Minute)
		asked := b.answering(func(ctx context.Context) []Split { <-ctx.Done(); return nil })
		day, early := b.bothHours()
		b.later.Store(splitOpen)
		b.first(dayFirst, 126)
		<-asked
		b.Close()
		l.want(t, "before the stop", 0)
		b.open()
		b.listens(l, 150*time.Millisecond, 150*time.Millisecond)
		b.answering(func(context.Context) []Split { time.Sleep(20 * time.Millisecond); return []Split{fourForOne()} })
		b.resume()
		b.first(dayFirst, 126.5)
		b.settled()
		l.want(t, "after the next start", 0)
		b.divided(t, day, early)
	}
}

// Prices from before the split wait when the program stops; the first one after
// the next start is one of the new shares. It comes behind them, and is not
// judged with them.
func TestASplitBehindPricesThatWaited(t *testing.T) {
	for name, dayFirst := range map[string]bool{"regular hours first": true, "extended hours first": false} {
		t.Run(name, func(t *testing.T) {
			b, l := waits(t)
			b.bars = nil
			b.impatient(time.Minute, time.Minute)
			b.hold = hangs
			b.answering(func(context.Context) []Split { return nil })
			day, early := b.bothHours()
			b.later.Store(600)
			b.first(dayFirst, 499) // the minutes before it are being looked for
			b.Close()
			b.open()
			b.later.Store(splitOpen)
			b.listens(l, 150*time.Millisecond, 150*time.Millisecond)
			b.answering(func(context.Context) []Split { time.Sleep(20 * time.Millisecond); return []Split{fourForOne()} })
			b.resume()
			b.first(dayFirst, 126)
			b.settled()
			l.want(t, "the split itself", 0)
			b.divided(t, day, early)
			b.later.Store(splitOpen + 5)
			b.first(dayFirst, 119)
			b.settled()
			l.want(t, "at the new price", 2)
		})
	}
}

// Minutes of an earlier silence are still looked for, and its prices no longer
// wait, when the first price after the split comes.
func TestASplitWhileMinutesAreMissing(t *testing.T) {
	b, l := waits(t)
	b.bars = nil
	b.impatient(50*time.Millisecond, time.Minute)
	b.hold = hangs
	b.answering(func(context.Context) []Split { return []Split{fourForOne()} })
	day, early := b.bothHours()
	b.later.Store(splitOpen)
	b.first(true, 499) // the source repeats the last price of the day before
	b.until("the prices never went on", func() bool {
		b.Manager.mu.Lock()
		defer b.Manager.mu.Unlock()
		for _, w := range b.Manager.filling {
			if w.held {
				return false
			}
		}
		return len(b.Manager.filling) == 2
	})
	b.later.Store(splitOpen + 10)
	b.first(true, 126)
	b.until("they were never divided", func() bool { return values(b.get(day.ID))[0] == 120 })
	b.until("the prices never went on", func() bool {
		b.Manager.mu.Lock()
		defer b.Manager.mu.Unlock()
		for _, w := range b.Manager.filling {
			if w.held {
				return false
			}
		}
		return true
	})
	l.want(t, "the split itself", 0)
	b.divided(t, day, early)
}
