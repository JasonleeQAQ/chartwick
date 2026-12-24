package alerts

import (
	"testing"
	"time"
)

// A price that was known before is where a new alert begins. Those that have
// seen prices have it behind them.
func TestAKnownPriceIsForNewAlerts(t *testing.T) {
	b, l := waits(t)
	seen := b.create(on("US:SPY", "", TriggerEvery, cond(OpCrossing, 495)))
	b.goes("US:SPY", 0, 500)
	b.goes("US:SPY", 1, 501)

	b.OnKnownQuote("US:SPY", 490, time.Now())
	b.goes("US:SPY", 2, 502)
	l.want(t, "back and forth", 0)

	above := b.create(on("US:META", "", TriggerOnce, cond(OpGreater, 80)))
	crossing := b.create(on("US:META", "", TriggerOnce, cond(OpCrossing, 105)))
	b.OnKnownQuote("US:META", 100, time.Now())
	if a := b.get(above.ID); a.TriggerCount != 1 {
		t.Errorf("above it from the start: %+v", a)
	}
	b.OnKnownQuote("US:META", 110, time.Now()) // it has begun
	if a := b.get(crossing.ID); a.TriggerCount != 0 {
		t.Errorf("fired by a price that is no news: %+v", a)
	}
	b.goes("US:META", 3, 106)
	if a := b.get(crossing.ID); a.TriggerCount != 1 {
		t.Errorf("a new price: %+v", a)
	}

	// Of before it was made, and its own change tells it a newer one.
	before := time.Now().Add(-time.Second)
	late := b.create(on("US:AAPL", "", TriggerOnce, cond(OpGreater, 80)))
	b.OnKnownQuote("US:AAPL", 100, before)
	if a := b.get(late.ID); a.TriggerCount != 0 {
		t.Errorf("made after that price: %+v", a)
	}
	if a := b.get(seen.ID); a.TriggerCount != 0 {
		t.Errorf("%+v", a)
	}
}

// While it is asked whether a stock has split, the price of the old shares may
// be told once more: it is not judged against the prices in new ones.
func TestAKnownPriceWhileASplitIsAskedAbout(t *testing.T) {
	b, l := waits(t)
	b.bars = nil
	b.splitting(fourForOne())
	level := b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 660)))
	channel := b.create(on("US:SPY", "", TriggerOnce, cond(OpExiting, 560, 680)))
	b.goes("US:SPY", 0, 600)
	b.SetCallbacks(Callbacks{OnFired: b.callbacks().OnFired, OnChanged: func() { b.OnKnownQuote("US:SPY", 604, time.Now()) }})
	b.goes("US:SPY", splitOpen, 151.5)
	b.settled()
	l.want(t, "the split and an old price", 0)
	if v, w := values(b.get(level.ID)), values(b.get(channel.ID)); v[0] != 165 || w[0] != 140 || w[1] != 170 {
		t.Errorf("wait at %v and %v", v, w)
	}
	b.goes("US:SPY", splitOpen+1, 171)
	l.want(t, "a real one", 2)
}
