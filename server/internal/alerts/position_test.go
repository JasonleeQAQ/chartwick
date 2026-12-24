package alerts

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"
)

func position(tool string, entry, target, stop float64) Condition {
	at := testStart.Unix()
	return Condition{Left: price(), Op: OpCrossing, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{
		DocID: "main~US:SPY", ID: "p1", Tool: tool, Points: []Anchor{{at, entry}, {at + 3600, target}, {at + 3600, stop}},
	}}}
}

// parts are the prices told of, one text for each firing.
func (b *bench) parts(prices ...float64) []string {
	b.t.Helper()
	out := []string{}
	for _, p := range prices {
		b.setClock(b.at.Add(time.Second))
		for _, e := range b.OnQuote("US:SPY", p) {
			out = append(out, fmt.Sprint(e.Parts))
		}
	}
	return out
}

func TestAPositionIsWatchedAtThreePrices(t *testing.T) {
	for _, c := range []struct {
		name    string
		tool    string
		trigger string
		prices  []float64
		want    []string
		status  string
	}{
		{"entry, then target", "long", TriggerOnce, []float64{99, 101, 99.5, 101, 111, 109}, []string{"[entry]", "[target]"}, StatusTriggered},
		{"entry, then stop", "long", TriggerOnce, []float64{101, 100, 94}, []string{"[entry]", "[stop]"}, StatusTriggered},
		{"short", "short", TriggerOnce, []float64{101, 99, 89}, []string{"[entry]", "[target]"}, StatusTriggered},
		{"the target on the way to the entry", "long", TriggerOnce, []float64{112, 108, 112, 108, 99, 111}, []string{"[target]", "[entry]", "[target]"}, StatusTriggered},
		{"not entered yet", "long", TriggerOnce, []float64{99, 94, 99, 94}, []string{"[stop]"}, StatusActive},
		{"entry and stop in one move", "long", TriggerOnce, []float64{101, 90, 101}, []string{"[entry stop]"}, StatusTriggered},
		{"stop and entry in one move", "long", TriggerOnce, []float64{90, 101, 90}, []string{"[entry stop]", "[stop]"}, StatusTriggered},
		{"every time", "long", TriggerEvery, []float64{99, 101, 99, 111}, []string{"[entry]", "[entry]", "[entry target]"}, StatusActive},
		{"once a minute, each by itself", "long", TriggerPerMinute, []float64{99, 101, 99, 111}, []string{"[entry]", "[target]"}, StatusActive},
	} {
		t.Run(c.name, func(t *testing.T) {
			b := newBench(t)
			target, stop := 110.0, 95.0
			if c.tool == "short" {
				target, stop = 90, 105
			}
			a := b.create(on("US:SPY", "", c.trigger, position(c.tool, 100, target, stop)))
			if a.Type != TypeDrawing || a.Conditions[0].Right.Drawing.Shape != ShapePlan {
				t.Errorf("%+v", a)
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

func TestAPositionSaysWhichPrice(t *testing.T) {
	b := newBench(t)
	b.create(on("US:SPY", "", TriggerOnce, position("long", 100, 110, 95)))
	in := on("US:SPY", "", TriggerOnce, position("long", 100, 110, 95))
	in.Message = "{{ticker}} {{position.level}}"
	b.create(in)
	b.OnQuote("US:SPY", 101)
	fired := b.OnQuote("US:SPY", 99.5)
	if len(fired) != 2 || fired[0].Message != "SPY crossing entry 100 of the position" || fired[0].Level != 100 || *fired[0].Value != 99.5 || fired[1].Message != "SPY entry" {
		t.Fatalf("%+v", fired)
	}
	b.reopen() // what was told of is known after a restart
	if got := b.parts(101, 99, 111); !slices.Equal(got, []string{"[target]", "[target]"}) {
		t.Errorf("%v", got)
	}
}

func TestAPositionIsFollowed(t *testing.T) {
	b := newBench(t)
	a := b.create(on("US:SPY", "", TriggerOnce, position("long", 100, 110, 95)))
	b.parts(99, 101)
	at := testStart.Unix()
	b.FollowDrawings("main~US:SPY", 0, json.RawMessage(fmt.Sprintf(
		`{"drawings":[{"id":"p1","tool":"long","points":[{"t":%d,"p":100},{"t":%d,"p":110},{"t":%d,"p":98}],"style":{}}]}`, at, at+3600, at+3600)), false)
	if a = b.get(a.ID); a.Conditions[0].Right.Drawing.Points[2].P != 98 || a.Status != StatusActive {
		t.Fatalf("%+v", a)
	}
	// Only the stop was moved: the entry is not told of again.
	if got := b.parts(99.5, 101, 97.9); !slices.Equal(got, []string{"[stop]"}) {
		t.Errorf("%v", got)
	}
	if a = b.get(a.ID); a.Status != StatusTriggered {
		t.Errorf("%+v", a)
	}
}

func TestAPositionOnBars(t *testing.T) {
	b := newBench(t)
	b.bars = flat(5, 101)
	b.create(on("US:SPY", "1m", TriggerBarClose, position("long", 100, 110, 95)))
	b.tick(0, 101)
	b.bar(1, 101, 101, 99, 101) // a wick is no close
	b.bar(2, 101, 101, 99, 99)
	b.bar(3, 99, 111, 99, 111)
	b.bar(4, 111, 111, 111, 111)
	b.judgeBars()
	var got []string
	for _, e := range b.Log(0) {
		got = append(got, fmt.Sprint(e.Parts))
	}
	if !slices.Equal(got, []string{"[entry target]", "[entry]"}) { // the newest first
		t.Errorf("%v", got)
	}
}

func TestPositionsThatCannotBe(t *testing.T) {
	b := newBench(t)
	short := position("long", 100, 110, 95)
	short.Right.Drawing.Points = short.Right.Drawing.Points[:2]
	up := position("long", 100, 110, 95)
	up.Op = OpGreater
	channel := cond(OpEntering, 90)
	channel.Right2 = position("long", 100, 110, 95).Right
	for name, in := range map[string]UpsertInput{
		"two prices":     on("US:SPY", "", TriggerOnce, short),
		"above it":       on("US:SPY", "", TriggerOnce, up),
		"with another":   on("US:SPY", "", TriggerOnce, position("long", 100, 110, 95), cond(OpGreater, 5)),
		"a second bound": on("US:SPY", "", TriggerOnce, channel),
	} {
		if a, err := b.Create(in); !errors.Is(err, ErrInvalidAlert) {
			t.Errorf("%s: %+v %v", name, a, err)
		}
	}
}
