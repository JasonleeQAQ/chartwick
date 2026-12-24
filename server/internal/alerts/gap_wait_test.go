package alerts

import (
	"context"
	"errors"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// firings is what fired, in the order it was told.
type firings struct {
	mu   sync.Mutex
	list []LogEntry
}

func (l *firings) all() []LogEntry {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Clone(l.list)
}

// waits is a bench that looks into gaps and is short of patience.
func waits(t *testing.T) (*bench, *firings) {
	b, l := newBench(t), &firings{}
	b.bars = flat(30, 100)
	b.listens(l, 150*time.Millisecond, 150*time.Millisecond)
	return b, l
}

func (b *bench) listens(l *firings, patience, again time.Duration) {
	b.impatient(patience, again)
	b.SetCallbacks(Callbacks{OnFired: func(e LogEntry, _ Alert) {
		l.mu.Lock()
		l.list = append(l.list, e)
		l.mu.Unlock()
	}})
}

// goes has prices come, each with its seconds after the start.
func (b *bench) goes(symbol string, prices ...float64) {
	for i := 0; i < len(prices); i += 2 {
		b.later.Store(int64(prices[i]))
		b.OnQuote(symbol, prices[i+1])
	}
}

// settled waits until nothing is looked at any more.
func (b *bench) settled() {
	b.t.Helper()
	b.until("the gap was never done with", func() bool {
		b.Manager.mu.Lock()
		defer b.Manager.mu.Unlock()
		return len(b.Manager.filling) == 0
	})
}

func (b *bench) until(what string, is func() bool) {
	b.t.Helper()
	for end := time.Now().Add(45 * time.Second); !is(); time.Sleep(time.Millisecond) {
		if time.Now().After(end) {
			b.t.Fatal(what)
		}
	}
}

func (l *firings) want(t *testing.T, what string, n int) []LogEntry {
	t.Helper()
	got := l.all()
	if len(got) != n {
		t.Fatalf("%s: told %d times, want %d: %+v", what, len(got), n, got)
	}
	return got
}

func hangs(ctx context.Context, _ string) error {
	<-ctx.Done()
	return ctx.Err()
}

// The review's run: a level that is touched and left within seconds, while the
// source of the minutes says nothing.
func TestTouchWhileTheMinutesAreAwaited(t *testing.T) {
	b, l := waits(t)
	b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 105)))
	b.goes("US:SPY", 0, 100)
	b.hold = hangs
	b.goes("US:SPY", 600, 100, 604, 106, 608, 100)
	b.settled()
	if e := l.want(t, "a silent source", 1)[0]; e.Price != 106 || e.Level != 105 {
		t.Errorf("got %+v", e)
	}
}

// The same where the minutes come and have the same touch in them.
func TestTouchBothWaitingAndInTheMinutes(t *testing.T) {
	for trigger, n := range map[string]int{TriggerOnce: 1, TriggerPerMinute: 1, TriggerEvery: 2} { // up, and down again
		b, l := waits(t)
		b.create(on("US:SPY", "", trigger, cond(OpCrossing, 105)))
		b.goes("US:SPY", 0, 100)
		for i := 1; i <= 10; i++ {
			b.minute(i, 99, map[bool]float64{true: 106.5, false: 101}[i == 10])
		}
		open := make(chan struct{})
		b.hold = func(ctx context.Context, _ string) error {
			select {
			case <-open:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		b.goes("US:SPY", 602, 100, 604, 106, 608, 100)
		close(open)
		b.settled()
		l.want(t, trigger, n)
	}
}

// Four symbols whose minutes hang and a fifth whose source answers: its turn
// comes, however long the others take, and its price does not wait for them.
func TestGapThatWaitsForItsTurn(t *testing.T) {
	b, l := waits(t)
	b.impatient(500*time.Millisecond, time.Second)
	hanging := []string{"US:AAPL", "US:MSFT", "US:NVDA", "US:TSLA"}
	for _, s := range append(slices.Clone(hanging), "US:SPY") {
		b.create(on(s, "", TriggerOnce, cond(OpCrossing, 105)))
		b.goes(s, 0, 100)
	}
	b.minute(1, 99, 101)
	b.minute(2, 99, 106)
	for i := 3; i <= 10; i++ {
		b.minute(i, 99, 101)
	}
	var busy atomic.Int32
	b.hold = func(ctx context.Context, symbol string) error {
		if symbol != "US:SPY" {
			busy.Add(1)
			return hangs(ctx, symbol)
		}
		select {
		case <-time.After(300 * time.Millisecond):
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	for _, s := range hanging {
		b.goes(s, 600, 100)
	}
	b.until("not all have a place", func() bool { return busy.Load() >= 4 })
	b.goes("US:SPY", 600, 100)
	b.settled()
	touched := testStart.Add(2 * time.Minute).Unix()
	if e := l.want(t, "the fifth", 1)[0]; e.Symbol != "US:SPY" || e.DueAt != touched || e.BarTime != touched {
		t.Errorf("got %+v", e)
	}
}

// failing is a source that says no until it is told to answer.
func (b *bench) failing() *atomic.Bool {
	answers := new(atomic.Bool)
	b.hold = func(context.Context, string) error {
		if !answers.Load() {
			return errors.New("no")
		}
		return nil
	}
	return answers
}

// Minutes that could not be had are looked at once more later. What was told in
// the meantime is not told again.
func TestGapLookedAtOnceMore(t *testing.T) {
	for name, c := range map[string]struct {
		trigger string
		high    float64   // in the minute the prices were missing in
		prices  []float64 // that come before the second look
		n       int
		due     bool // the last one is of the gap
	}{
		"touched and left":              {TriggerOnce, 106, []float64{600, 100}, 1, true},
		"every time":                    {TriggerEvery, 106, []float64{600, 100}, 1, true},
		"not touched":                   {TriggerEvery, 101, []float64{600, 100}, 0, false},
		"there when prices came again":  {TriggerEvery, 106, []float64{600, 106}, 1, false},
		"once, and touched again":       {TriggerOnce, 106, []float64{600, 100, 603, 106}, 1, false},
		"every time, and touched again": {TriggerEvery, 106, []float64{600, 100, 603, 106}, 2, true},
	} {
		t.Run(name, func(t *testing.T) {
			b, l := waits(t)
			b.create(on("US:SPY", "", c.trigger, cond(OpCrossing, 105)))
			b.goes("US:SPY", 0, 100)
			for i := 1; i <= 9; i++ {
				b.minute(i, 99, map[bool]float64{true: c.high, false: 101}[i == 4])
			}
			b.minute(10, 99, max(slices.Max(c.prices[1:2]), c.prices[len(c.prices)-1]))
			answers := b.failing()
			b.goes("US:SPY", c.prices...)
			b.until("the prices still wait", func() bool {
				b.Manager.mu.Lock()
				defer b.Manager.mu.Unlock()
				w := b.Manager.filling["US:SPY"]
				return w == nil || !w.held
			})
			answers.Store(true)
			b.settled()
			got := l.want(t, name, c.n)
			if c.n > 0 && (got[c.n-1].DueAt == testStart.Add(4*time.Minute).Unix()) != c.due {
				t.Errorf("got %+v", got[c.n-1])
			}
			b.goes("US:SPY", 660, c.prices[len(c.prices)-1])
			l.want(t, name+", later", c.n)
		})
	}
}

// What is still to be looked at outlasts a restart, however short.
func TestGapStillOwedAfterARestart(t *testing.T) {
	b, l := waits(t)
	b.impatient(50*time.Millisecond, time.Hour)
	b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 105)))
	b.goes("US:SPY", 0, 100)
	for i := 1; i <= 10; i++ {
		b.minute(i, 99, map[bool]float64{true: 106, false: 101}[i == 4])
	}
	answers := b.failing()
	b.goes("US:SPY", 600, 100)
	b.until("the price still waits", func() bool {
		b.Manager.mu.Lock()
		defer b.Manager.mu.Unlock()
		return !b.Manager.filling["US:SPY"].held
	})
	b.goes("US:SPY", 605, 101)
	l.want(t, "nothing known yet", 0)
	b.reopen()
	b.listens(l, 150*time.Millisecond, 150*time.Millisecond)
	answers.Store(true)
	b.goes("US:SPY", 615, 100)
	b.settled()
	if e := l.want(t, "after the restart", 1)[0]; e.DueAt != testStart.Add(4*time.Minute).Unix() {
		t.Errorf("got %+v", e)
	}
	b.reopen()
	b.listens(l, 150*time.Millisecond, 150*time.Millisecond)
	b.goes("US:SPY", 625, 100)
	b.settled()
	l.want(t, "after another", 1)
}

// An alert made while prices wait has nothing to do with those before it.
func TestAlertMadeWhilePricesWait(t *testing.T) {
	b, l := waits(t)
	b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 200)))
	b.goes("US:SPY", 0, 100)
	b.hold = hangs
	b.goes("US:SPY", 600, 100, 601, 106, 602, 100)
	b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 105)))
	b.goes("US:SPY", 603, 101)
	b.settled()
	l.want(t, "made after the touch", 0)
	b.goes("US:SPY", 610, 106)
	l.want(t, "and of what comes then", 1)
}

// Of a position each price is told of once: the entry by the first price after
// the gap, the target when the minutes come.
func TestPositionAfterAGap(t *testing.T) {
	b, l := waits(t)
	a := b.create(on("US:SPY", "", TriggerOnce, position("long", 105, 120, 90)))
	b.goes("US:SPY", 0, 100)
	for i := 1; i <= 10; i++ {
		b.minute(i, 99, map[bool]float64{true: 121, false: 104}[i == 4])
	}
	answers := b.failing()
	b.goes("US:SPY", 600, 106)
	b.until("the entry is not told", func() bool { return len(l.all()) > 0 })
	answers.Store(true)
	b.settled()
	got := l.want(t, "a position", 2)
	if !slices.Equal(got[0].Parts, []string{"entry"}) || !slices.Equal(got[1].Parts, []string{"target"}) || got[1].Level != 120 || got[1].DueAt != testStart.Add(4*time.Minute).Unix() {
		t.Errorf("got %+v", got)
	}
	b.goes("US:SPY", 660, 106, 663, 121) // the entry was the last of it, so the target counts anew
	if l.want(t, "the target after the entry", 3); b.get(a.ID).Status != StatusTriggered {
		t.Errorf("then it is %s", b.get(a.ID).Status)
	}
}

// The clock is set back to before the end of a gap: that is waited for, not
// asked for again and again.
func TestGapAndAClockThatIsSetBack(t *testing.T) {
	b, l := waits(t)
	b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 105)))
	b.goes("US:SPY", 0, 100)
	for i := 1; i <= 10; i++ {
		b.minute(i, 99, map[bool]float64{true: 106, false: 101}[i == 4])
	}
	answers := b.failing()
	b.goes("US:SPY", 600, 100)
	b.until("the price still waits", func() bool {
		b.Manager.mu.Lock()
		defer b.Manager.mu.Unlock()
		return !b.Manager.filling["US:SPY"].held
	})
	b.later.Store(300)
	answers.Store(true)
	before := b.asked.Load()
	time.Sleep(time.Second)
	if n := b.asked.Load() - before; n > 200 {
		t.Errorf("the clock was asked %d times in a second", n)
	}
	l.want(t, "before its time", 0)
	b.later.Store(601)
	b.settled()
	l.want(t, "when the clock has caught up", 1)
}
