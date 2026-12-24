package alerts

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"testing"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// daily are bars of a day each at these closes, the last one of the day so many
// after the start's. Each opens where it closes.
func daily(last int, closes ...float64) []provider.Bar {
	var out []provider.Bar
	open := time.Date(2026, 12, 16, 14, 30, 0, 0, time.UTC)
	for i, c := range closes {
		day := open.AddDate(0, 0, last-(len(closes)-1-i))
		out = append(out, provider.Bar{T: day.UnixMilli(), O: c, H: c, L: c, C: c, V: 1e6})
	}
	return out
}

// sees has the alerts on SPY's days judged on list as the source gives it now, at
// an hour (UTC) of its last day; the days before may be others than they were.
func (b *bench) sees(hour int, list []provider.Bar) {
	b.t.Helper()
	b.of = map[string][]provider.Bar{"1d": list}
	last := time.UnixMilli(list[len(list)-1].T).UTC()
	b.later.Store(int64(time.Date(last.Year(), last.Month(), last.Day(), hour, 0, 0, 0, time.UTC).Sub(b.at) / time.Second))
	store, err := bars.NewStore(feed{b: b}, bars.Config{Now: b.Manager.now})
	if err != nil {
		b.t.Fatal(err)
	}
	series, err := provider.ResolveSeries(b.mapper, "US:SPY", "1D", "")
	if err != nil {
		b.t.Fatal(err)
	}
	b.of[series.Interval] = list
	if _, _, err := store.Get(context.Background(), series.Symbol, series.Interval, 0, bars.DefaultLimit); err != nil {
		b.t.Fatal(err)
	}
	b.Manager.bars = store
	b.OnBars(context.Background(), series, 0)
}

const closed = 22 // after the close in New York, UTC

// An alert that only looks at whole days has its number turned as well, whether the
// source has put the older bars at the new prices or not.
func TestSplitForClosedBars(t *testing.T) {
	for name, before := range map[string]float64{"the bars before are at the new prices": 125, "they are at the old ones": 500} {
		t.Run(name, func(t *testing.T) {
			b, l := waits(t)
			asked := b.splitting(fourForOne())
			below := b.create(on("US:SPY", "1D", TriggerBarClose, cond(OpCrossingDown, 480)))
			less := b.create(on("US:SPY", "1D", TriggerBarClose, cond(OpLess, 480)))
			up := b.create(on("US:SPY", "1D", TriggerBarClose, cond(OpCrossingUp, 510)))
			b.sees(closed, daily(0, 500, 500, 500))
			b.sees(16, daily(1, before, before, before, 125.1)) // while the day runs
			b.sees(closed, daily(1, before, before, before, 125.2))
			l.want(t, "the split itself", 0)
			for id, want := range map[string]float64{below.ID: 120, less.ID: 120, up.ID: 127.5} {
				if a := b.get(id); values(a)[0] != want || a.Hint == nil || a.Hint.Code != HintSplit {
					t.Errorf("waits at %v, want %v: %+v", values(a), want, a.Hint)
				}
			}
			// Never twice, whatever becomes of the bars and of the server.
			b.sees(closed, daily(1, 125, 125, 125, 125.2))
			b.reopen()
			b.listens(l, 150*time.Millisecond, 150*time.Millisecond)
			b.splitting(fourForOne())
			b.sees(closed, daily(1, before, before, before, 125.2))
			b.sees(closed, daily(1, 125, 125, 125, 125.2))
			if got := values(b.get(below.ID)); got[0] != 120 || *asked != 1 {
				t.Errorf("waits at %v, asked %d times", got, *asked)
			}
			l.want(t, "looked at again", 0)
			b.sees(closed, daily(2, before, before, before, 125.2, 119))
			for _, e := range l.want(t, "at the new price", 2) {
				if e.Level != 120 || e.Price != 119 {
					t.Errorf("told %+v", e)
				}
			}
		})
	}
}

// Prices came first: they have turned all alerts on the stock, and the bars are
// still those of before.
func TestSplitForBarsAfterPrices(t *testing.T) {
	b, l := waits(t)
	b.splitting(fourForOne())
	closes := b.create(on("US:SPY", "1D", TriggerBarClose, cond(OpCrossing, 480)))
	in := on("US:SPY", "1D", TriggerEvery, cond(OpCrossing, 502))
	in.Message = "{{volume}}" // has it judged on bars as they run
	running := b.create(in)
	b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossingDown, 400)))
	b.goes("US:SPY", 0, 500)
	b.sees(closed, daily(0, 500, 500, 500))
	b.goes("US:SPY", splitOpen, 125.1)
	b.settled()
	if got := []float64{values(b.get(closes.ID))[0], values(b.get(running.ID))[0]}; got[0] != 120 || got[1] != 125.5 {
		t.Fatalf("wait at %v", got)
	}
	b.of = nil
	b.sees(15, daily(0, 500, 500, 500)) // the day has begun and no bar of it has come
	b.sees(15, daily(1, 500, 500, 500, 125.2))
	b.sees(16, daily(1, 125, 125, 125, 125.2))
	l.want(t, "nothing has happened", 0)
	b.sees(17, daily(1, 125, 125, 125, 125.6))
	if e := l.want(t, "over 125.5", 1)[0]; e.AlertID != running.ID || e.Level != 125.5 {
		t.Errorf("told %+v", e)
	}
	b.sees(closed, daily(1, 125, 125, 125, 119))
	if e := l.want(t, "back, and below 120 at the close", 3)[2]; e.Price != 119 {
		t.Errorf("told %+v", e)
	}
}

// The day before the split was not looked at, and is still at its old prices.
func TestSplitAfterDaysNotSeen(t *testing.T) {
	b, l := waits(t)
	b.at = testStart.AddDate(0, 0, -2)
	b.splitting(fourForOne())
	b.create(on("US:SPY", "1D", TriggerBarClose, cond(OpCrossingDown, 480)))
	b.sees(closed, daily(-1, 500, 500, 500))
	b.sees(closed, daily(1, 500, 500, 500, 470, 121))
	if e := l.want(t, "470 was below 480", 1)[0]; math.Abs(e.Price-117.5) > 1e-9 || e.Level != 120 {
		t.Errorf("told %+v", e)
	}
}

// Without a split it is a day like any other.
func TestLeapOfADayThatIsNoSplit(t *testing.T) {
	b, l := waits(t)
	n := b.splitting()
	a := b.create(on("US:SPY", "1D", TriggerBarClose, cond(OpCrossingDown, 480)))
	b.sees(closed, daily(0, 500, 500, 500))
	b.sees(closed, daily(1, 500, 500, 500, 300))
	b.sees(closed, daily(1, 500, 500, 500, 300))
	l.want(t, "it fell", 1)
	if got := b.get(a.ID); values(got)[0] != 480 || got.Hint != nil || *n != 1 {
		t.Errorf("%v %+v, asked %d times", values(got), got.Hint, *n)
	}
}

// The states of 0.10.0 do not say which price a closed bar had.
func TestSplitForClosedBarsOfAnOlderVersion(t *testing.T) {
	b, l := waits(t)
	b.splitting(fourForOne())
	a := b.create(on("US:SPY", "1D", TriggerBarClose, cond(OpCrossingDown, 480)))
	b.sees(closed, daily(0, 500, 500, 500))
	b.Manager.mu.Lock()
	b.Manager.states[stateKey(a.ID, "US:SPY")].Last = 0
	b.Manager.mu.Unlock()
	b.sees(closed, daily(1, 125, 125, 125, 125.2))
	l.want(t, "the split itself", 0)
	if got := values(b.get(a.ID)); got[0] != 120 {
		t.Errorf("waits at %v", got)
	}
}

// After midnight the page has put a line at the new prices, and the last price is
// one of the day before: 500 is above 130 and says nothing.
func TestSplitOfALineBeforeTheFirstPrice(t *testing.T) {
	const doc = "l~US:SPY"
	day := testStart.Unix() + splitDay
	turned := fmt.Sprintf(`{"v":1,"items":[{"id":"d","tool":"hline","mod":6,"points":[{"t":1,"p":130}],"style":{},"splits":[{"at":%d,"new":4,"old":1}]}]}`, day)
	for _, trigger := range []string{TriggerOnce, TriggerEvery, TriggerPerMinute} {
		b, l := waits(t)
		b.bars = nil
		b.splitting(fourForOne())
		a := b.create(on("US:SPY", "", trigger, Condition{Left: price(), Op: OpGreater, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{DocID: doc, ID: "d", Tool: "hline", Mod: 5, Points: []Anchor{{T: 1, P: 520}}}}}))
		b.goes("US:SPY", 0, 500)
		b.later.Store(splitDay + 600)
		b.FollowDrawings(doc, 0, json.RawMessage(turned), false)
		b.OnKnownQuote("US:SPY", 500, time.Now()) // as the hub does after each change
		b.goes("US:SPY", splitDay+700, 500.2)
		b.settled()
		l.want(t, "at night", 0)
		b.goes("US:SPY", splitDay+34_200, 125.1)
		b.settled()
		l.want(t, "125.1 is not above 130", 0)
		if p := b.get(a.ID).Conditions[0].Right.Drawing.Points[0].P; p != 130 {
			t.Fatalf("the line is at %v", p)
		}
		b.goes("US:SPY", splitDay+34_260, 131)
		l.want(t, "131 is", 1)
	}
}
