package alerts

import (
	"encoding/json"
	"fmt"
	"math"
	"testing"
)

const lineDoc = "layout~US:SPY"

// lineAt is the document with the line d as the page stores it.
func lineAt(mod int, p float64, marks string) json.RawMessage {
	return json.RawMessage(fmt.Sprintf(`{"v":1,"items":[{"id":"d","tool":"hline","mod":%d,"points":[{"t":1,"p":%g}],"style":{}%s}]}`, mod, p, marks))
}

func atLine(op string, p float64) Condition {
	return Condition{Left: price(), Op: op, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{DocID: lineDoc, ID: "d", Tool: "hline", Mod: 1, Points: []Anchor{{T: 1, P: p}}}}}
}

func (b *bench) stands(id, when string, want float64) {
	b.t.Helper()
	if got := b.get(id).Conditions[0].Right.Drawing.Points[0].P; math.Abs(got-want) > 1e-9 {
		b.t.Errorf("%s: at %v, want %v", when, got, want)
	}
}

// Once it has been stored at the new prices a line may go wherever its owner drags it.
func TestALineDraggedFarAfterASplit(t *testing.T) {
	for name, c := range map[string]struct {
		x            Split
		by, far, was float64
	}{
		"2:1":  {Split{New: 2, Old: 1}, 240, 345, 480},
		"3:2":  {Split{New: 3, Old: 2}, 320, 400, 480},
		"4:1":  {Split{New: 4, Old: 1}, 121, 250, 480},
		"1:10": {Split{New: 1, Old: 10}, 4800, 900, 480},
	} {
		t.Run(name, func(t *testing.T) {
			b, _ := waits(t)
			b.bars = nil
			c.x.At = fourForOne().At
			b.splitting(c.x)
			a := b.create(on("US:SPY", "", TriggerOnce, atLine(OpCrossing, c.was)))
			b.goes("US:SPY", 0, 500, splitOpen, 500*c.x.Old/c.x.New)
			b.settled()
			b.stands(a.ID, "after the split", c.was*c.x.Old/c.x.New)
			b.FollowDrawings(lineDoc, 1, lineAt(2, c.was, ""), false)
			b.stands(a.ID, "another colour", c.was*c.x.Old/c.x.New)
			b.FollowDrawings(lineDoc, 2, lineAt(3, c.by, ""), false)
			b.stands(a.ID, "moved to where it belongs", c.by)
			b.reopen()
			b.FollowDrawings(lineDoc, 3, lineAt(4, c.far, ""), false)
			b.stands(a.ID, "dragged far", c.far)
		})
	}
}

// Two splits that nobody has answered on the chart; the line may have been moved
// by hand between them.
func TestTwoSplitsOfALine(t *testing.T) {
	first, second := fourForOne(), fourForOne()
	second.At, second.New = first.At+100*86_400, 2
	mark := func(list ...Split) string {
		s := ""
		for _, x := range list {
			s += fmt.Sprintf(`,{"at":%d,"new":%g,"old":%g}`, x.At, x.New, x.Old)
		}
		return `,"splits":[` + s[1:] + `]`
	}
	for name, c := range map[string]struct {
		doc  json.RawMessage
		want float64
	}{
		"another colour":                {lineAt(2, 480, ""), 60},
		"moved a little":                {lineAt(2, 472, ""), 59},
		"stands as between them":        {lineAt(2, 120, ""), 60},
		"by hand to where it belongs":   {lineAt(2, 61, ""), 61},
		"turned by the page":            {lineAt(2, 60, mark(first, second)), 60},
		"turned for the first one only": {lineAt(2, 120, mark(first)), 60},
	} {
		t.Run(name, func(t *testing.T) {
			b, l := waits(t)
			b.bars = nil
			b.splitting(first, second)
			a := b.create(on("US:SPY", "", TriggerOnce, atLine(OpCrossingDown, 480)))
			b.goes("US:SPY", 0, 500, splitOpen, 125.1)
			b.settled()
			b.goes("US:SPY", 100*86_400, 125.2, 100*86_400+splitOpen, 62.6)
			b.settled()
			l.want(t, "the splits", 0)
			b.stands(a.ID, "after both", 60)
			b.reopen()
			b.FollowDrawings(lineDoc, 1, c.doc, false)
			b.stands(a.ID, "stored", c.want)
			b.FollowDrawings(lineDoc, 1, c.doc, false)
			b.stands(a.ID, "stored once more", c.want)
		})
	}
}

// A line that is left at the old price is not "converted"; a price in the same alert is.
func TestHintOfALineThatWasLeft(t *testing.T) {
	x := fourForOne()
	mark := func(left bool) string {
		return fmt.Sprintf(`,"splits":[{"at":%d,"new":4,"old":1,"left":%v}]`, x.At, left)
	}
	for name, c := range map[string]struct {
		doc  json.RawMessage
		more []Condition
		want bool
	}{
		"not answered":            {lineAt(2, 480, ""), nil, true},
		"converted":               {lineAt(2, 120, mark(false)), nil, true},
		"left, or taken back":     {lineAt(2, 480, mark(true)), nil, false},
		"left, and a price by it": {lineAt(2, 480, mark(true)), []Condition{cond(OpLess, 9000)}, true},
	} {
		t.Run(name, func(t *testing.T) {
			b, _ := waits(t)
			b.bars = nil
			b.splitting(x)
			a := b.create(on("US:SPY", "", TriggerOnce, append([]Condition{atLine(OpCrossingDown, 480)}, c.more...)...))
			b.goes("US:SPY", 0, 500, splitOpen, 125.1)
			b.settled()
			b.FollowDrawings(lineDoc, 1, c.doc, false)
			if h := b.get(a.ID).Hint; (h != nil && h.Code == HintSplit) != c.want {
				t.Errorf("says %+v", h)
			}
		})
	}
}

// The answers of the page can be taken back, and given anew: the alert goes along
// each time, and without an answer waits at the new price again.
func TestAnswersTakenBack(t *testing.T) {
	x := fourForOne()
	mark := func(left bool) string {
		return fmt.Sprintf(`,"splits":[{"at":%d,"new":4,"old":1,"left":%v}]`, x.At, left)
	}
	b, _ := waits(t)
	b.bars = nil
	b.splitting(x)
	a := b.create(on("US:SPY", "", TriggerOnce, atLine(OpCrossing, 480)))
	b.goes("US:SPY", 0, 500, splitOpen, 125.1)
	b.settled()
	for i, c := range []struct {
		when  string
		p     float64
		marks string
		want  float64
	}{
		{"converted", 120, mark(false), 120},
		{"undone", 480, "", 120},
		{"left", 480, mark(true), 480},
		{"undone", 480, "", 120},
		{"left again", 480, mark(true), 480},
		{"and dragged", 500, mark(true), 500},
		{"converted from the menu", 125, mark(false), 125},
		{"dragged far", 300, mark(false), 300},
		{"back to the prices before", 1200, mark(true), 1200},
		{"undone", 300, mark(false), 300},
	} {
		b.FollowDrawings(lineDoc, int64(i+1), lineAt(i+2, c.p, c.marks), false)
		b.stands(a.ID, c.when, c.want)
	}
}
