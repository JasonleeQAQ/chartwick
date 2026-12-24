package alerts

import (
	"fmt"
	"testing"
)

// Saves of a document may arrive in another order than they were made: none
// from before takes an alert back to the drawing it had then.
func TestOldDrawingsAreNotFollowed(t *testing.T) {
	const doc = "l~US:SPY"
	line := func(mod int64, price float64, extend bool) string {
		return fmt.Sprintf(`{"v":1,"items":[{"id":"d1","tool":"trendline","mod":%d,"points":[{"t":1,"p":%g},{"t":2,"p":%g}],"style":{"extendR":%t}}],"gone":{}}`, mod, price, price, extend)
	}
	const none, deleted = `{"v":1,"items":[],"gone":{}}`, `{"v":1,"items":[],"gone":{"d1":40}}`
	made := func(t *testing.T) (*bench, string, func() Drawing) {
		b := newBench(t)
		b.bars = flat(50, 100)
		a := b.create(on("US:SPY", "1m", TriggerEvery, Condition{Left: price(), Op: OpCrossing, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{
			DocID: doc, ID: "d1", Tool: "trendline", ExtendRight: true, Points: []Anchor{{1, 105}, {2, 105}}, Mod: 20,
		}}}))
		return b, a.ID, func() Drawing { return *b.get(a.ID).Conditions[0].Right.Drawing }
	}
	type save struct {
		rev  int64
		data string
		anew bool
	}
	for name, c := range map[string]struct {
		saves  []save
		price  float64
		extend bool
		gone   bool
	}{
		"from before it was extended": {[]save{{4, line(10, 105, false), false}}, 105, true, false},
		"from before it was drawn":    {[]save{{4, none, false}}, 105, true, false},
		"its own version":             {[]save{{4, line(20, 105, true), false}}, 105, true, false},
		"moved since":                 {[]save{{4, line(30, 110, true), false}}, 110, true, false},
		"moved, then an old one":      {[]save{{5, line(30, 110, true), false}, {6, line(20, 105, true), false}}, 110, true, false},
		"an older revision":           {[]save{{5, line(30, 110, true), false}, {4, line(40, 90, true), false}}, 110, true, false},
		"deleted":                     {[]save{{5, deleted, false}}, 105, true, true},
		"deleted, then an old one":    {[]save{{6, deleted, false}, {5, line(30, 110, true), false}}, 105, true, true},
		"put back on purpose":         {[]save{{5, line(30, 110, true), false}, {6, line(10, 90, false), true}, {6, line(10, 90, false), false}}, 90, false, false},
		"without a number":            {[]save{{5, `{"items":[{"id":"d1","tool":"trendline","points":[{"t":1,"p":90},{"t":2,"p":90}],"style":{}}]}`, false}}, 90, false, false},
	} {
		t.Run(name, func(t *testing.T) {
			b, _, now := made(t)
			for _, s := range c.saves {
				b.FollowDrawings(doc, s.rev, []byte(s.data), s.anew)
			}
			if d := now(); d.Points[0].P != c.price || d.ExtendRight != c.extend || d.Gone != c.gone {
				t.Errorf("%+v", d)
			}
		})
	}
	t.Run("another colour is no other alert", func(t *testing.T) {
		b, id, now := made(t)
		state := func() *runState {
			b.Manager.mu.Lock()
			defer b.Manager.mu.Unlock()
			return b.states[stateKey(id, "US:SPY")]
		}
		was := state()
		b.FollowDrawings(doc, 4, []byte(line(30, 105, true)), false)
		if is := state(); was == nil || is != was {
			t.Error("its state began anew")
		}
		if d := now(); d.Mod != 30 {
			t.Errorf("%+v", d)
		}
	})
}
