package alerts

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"testing"
)

// anyLevel is a retracement from 100 to 200: its level 0 is at 200, 1 at 100.
func anyLevel(levels ...float64) Condition {
	at := testStart.Unix()
	return Condition{Left: price(), Op: OpCrossing, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{
		DocID: "main~US:SPY", ID: "f1", Tool: "fib", Points: []Anchor{{at, 100}, {at + 3600, 200}}, Levels: levels,
	}}}
}

func TestAnyLevelOfARetracement(t *testing.T) {
	for _, c := range []struct {
		name    string
		trigger string
		prices  []float64
		want    []string
		status  string
	}{
		{"once is the first one", TriggerOnce, []float64{155, 149, 160, 165}, []string{"[0.5]"}, StatusTriggered},
		{"every time", TriggerEvery, []float64{155, 149, 151, 165}, []string{"[0.5]", "[0.5]", "[0.382]"}, StatusActive},
		{"once a minute, each by itself", TriggerPerMinute, []float64{155, 149, 151, 165}, []string{"[0.5]", "[0.382]"}, StatusActive},
		{"several in one move", TriggerEvery, []float64{155, 130}, []string{"[0.5 0.618]"}, StatusActive},
	} {
		t.Run(c.name, func(t *testing.T) {
			b := newBench(t)
			a := b.create(on("US:SPY", "", c.trigger, anyLevel(0.618, 0.382, 0.5, 0.5)))
			if d := a.Conditions[0].Right.Drawing; !slices.Equal(d.Levels, []float64{0.382, 0.5, 0.618}) || d.Level == nil || *d.Level != 0.382 {
				t.Errorf("%+v", d)
			}
			if got := b.parts(c.prices...); !slices.Equal(got, c.want) {
				t.Errorf("%v, want %v", got, c.want)
			}
			if a = b.get(a.ID); a.Status != c.status || a.TriggerCount != len(c.want) {
				t.Errorf("%s after %d", a.Status, a.TriggerCount)
			}
		})
	}
}

func TestALevelSaysWhichOne(t *testing.T) {
	b := newBench(t)
	b.create(on("US:SPY", "", TriggerEvery, anyLevel(0.5, 0.618)))
	in := on("US:SPY", "", TriggerEvery, anyLevel(0.5, 0.618))
	in.Message = "{{ticker}} {{position.level}}"
	b.create(in)
	b.OnQuote("US:SPY", 155)
	fired := b.OnQuote("US:SPY", 130)
	if len(fired) != 2 || fired[0].Message != "SPY crossing Fibonacci level 0.5 (150) and 0.618 (138.2)" || fired[0].Level != 138.2 || fired[1].Message != "SPY 0.5, 0.618" {
		t.Fatalf("%+v", fired)
	}
}

func TestTheShownPriceOfALevel(t *testing.T) {
	for _, c := range []struct {
		symbol string
		price  float64
		want   string
	}{{"TVC:SPX", 6479.910036, "6479.91"}, {"US:SPY", 150, "150"}, {"US:SPY", 0.004, "0.004"}, {"FX:EURUSD", 1.0834567, "1.08346"}, {"NO:SUCH", 1.0834567, "1.0834567"}} {
		if got := shownPrice(c.symbol, c.price); got != c.want {
			t.Errorf("%s: %s, want %s", c.symbol, got, c.want)
		}
	}
}

// More than eight levels: each is known by itself, also over a restart.
func TestAllLevels(t *testing.T) {
	b := newBench(t)
	c := anyLevel(fibLevels...)
	c.Right.Drawing.Points[0].P, c.Right.Drawing.Points[1].P = 200, 100 // upwards: 4.618 is at 561.8, 4.764 at 576.4
	b.create(on("US:SPY", "", TriggerPerMinute, c))
	if got := b.parts(560, 570); !slices.Equal(got, []string{"[4.618]"}) {
		t.Fatalf("%v", got)
	}
	b.reopen()
	if got := b.parts(560, 580); !slices.Equal(got, []string{"[4.764]"}) { // the other one was told of a moment ago
		t.Errorf("%v", got)
	}
}

func TestLevelsAreFollowed(t *testing.T) {
	b := newBench(t)
	a := b.create(on("US:SPY", "", TriggerPerMinute, anyLevel(0.5, 0.618)))
	b.parts(155, 149) // told of 0.5
	follow := func(style string) *Drawing {
		at := testStart.Unix()
		b.FollowDrawings("main~US:SPY", 0, json.RawMessage(fmt.Sprintf(`{"drawings":[{"id":"f1","tool":"fib","points":[{"t":%d,"p":100},{"t":%d,"p":200}],"style":%s}]}`, at, at+3600, style)), false)
		return b.get(a.ID).Conditions[0].Right.Drawing
	}
	if d := follow(`{}`); !slices.Equal(d.Levels, []float64{0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236}) || *d.Level != 0.5 {
		t.Fatalf("as it comes: %+v", d)
	}
	// 0 and 4.236 are off, 1.272 is on and 0.236 is another one.
	if d := follow(`{"levels":{"l0":{"on":false},"l10":{"on":false},"l11":{"on":true},"l1":{"v":0.25},"l3":{"c":"#fff"},"l4":7,"x":{"on":true}}}`); !slices.Equal(d.Levels, []float64{0.25, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.618, 2.618, 3.618}) {
		t.Fatalf("changed: %+v", d)
	}
	if got := b.parts(151, 162); !slices.Equal(got, []string{"[0.382]"}) { // 0.5 was told of a moment ago
		t.Errorf("%v", got)
	}
	off := map[string]any{}
	for i := range fibLevels {
		off[fmt.Sprint("l", i)] = map[string]any{"on": false}
	}
	raw, _ := json.Marshal(map[string]any{"levels": off})
	if d := follow(string(raw)); len(d.Levels) != 10 {
		t.Errorf("none is shown: %+v", d)
	}
	// An alert on one level stays on it.
	one := anyLevel()
	level := 0.618
	one.Right.Drawing.Level = &level
	a = b.create(on("US:SPY", "", TriggerOnce, one))
	if d := follow(`{}`); d.Levels != nil || *d.Level != 0.618 {
		t.Errorf("%+v", d)
	}
}

// A version that knows nothing of several levels waits at one of them, and
// leaves the others where this one finds them.
func TestLevelsOverAnOlderVersion(t *testing.T) {
	b := newBench(t)
	a := b.create(on("US:SPY", "", TriggerOnce, anyLevel(0.5, 0.618)))
	written := forFile([]Alert{a})[0]
	if d := written.Conditions[0].Right.Drawing; d.Level == nil || *d.Level != 0.5 {
		t.Fatalf("%+v", d)
	}
	written.Conditions[0].Right.Drawing.Levels = nil // it does not write what it does not know
	raw, _ := json.Marshal(written)
	var back Alert
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatal(err)
	}
	if back.fromFile(); !reflect.DeepEqual(back.Conditions, a.Conditions) {
		t.Errorf("%+v\n%+v", back.Conditions[0].Right.Drawing, a.Conditions[0].Right.Drawing)
	}
}

func TestLevelsThatCannotBe(t *testing.T) {
	b := newBench(t)
	many := make([]float64, maxLevels+1)
	above := anyLevel(0.5)
	above.Op = OpGreater
	for name, in := range map[string]UpsertInput{
		"too many":     on("US:SPY", "", TriggerOnce, anyLevel(many...)),
		"none":         on("US:SPY", "", TriggerOnce, anyLevel()),
		"above them":   on("US:SPY", "", TriggerOnce, above),
		"with another": on("US:SPY", "", TriggerOnce, anyLevel(0.5), cond(OpGreater, 5)),
	} {
		if a, err := b.Create(in); !errors.Is(err, ErrInvalidAlert) {
			t.Errorf("%s: %+v %v", name, a, err)
		}
	}
}

// The levels of a drawing nobody has changed are not in its document: the page
// and the server must know the same ones.
func TestTheLevelsOfThePage(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "..", "..", "web", "src", "drawing", "tools", "fib.ts"))
	if err != nil {
		t.Skip("the page's sources are not here")
	}
	list := regexp.MustCompile(`(?s)FIB_LEVELS = makeLevels\(\[(.*?)\n\]\)`).FindSubmatch(src)
	if list == nil {
		t.Fatal("no list of levels in fib.ts")
	}
	var levels []float64
	shown := 0
	for i, m := range regexp.MustCompile(`\[([\d.]+), (true|false)`).FindAllSubmatch(list[1], -1) {
		v, _ := strconv.ParseFloat(string(m[1]), 64)
		levels = append(levels, v)
		if string(m[2]) == "true" {
			if shown++; shown != i+1 {
				t.Errorf("%v is shown after one that is not", v)
			}
		}
	}
	if !slices.Equal(levels, fibLevels) || shown != fibShown {
		t.Errorf("the page has %v, %d of them shown", levels, shown)
	}
}

// A split turns the drawing, and all its levels with it: the jump of the price
// is no way through them.
func TestAllLevelsInASplit(t *testing.T) {
	b, l := waits(t)
	b.bars = nil
	b.splitting(fourForOne())
	a := b.create(on("US:SPY", "", TriggerEvery, anyLevel(0.382, 0.5, 0.618))) // 161.8, 150, 138.2
	b.goes("US:SPY", 0, 155, splitOpen, 38.8)                                  // 155.2 in the old shares
	b.settled()
	l.want(t, "the split itself", 0)
	if d := b.get(a.ID).Conditions[0].Right.Drawing; d.Points[0].P != 25 || d.Points[1].P != 50 || !slices.Equal(d.Levels, []float64{0.382, 0.5, 0.618}) {
		t.Errorf("%+v", d)
	}
	b.goes("US:SPY", splitOpen+1, 37.4) // level 0.5 is at 37.5
	if e := l.want(t, "in the new shares", 1)[0]; !slices.Equal(e.Parts, []string{"0.5"}) || e.Level != 37.5 {
		t.Errorf("%+v", e)
	}
}
