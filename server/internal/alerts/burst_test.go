package alerts

import (
	"context"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

func TestAPositionAfterALongGap(t *testing.T) {
	b := newBench(t)
	b.bars = flat(5, 101)
	b.create(on("US:SPY", "1m", TriggerBarClose, position("long", 100, 110, 95)))
	b.tick(0, 101)
	for i := 1; i < 100; i++ {
		p := 101 - 2*float64(i%2)
		b.bar(i, p, p, p, p)
	}
	if n := len(b.judgeBars()); n != maxEvents {
		t.Errorf("%d told at once, want %d", n, maxEvents)
	}
}

type counting struct {
	provider.Provider
	now, most atomic.Int32
}

func (f *counting) Klines(context.Context, string, string, int64, int) ([]provider.Bar, error) {
	n := f.now.Add(1)
	defer f.now.Add(-1)
	for m := f.most.Load(); n > m && !f.most.CompareAndSwap(m, n); m = f.most.Load() {
	}
	time.Sleep(5 * time.Millisecond)
	return []provider.Bar{{T: testStart.UnixMilli(), O: 1, H: 1, L: 1, C: 7}}, nil
}

func TestManyTimesInOneSecond(t *testing.T) {
	b := newBench(t)
	f := &counting{}
	var err error
	if b.Manager.bars, err = bars.NewStore(f, bars.Config{Now: func() time.Time { return b.at }}); err != nil {
		t.Fatal(err)
	}
	at := testStart.Add(time.Hour).Unix()
	for i := range 100 {
		b.create(on(fmt.Sprintf("US:A%c%c", 'A'+i/26, 'A'+i%26), "", TriggerOnce, reaches(at)))
	}
	fired := b.wait(time.Hour)
	if len(fired) != 100 || f.most.Load() > pricesAtOnce {
		t.Errorf("%d told, %d prices asked for at once", len(fired), f.most.Load())
	}
	for _, e := range fired {
		if e.Price != 7 {
			t.Fatalf("%+v", e)
		}
	}
}

// What the clock looks after is no reason to plan all the others anew.
func TestATimeLeavesTheOthersAlone(t *testing.T) {
	b := newBench(t)
	b.bars = flat(5, 101)
	b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 500)))
	b.create(on("US:SPY", "", TriggerOnce, reaches(testStart.Unix()+60)))
	was := b.quotes["US:SPY"][0]
	if fired := b.wait(time.Minute); len(fired) != 1 || b.quotes["US:SPY"][0] != was {
		t.Errorf("%d told, planned anew: %v", len(fired), b.quotes["US:SPY"][0] != was)
	}
}
