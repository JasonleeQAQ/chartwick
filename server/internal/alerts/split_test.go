package alerts

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"testing"
	"time"

	"chartwick/internal/provider"
)

const (
	splitDay  = 48_600 // midnight in New York, seconds after the start
	splitOpen = 63_000 // the first prices of the day after
)

func fourForOne() Split { return Split{At: testStart.Unix() + splitDay, New: 4, Old: 1} }

func (b *bench) splitting(list ...Split) *int {
	n := 0
	b.Manager.mu.Lock()
	defer b.Manager.mu.Unlock()
	b.Manager.splits = func(context.Context, string, time.Time) []Split { n++; return list }
	return &n
}

func values(a Alert) []float64 {
	var out []float64
	for _, c := range a.Conditions {
		for _, o := range []*Operand{c.Right, c.Right2} {
			if o != nil && o.Value != nil {
				out = append(out, *o.Value)
			}
		}
	}
	return out
}

func TestSplitOfAStock(t *testing.T) {
	for name, night := range map[string]bool{"no prices all night": false, "the last one repeated": true} {
		t.Run(name, func(t *testing.T) {
			b, l := waits(t)
			b.bars = nil
			b.splitting(fourForOne())
			below := b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossingDown, 480)))
			above := b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 502)))
			channel := b.create(on("US:SPY", "", TriggerOnce, cond(OpExiting, 450, 600)))
			percent := b.create(on("US:SPY", "1D", TriggerOnce, Condition{Left: price(), Op: OpMovingDownPct, Bars: 1, Right: number(5)}))
			other := b.create(on("US:AAPL", "", TriggerOnce, cond(OpCrossing, 480)))
			line := b.create(on("US:SPY", "", TriggerOnce, Condition{Left: price(), Op: OpCrossing, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{ID: "d", Tool: "hline", Points: []Anchor{{T: 1, P: 490}}}}}))
			b.goes("US:SPY", 0, 500)
			if night {
				for at := 60.0; at < splitOpen; at += 170 {
					b.goes("US:SPY", at, 500)
				}
				b.settled()
			}
			b.goes("US:SPY", splitOpen, 125.1)
			b.settled()
			l.want(t, "the split itself", 0)
			for _, c := range []struct {
				a    Alert
				want []float64
			}{{below, []float64{120}}, {above, []float64{125.5}}, {channel, []float64{112.5, 150}}, {percent, []float64{5}}, {other, []float64{480}}, {line, nil}} {
				a := b.get(c.a.ID)
				if got := values(a); len(got) != len(c.want) || len(got) > 0 && got[0] != c.want[0] || len(got) > 1 && got[1] != c.want[1] {
					t.Errorf("waits at %v, want %v", got, c.want)
				}
				if told := a.Hint != nil && a.Hint.Code == HintSplit; told != (c.a.ID != percent.ID && c.a.ID != other.ID) {
					t.Errorf("%v: says %+v", c.want, a.Hint)
				}
			}
			if d := b.get(line.ID).Conditions[0].Right.Drawing; d.Points[0].P != 122.5 {
				t.Errorf("the line is at %v", d.Points)
			}
			b.goes("US:SPY", splitOpen+10, 125.6)
			if e := l.want(t, "at the new price", 1)[0]; e.AlertID != above.ID || e.Level != 125.5 {
				t.Errorf("got %+v", e)
			}
			// Once only, and it is kept.
			b.reopen()
			if got := values(b.get(below.ID)); got[0] != 120 {
				t.Errorf("after a start at %v", got)
			}
		})
	}
}

// From the last price before the split to the first one after it a level can be
// crossed as on any other day.
func TestSplitWithACrossing(t *testing.T) {
	b, l := waits(t)
	b.bars = nil
	b.splitting(fourForOne())
	b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossingUp, 510)))
	b.goes("US:SPY", 0, 500, splitOpen, 130)
	b.settled()
	if e := l.want(t, "from 500 to 520 in the old shares", 1)[0]; e.Level != 127.5 || e.Price != 130 {
		t.Errorf("got %+v", e)
	}
}

// Nobody knows of a split: it is a price like any other, and asked about once.
func TestJumpThatIsNoSplit(t *testing.T) {
	other := fourForOne()
	other.New = 1.1
	old := fourForOne()
	old.At -= 30 * 86_400
	for name, list := range map[string][]Split{"none": nil, "another ratio": {other}, "one of last month": {old}} {
		b, l := waits(t)
		b.bars = nil
		n := b.splitting(list...)
		a := b.create(on("US:SPY", "", TriggerEvery, cond(OpCrossing, 480)))
		b.goes("US:SPY", 0, 500, splitOpen, 125)
		b.settled()
		l.want(t, name, 1)
		b.goes("US:SPY", splitOpen+5, 500, splitOpen+10, 125)
		b.settled()
		if got := b.get(a.ID); values(got)[0] != 480 || got.Hint != nil || *n != 1 {
			t.Errorf("%s: %v %+v, asked %d times", name, values(got), got.Hint, *n)
		}
	}
}

// An alert that is given another price afterwards says nothing of the split.
func TestSplitIsForgottenWithAnotherPrice(t *testing.T) {
	b, _ := waits(t)
	b.bars = nil
	b.splitting(fourForOne())
	a := b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossingDown, 480)))
	b.goes("US:SPY", 0, 500, splitOpen, 125)
	b.settled()
	if got, err := b.Patch(a.ID, []byte(`{"name":"x"}`)); err != nil || got.Hint == nil || values(got)[0] != 120 {
		t.Errorf("%+v %v", got, err)
	}
	if got, err := b.Patch(a.ID, []byte(`{"conditions":[{"left":{"type":"price"},"op":"crossing","right":{"type":"value","value":110}}]}`)); err != nil || got.Hint != nil {
		t.Errorf("%+v %v", got, err)
	}
}

// Alerts with and without the early hours are on one stock: it splits once for
// both of them, whichever price comes first, and also where the source tells of
// it only when the regular hours begin.
func TestSplitBeforeTheRegularHours(t *testing.T) {
	const regular = splitDay + 34_200
	for name, late := range map[string]bool{"known at four": false, "known at the open": true} {
		t.Run(name, func(t *testing.T) {
			b, l := waits(t)
			b.bars = nil
			if late {
				b.splitting()
			} else {
				b.splitting(fourForOne())
			}
			in := on("US:SPY", "", TriggerEvery, cond(OpCrossingDown, 480))
			day := b.create(in)
			in.Session = provider.SessionETH
			early := b.create(in)
			b.goes("US:SPY", 0, 500)
			b.OnAllDayQuote("US:SPY", 500)
			b.later.Store(splitOpen)
			b.OnAllDayQuote("US:SPY", 125)
			b.settled()
			n := 0
			if late {
				n = 1 // nobody could know
			}
			l.want(t, "at four", n)
			b.splitting(fourForOne())
			b.goes("US:SPY", regular, 126)
			b.settled()
			l.want(t, "at the open", n)
			for _, a := range []Alert{day, early} {
				if got := values(b.get(a.ID)); got[0] != 120 {
					t.Errorf("waits at %v", got)
				}
			}
			b.goes("US:SPY", regular+5, 119)
			b.OnAllDayQuote("US:SPY", 119)
			b.settled() // it is the first one for hours there
			l.want(t, "at the new price", n+2)
		})
	}
}

// The alert on a line goes on in the new shares at once; the line itself waits
// for its owner. Whatever the page then stores of it, nothing is divided twice.
func TestSplitOfALine(t *testing.T) {
	const doc = "layout~US:SPY"
	old := func(mod int, p float64, marks string) string {
		return fmt.Sprintf(`{"v":1,"items":[{"id":"d","tool":"hline","mod":%d,"points":[{"t":1,"p":%g}],"style":{}%s}]}`, mod, p, marks)
	}
	at := testStart.Unix() + splitDay
	turned := fmt.Sprintf(`,"splits":[{"at":%d,"new":4,"old":1}]`, at)
	otherDay := fmt.Sprintf(`,"splits":[{"at":%d,"new":4,"old":1}]`, at+86_400)
	left := fmt.Sprintf(`,"splits":[{"at":%d,"new":4,"old":1,"left":true}]`, at)
	for name, c := range map[string]struct {
		doc  string
		want float64
	}{
		"nothing stored":                {"", 120},
		"another colour":                {old(6, 480, ""), 120},
		"moved a little":                {old(6, 476, ""), 119},
		"moved by hand to where it is":  {old(6, 121, ""), 121},
		"turned by the page":            {old(6, 120, turned), 120},
		"turned, the day was corrected": {old(6, 120, otherDay), 120},
		"turned, then moved far away":   {old(7, 480, turned), 480},
		"left as it is, on purpose":     {old(6, 480, left), 480},
		"a document from before":        {old(4, 470, ""), 120},
		"marks that are none":           {old(6, 480, `,"splits":"x"`), 120},
		"marks with something else":     {old(6, 480, `,"splits":[1,{"at":"x"},null]`), 120},
	} {
		t.Run(name, func(t *testing.T) {
			b, l := waits(t)
			b.bars = nil
			b.splitting(fourForOne())
			below := Condition{Left: price(), Op: OpLess, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{DocID: doc, ID: "d", Tool: "hline", Mod: 5, Points: []Anchor{{T: 1, P: 480}}}}}
			a := b.create(on("US:SPY", "", TriggerOnce, below))
			b.goes("US:SPY", 0, 500)
			b.goes("US:SPY", splitOpen, 125.1)
			b.settled()
			l.want(t, "125.1 is not below the line that was at 480", 0)
			is := func(when string, want float64) {
				t.Helper()
				if got := b.get(a.ID).Conditions[0].Right.Drawing.Points[0].P; math.Abs(got-want) > 1e-9 {
					t.Errorf("%s: at %v, want %v", when, got, want)
				}
			}
			is("after the split", 120)
			if c.doc != "" {
				b.FollowDrawings(doc, 9, json.RawMessage(c.doc), false)
			}
			is("stored", c.want)
			b.reopen()
			if c.doc != "" {
				b.FollowDrawings(doc, 9, json.RawMessage(c.doc), false)
			}
			is("after a start", c.want)
		})
	}
}

// After midnight and before the first price the page may have turned a line for
// the split already, or its owner has dragged it to where it belongs.
func TestSplitOfALineThatIsTurnedAlready(t *testing.T) {
	const doc = "layout~US:SPY"
	day := testStart.Unix() + splitDay
	line := func(p float64, more string) string {
		return fmt.Sprintf(`{"v":1,"items":[{"id":"d","tool":"hline","mod":6,"points":[{"t":1,"p":%g}],"style":{}%s}]}`, p, more)
	}
	marked := func(at int64, more string) string {
		return fmt.Sprintf(`,"splits":[{"at":%d,"new":4,"old":1%s}]`, at, more)
	}
	for name, c := range map[string]struct {
		before, after string // the document as it comes before midnight, and after
		want          float64
	}{
		"turned by the page":                  {"", line(120, marked(day, "")), 120},
		"turned, the day was corrected":       {"", line(120, marked(day+86_400, "")), 120},
		"turned, then moved far away":         {"", line(300, marked(day, "")), 300},
		"left as it is, on purpose":           {"", line(480, marked(day, `,"left":true`)), 480},
		"dragged to where it belongs":         {"", line(120, ""), 120},
		"dragged to near there":               {"", line(131, ""), 131},
		"moved the day before, then dragged":  {line(300, ""), line(75, ""), 75},
		"another colour or name":              {"", line(480, ""), 120},
		"dragged a little at the old prices":  {"", line(476, ""), 119},
		"moved far the day before":            {line(200, ""), "", 50},
		"marked for a split of the last year": {"", line(480, marked(day-300*86_400, "")), 120},
	} {
		t.Run(name, func(t *testing.T) {
			b, l := waits(t)
			b.bars = nil
			b.splitting(fourForOne())
			at := Condition{Left: price(), Op: OpCrossingDown, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{DocID: doc, ID: "d", Tool: "hline", Mod: 5, Points: []Anchor{{T: 1, P: 480}}}}}
			a := b.create(on("US:SPY", "", TriggerOnce, at))
			b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 9000))) // has seen the price, whatever happens to the other
			b.goes("US:SPY", 0, 500)
			if c.before != "" {
				b.FollowDrawings(doc, 0, json.RawMessage(c.before), false)
			}
			b.later.Store(splitDay + 600)
			if c.after != "" {
				b.FollowDrawings(doc, 0, json.RawMessage(c.after), false)
				b.FollowDrawings(doc, 0, json.RawMessage(c.after), false)
			}
			if _, err := b.Patch(a.ID, []byte(`{"name":"Low"}`)); err != nil { // the page knows nothing of the moves
				t.Fatal(err)
			}
			b.reopen()
			b.listens(l, 150*time.Millisecond, 150*time.Millisecond)
			b.splitting(fourForOne())
			b.goes("US:SPY", splitOpen, 500*1.002/4)
			b.settled()
			l.want(t, "the split itself", 0)
			got := b.get(a.ID).Conditions[0].Right.Drawing.Points[0].P
			if math.Abs(got-c.want) > 1e-9 {
				t.Fatalf("at %v, want %v", got, c.want)
			}
			if c.after != "" {
				b.FollowDrawings(doc, 0, json.RawMessage(c.after), false)
				if got := b.get(a.ID).Conditions[0].Right.Drawing.Points[0].P; math.Abs(got-c.want) > 1e-9 {
					t.Errorf("after the next save at %v, want %v", got, c.want)
				}
			}
			if c.want < 125 {
				b.goes("US:SPY", splitOpen+1, c.want+0.1, splitOpen+2, c.want-0.1)
				l.want(t, "through the line on the chart", 1)
			}
		})
	}
}

// A price and a line that is turned already, in one alert: each goes on in its own way.
func TestSplitOfALineBesideAPrice(t *testing.T) {
	b, l := waits(t)
	b.bars = nil
	b.splitting(fourForOne())
	line := Condition{Left: price(), Op: OpCrossingDown, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{DocID: "l~US:SPY", ID: "d", Tool: "hline", Mod: 5, Points: []Anchor{{T: 1, P: 520}}}}}
	a := b.create(on("US:SPY", "", TriggerOnce, line, cond(OpLess, 560)))
	b.goes("US:SPY", 0, 500)
	b.later.Store(splitDay + 600)
	b.FollowDrawings("l~US:SPY", 0, json.RawMessage(`{"v":1,"items":[{"id":"d","tool":"hline","mod":6,"points":[{"t":1,"p":130}],"style":{}}]}`), false)
	b.OnKnownQuote("US:SPY", 500, time.Now())
	b.goes("US:SPY", splitOpen, 125)
	b.settled()
	l.want(t, "125 was below the line before too", 0)
	c := b.get(a.ID).Conditions
	if p := c[0].Right.Drawing.Points[0].P; p != 130 || *c[1].Right.Value != 140 {
		t.Errorf("at %v and %v", p, *c[1].Right.Value)
	}
	b.goes("US:SPY", splitOpen+1, 131, splitOpen+2, 129)
	l.want(t, "through the line", 1)
}

// The editor of the page sends the line as it is drawn.
func TestSplitOfALineThatIsEdited(t *testing.T) {
	b, _ := waits(t)
	b.bars = nil
	b.splitting(fourForOne())
	line := func(mod int64, p float64) Condition {
		return Condition{Left: price(), Op: OpCrossing, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{DocID: "l~US:SPY", ID: "d", Tool: "hline", Mod: mod, Points: []Anchor{{T: 1, P: p}}}}}
	}
	a := b.create(on("US:SPY", "", TriggerOnce, line(5, 480)))
	b.goes("US:SPY", 0, 500)
	b.goes("US:SPY", splitOpen, 125.1)
	b.settled()
	for _, c := range []struct {
		mod     int64
		p, want float64
	}{{5, 480, 120}, {5, 120, 120}, {5, 480, 120}, {8, 480, 120}, {9, 130, 130}} {
		in := on("US:SPY", "", TriggerOnce, line(c.mod, c.p))
		in.Conditions[0].Right.Drawing.Splits = []Lag{{Split: Split{At: 1, New: 50, Old: 1}}} // the page has no say in this
		got, err := b.Update(a.ID, in)
		if err != nil {
			t.Fatal(err)
		}
		if p := got.Conditions[0].Right.Drawing.Points[0].P; p != c.want {
			t.Errorf("version %d at %v: waits at %v, want %v", c.mod, c.p, p, c.want)
		}
	}
	fresh := b.create(on("US:SPY", "", TriggerOnce, Condition{Left: price(), Op: OpCrossing, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{ID: "e", Tool: "hline", Points: []Anchor{{T: 1, P: 480}}, Splits: []Lag{{Split: Split{At: 1, New: 50, Old: 1}}}}}}))
	if d := fresh.Conditions[0].Right.Drawing; d.Splits != nil || d.Points[0].P != 480 {
		t.Errorf("a new one: %+v", d)
	}
}

// On the day of the split, before its first price: only who changes the
// conditions may have typed a price in the new shares.
func TestSplitOfAnAlertThatWasTouched(t *testing.T) {
	bulk := func(actions ...string) func(*bench, string) {
		return func(b *bench, id string) {
			for _, x := range actions {
				if _, err := b.Bulk(x, []string{id}); err != nil {
					b.t.Fatal(err)
				}
			}
		}
	}
	patch := func(raw string) func(*bench, string) {
		return func(b *bench, id string) {
			if _, err := b.Patch(id, []byte(raw)); err != nil {
				b.t.Fatal(err)
			}
		}
	}
	for name, c := range map[string]struct {
		touch func(*bench, string)
		want  float64
	}{
		"another name":        {patch(`{"name":"Low"}`), 120},
		"another way to fire": {patch(`{"trigger":"once_per_minute"}`), 120},
		"off and on":          {bulk(ActionPause, ActionResume), 120},
		"also by push":        {bulk(ActionPush), 120},
		"named, off and on":   {func(b *bench, id string) { patch(`{"name":"Low"}`)(b, id); bulk(ActionPause, ActionResume)(b, id) }, 120},
		"another price":       {patch(`{"conditions":[{"left":{"type":"price"},"op":"crossing_down","right":{"type":"value","value":119}}]}`), 119},
		"another price, and named": {func(b *bench, id string) {
			patch(`{"conditions":[{"left":{"type":"price"},"op":"crossing_down","right":{"type":"value","value":119}}]}`)(b, id)
			patch(`{"name":"Low"}`)(b, id)
		}, 119},
	} {
		t.Run(name, func(t *testing.T) {
			b, l := waits(t)
			b.bars = nil
			b.splitting(fourForOne())
			a := b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossingDown, 480)))
			b.goes("US:SPY", 0, 500)
			b.later.Store(splitDay + 600)
			c.touch(b, a.ID)
			b.OnKnownQuote("US:SPY", 500, time.Now()) // as the hub does after each change
			b.reopen()                                // what is known of it is on the disk
			b.listens(l, 150*time.Millisecond, 150*time.Millisecond)
			b.splitting(fourForOne())
			b.goes("US:SPY", splitOpen, 125.1)
			b.settled()
			l.want(t, "the split itself", 0)
			if got := values(b.get(a.ID)); got[0] != c.want {
				t.Errorf("waits at %v, want %g", got, c.want)
			}
			// What it has been turned into stays, whatever is changed later.
			patch(`{"trigger":"once_per_bar"}`)(b, a.ID)
			b.carryOut("US:SPY", fourForOne(), 125.1)
			if got := values(b.get(a.ID)); got[0] != c.want {
				t.Errorf("turned twice: %v", got)
			}
		})
	}
}
