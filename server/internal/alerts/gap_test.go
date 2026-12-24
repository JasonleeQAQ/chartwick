package alerts

import (
	"testing"
	"time"

	"chartwick/internal/provider"
)

// gapped is a bench that looks into gaps, and lists what fires.
func gapped(t *testing.T) (*bench, *[]LogEntry) {
	b := newBench(t)
	b.bars = flat(30, 100)
	var told []LogEntry
	b.watch(&told)
	return b, &told
}

func (b *bench) watch(told *[]LogEntry) {
	b.impatient(gapPatience, gapAgain)
	b.SetCallbacks(Callbacks{OnFired: func(e LogEntry, _ Alert) { *told = append(*told, e) }})
}

// impatient has the bench look into gaps, with less time for it.
func (b *bench) impatient(patience, again time.Duration) {
	b.Manager.mu.Lock()
	defer b.Manager.mu.Unlock()
	b.Manager.filling, b.Manager.gapPatience, b.Manager.gapAgain = map[string]*waiting{}, patience, again
}

// comes is a price after so many seconds, with what is looked into done.
func (b *bench) comes(after time.Duration, price float64) {
	b.t.Helper()
	b.setClock(testStart.Add(after))
	b.OnQuote("US:SPY", price)
	for end := time.Now().Add(5 * time.Second); ; {
		b.Manager.mu.Lock()
		busy := len(b.Manager.filling)
		b.Manager.mu.Unlock()
		if busy == 0 {
			return
		}
		if time.Now().After(end) {
			b.t.Fatal("the gap was never filled")
		}
		time.Sleep(time.Millisecond)
	}
}

func (b *bench) minute(n int, low, high float64) {
	b.bars = append(b.bars, provider.Bar{T: testStart.UnixMilli() + int64(n)*60_000, O: 100, H: high, L: low, C: 100, V: 1})
}

// While the program was off the price went to the level and back.
func TestLevelTouchedWhileOff(t *testing.T) {
	b, told := gapped(t)
	b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 105)))
	far := b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 120)))
	b.comes(10*time.Second, 100)
	b.reopen()
	b.watch(told)
	b.minute(1, 99, 101)
	b.minute(2, 99, 106)
	for i := 3; i < 20; i++ {
		b.minute(i, 99, 101)
	}
	b.comes(20*time.Minute, 100)
	if len(*told) != 1 {
		t.Fatalf("told %+v", *told)
	}
	e := (*told)[0]
	touched := testStart.Add(2 * time.Minute).Unix()
	if e.Level != 105 || e.BarTime != touched || e.DueAt != touched || e.FiredAt != b.at.Unix() {
		t.Errorf("got %+v", e)
	}
	if l := b.Log(10); len(l) != 1 || l[0].DueAt != touched {
		t.Errorf("log %+v", l)
	}
	if a := b.get(far.ID); a.Status != StatusActive || a.TriggerCount != 0 {
		t.Errorf("the other one: %+v", a)
	}
	b.comes(40*time.Minute, 104) // and never again
	if len(*told) != 1 {
		t.Errorf("told twice: %+v", *told)
	}
}

// What was told before the gap is not told again after it, though the minute it
// happened in is looked at once more.
func TestNothingTwiceAfterAGap(t *testing.T) {
	b, told := gapped(t)
	b.create(on("US:SPY", "", TriggerEvery, cond(OpCrossing, 105)))
	b.comes(5*time.Second, 100)
	b.comes(70*time.Second, 106)
	b.comes(80*time.Second, 104)
	if len(*told) != 2 {
		t.Fatalf("told %+v", *told)
	}
	b.minute(1, 100, 107)
	for i := 2; i < 10; i++ {
		b.minute(i, 99, 101)
	}
	b.comes(10*time.Minute, 101)
	if len(*told) != 2 {
		t.Errorf("told again: %+v", (*told)[2:])
	}
}

// A price that jumps over the level at the open is a crossing, once.
func TestJumpAtTheOpen(t *testing.T) {
	b, told := gapped(t)
	b.create(on("US:SPY", "", TriggerPerMinute, cond(OpCrossingUp, 105)))
	b.comes(5*time.Second, 100)
	b.bars = append(b.bars, provider.Bar{T: testStart.UnixMilli() + 17*3_600_000, O: 108, H: 109, L: 107, C: 108.5, V: 1})
	b.comes(17*time.Hour+30*time.Second, 108.5)
	if len(*told) != 1 || (*told)[0].DueAt != 0 {
		t.Fatalf("told %+v", *told)
	}
}

// An alert that was made or switched on during a minute has nothing to do with
// what the price did before in it.
func TestGapFromTheMomentItWasMade(t *testing.T) {
	b, told := gapped(t)
	b.setClock(testStart.Add(65 * time.Second))
	b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 105)))
	b.comes(70*time.Second, 100)
	b.minute(1, 99, 106)
	b.minute(2, 99, 101)
	b.comes(9*time.Minute, 100)
	if len(*told) != 0 {
		t.Errorf("told %+v", *told)
	}
}
