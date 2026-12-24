package alerts

import (
	"testing"
	"time"
)

// split4 is an alert that fires below a line at 480, after a split 4:1 nobody has
// answered on the chart: the alert waits at 120, the line stands at 480.
func split4(t *testing.T) (*bench, *firings, Alert) {
	b, l := waits(t)
	b.bars = nil
	b.splitting(fourForOne())
	a := b.create(on("US:SPY", "", TriggerOnce, atLine(OpLess, 480)))
	b.goes("US:SPY", 0, 500, splitOpen, 125.1)
	b.settled()
	b.stands(a.ID, "after the split", 120)
	return b, l, a
}

// A line that is dragged to the new prices and brought back by Undo is behind the
// split again, as it was.
func TestALineDraggedAfterASplitAndUndone(t *testing.T) {
	b, l, a := split4(t)
	for i, c := range []struct {
		when    string
		p, want float64
	}{
		{"dragged", 121, 121}, {"undone", 480, 120}, {"done again", 121, 121}, {"dragged on", 100, 100}, {"undone twice", 480, 120},
		{"dragged a little", 472, 118}, {"and far", 122, 122}, {"undone once", 472, 118}, {"undone", 480, 120},
	} {
		if i == 4 {
			b.reopen() // it is kept over a restart
			b.listens(l, 150*time.Millisecond, 150*time.Millisecond)
		}
		b.FollowDrawings(lineDoc, int64(i+1), lineAt(i+2, c.p, ""), false)
		b.stands(a.ID, c.when, c.want)
		b.goes("US:SPY", float64(splitOpen+60*(i+1)), 125.1)
	}
	l.want(t, "dragged and undone", 0)
	b.goes("US:SPY", splitOpen+3600, 119)
	b.settled()
	l.want(t, "below the line", 1)
}

// A price of the old shares may also be one of the new ones, days later.
func TestALineAtItsOldPriceLongAfter(t *testing.T) {
	b, _, a := split4(t)
	b.FollowDrawings(lineDoc, 1, lineAt(2, 121, ""), false)
	b.later.Add(keepMoves + 60)
	b.FollowDrawings(lineDoc, 2, lineAt(3, 480, ""), false)
	b.stands(a.ID, "dragged there on purpose", 480)
}

// An alert that was deleted comes back as it was, and its line goes on behind the split.
func TestAnAlertBroughtBackAfterASplit(t *testing.T) {
	again := map[string]func(*bench, Alert) string{
		"Undo": func(b *bench, a Alert) string {
			if err := b.Delete(a.ID); err != nil {
				b.t.Fatal(err)
			}
			in := a.input()
			in.PricedAt = a.pricedAt()
			return b.create(in).ID
		},
		"a backup": func(b *bench, a Alert) string {
			saved := b.Save(false)
			if err := b.Delete(a.ID); err != nil {
				b.t.Fatal(err)
			}
			if refused, err := b.PutBack(saved, nil); err != nil || len(refused) > 0 {
				b.t.Fatal(refused, err)
			}
			return a.ID
		},
	}
	for name, back := range again {
		t.Run(name, func(t *testing.T) {
			b, l, a := split4(t)
			id := back(b, b.get(a.ID))
			b.stands(id, "back", 120)
			b.FollowDrawings(lineDoc, 1, lineAt(2, 480, ""), false)
			b.stands(id, "its line has another colour", 120)
			b.goes("US:SPY", splitOpen+60, 125.1)
			l.want(t, "brought back", 0)
		})
	}
}

// On the day of the split, before its first price: what comes back has the prices of
// before, not those of now.
func TestAnAlertBroughtBackBeforeTheFirstPrice(t *testing.T) {
	b, l := waits(t)
	b.bars = nil
	b.splitting(fourForOne())
	a := b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossingDown, 480)))
	b.goes("US:SPY", 0, 500)
	b.later.Store(splitDay + 600)
	in := a.input()
	in.PricedAt = a.pricedAt()
	if err := b.Delete(a.ID); err != nil {
		t.Fatal(err)
	}
	a = b.create(in)
	b.OnKnownQuote("US:SPY", 500, time.Now()) // as the hub does after each change
	b.goes("US:SPY", splitOpen, 125.1)
	b.settled()
	l.want(t, "the split", 0)
	if got := values(b.get(a.ID)); got[0] != 120 {
		t.Errorf("waits at %v, want 120", got)
	}
}

// Of what a request says of splits nothing is taken that cannot be.
func TestSplitsOfARequest(t *testing.T) {
	now := testStart.Unix()
	d := Drawing{Shape: "", Points: []Anchor{{T: 1, P: 480}}}
	d.putBack(&Drawing{
		Splits: []Lag{{Split: Split{At: now - 60, New: 4, Old: 1}}, {Split: Split{At: now + 60, New: 4, Old: 1}}, {Split: Split{At: now - 60, New: 4}}, {Split: Split{At: now - 60, New: -4, Old: 1}}, {Split: Split{At: 1, New: 50, Old: 1}}, {Split: Split{At: now - 60, New: 1e9, Old: 1}}},
		Moves:  []Move{{At: now + 60, Points: d.Points}, {At: now - 60}, {At: now - 60, Points: d.Points}},
		Marked: now + 60,
	}, now)
	if len(d.Splits) != 1 || d.Splits[0].New != 4 || len(d.Moves) != 1 || d.Marked != 0 {
		t.Errorf("%+v", d)
	}
}
