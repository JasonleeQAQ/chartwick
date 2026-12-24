package alerts

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

// again is in with the choice to stay on after a quiet time.
func again(in UpsertInput) UpsertInput {
	in.Notify = &Notify{Popup: true, Again: true}
	return in
}

// quietUntil makes it quiet now and loud from a time of the same day in New York on.
func (b *bench) quietUntil(from string) {
	b.t.Helper()
	if _, err := b.SetQuiet(Quiet{On: true, Loud: []Span{{Days: weekdays, From: from, To: "16:00", Zone: newYork}}}); err != nil {
		b.t.Fatal(err)
	}
}

// steps judges prices of SPY a minute apart and is how many fired.
func (b *bench) steps(prices ...float64) (n int) {
	b.t.Helper()
	for _, p := range prices {
		b.setClock(b.at.Add(time.Minute))
		n += len(b.OnQuote("US:SPY", p))
	}
	return n
}

func TestOnceInAQuietTimeStaysOn(t *testing.T) {
	for name, restart := range map[string]bool{"": false, "with a restart": true} {
		t.Run(name, func(t *testing.T) {
			b := newBench(t) // 10:30 in New York
			b.quietUntil("12:00")
			plain := b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 100)))
			stays := b.create(again(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 100))))
			above := b.create(again(on("US:SPY", "", TriggerOnce, cond(OpGreater, 100))))
			if n := b.steps(99, 101); n != 3 {
				t.Fatalf("%d fired", n)
			}
			if a := b.get(plain.ID); a.Enabled || a.Status != StatusTriggered || a.Hint != nil {
				t.Errorf("without the choice: %+v", a)
			}
			for _, a := range []Alert{b.get(stays.ID), b.get(above.ID)} {
				if !a.Enabled || a.Status != StatusActive || a.TriggerCount != 1 || a.Hint == nil || a.Hint.Code != HintAgain {
					t.Errorf("in the quiet time: %+v", a)
				}
			}
			if n := b.steps(99, 101, 99, 101); n != 0 {
				t.Errorf("%d more in the quiet time", n)
			}
			if restart {
				b.reopen()
				if n := b.steps(99, 101); n != 0 {
					t.Errorf("%d more after a restart", n)
				}
			}
			b.setClock(at(t, newYork, "2026-12-16 12:00"))
			// It is above all the time: that is told with the next price, a crossing is not one.
			b.OnQuote("US:SPY", 101.5)
			if a := b.get(above.ID); a.Enabled || a.TriggerCount != 2 {
				t.Errorf("still above after the quiet time: %+v", a)
			}
			if a := b.get(stays.ID); !a.Enabled || a.TriggerCount != 1 {
				t.Errorf("no crossing yet: %+v", a)
			}
			if n := b.steps(99); n != 1 || b.Log(1)[0].Quiet {
				t.Errorf("%d fired after the quiet time", n)
			}
			if a := b.get(stays.ID); a.Enabled || a.Status != StatusTriggered || a.TriggerCount != 2 || a.Hint != nil {
				t.Errorf("told: %+v", a)
			}
			if n := b.steps(101, 99); n != 0 {
				t.Errorf("%d after the end", n)
			}
		})
	}
}

// One that is loud at all times is heard, and one that fires when it may be is over.
func TestOnceThatIsHeardIsOver(t *testing.T) {
	b := newBench(t)
	loud := again(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 100)))
	loud.Notify.Loud = true
	a, c := b.create(loud), b.create(again(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 105))))
	b.quietUntil("12:00")
	b.steps(99, 101)
	if x := b.get(a.ID); x.Enabled || x.TriggerCount != 1 {
		t.Errorf("always loud: %+v", x)
	}
	b.setClock(at(t, newYork, "2026-12-16 12:30"))
	b.steps(106, 104, 106)
	if x := b.get(c.ID); x.Enabled || x.TriggerCount != 1 {
		t.Errorf("not in a quiet time: %+v", x)
	}
}

func TestStayingOnWithBarsAndListsAndLevels(t *testing.T) {
	b := newBench(t)
	b.quietUntil("12:00")
	b.bars = flat(3, 99)
	bar := b.create(again(on("US:SPY", "1m", TriggerOnce, Condition{Left: price(), Op: OpMovingUp, Bars: 1, Right: number(5)})))
	b.tick(1, 99)
	b.tick(2, 110)
	b.tick(3, 120)
	if a := b.get(bar.ID); !a.Enabled || a.TriggerCount != 1 {
		t.Errorf("on bars, quiet: %+v", a)
	}
	b.setClock(at(t, newYork, "2026-12-16 12:01"))
	b.tick(95, 120)
	b.tick(96, 130)
	if a := b.get(bar.ID); a.Enabled || a.TriggerCount != 2 {
		t.Errorf("on bars, told: %+v", a)
	}

	b = newBench(t)
	b.quietUntil("12:00")
	b.lists["wl"] = []string{"US:SPY", "US:AAPL"}
	in := again(on("", "", TriggerOnce, cond(OpCrossing, 100)))
	in.Watchlist = "wl"
	list := b.create(in)
	levels := b.create(again(on("US:SPY", "", TriggerOnce, Condition{Left: price(), Op: OpCrossing, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{
		ID: "f", Tool: "fib_retracement", Shape: ShapeLevels, Points: []Anchor{{T: 1, P: 90}, {T: 2, P: 100}}, Levels: []float64{0, 0.5, 1},
	}}})))
	b.steps(99, 101, 99, 94, 101)
	if a := b.get(list.ID); a.TriggerCount != 1 || !a.Enabled {
		t.Errorf("a list, quiet: %+v", a)
	}
	if a := b.get(levels.ID); a.TriggerCount != 1 || !a.Enabled {
		t.Errorf("levels, quiet: %+v", a)
	}
	b.setClock(at(t, newYork, "2026-12-16 12:01"))
	b.steps(99, 101)
	if a := b.get(list.ID); a.TriggerCount != 2 || !a.Enabled { // the other stock has not fired yet
		t.Errorf("a list, one told: %+v", a)
	}
	if a := b.get(levels.ID); a.TriggerCount != 2 || a.Enabled {
		t.Errorf("levels, told: %+v", a)
	}
}

func TestStayingOnWithAFigure(t *testing.T) {
	b := newBench(t)
	b.quietUntil("12:00")
	c := Condition{Left: Operand{Type: SrcFigure, Figure: "pe"}, Op: OpGreater, Right: number(9)}
	a := b.create(again(on("US:SPY", "", TriggerOnce, c)))
	for range 3 {
		b.setClock(b.at.Add(6 * time.Minute))
		b.LookAtFigures()
	}
	if x := b.get(a.ID); !x.Enabled || x.TriggerCount != 1 || x.Hint == nil || x.Hint.Code != HintAgain {
		t.Errorf("quiet: %+v", x)
	}
	b.setClock(at(t, newYork, "2026-12-16 12:01"))
	b.LookAtFigures()
	if x := b.get(a.ID); x.Enabled || x.TriggerCount != 2 {
		t.Errorf("told: %+v", x)
	}
}

// Where "once" is said of something that happens once, there is nothing to stay on for.
func TestStayingOnMeansNothing(t *testing.T) {
	b := newBench(t)
	moment := again(on("US:SPY", "", TriggerOnce, Condition{Left: Operand{Type: SrcTime}, Op: OpReaches, Right: &Operand{Type: SrcTime, At: testStart.Unix() + 3600}}))
	report := again(on("US:SPY", "", TriggerOnce, Condition{Left: Operand{Type: SrcReport, Figure: ReportEPS}, Op: OpGreater, Right: number(1)}))
	often := again(on("US:SPY", "", TriggerPerBar, cond(OpCrossing, 100)))
	for _, in := range []UpsertInput{moment, report, often} {
		if a := b.create(in); a.Notify.Again {
			t.Errorf("kept with %+v", a)
		}
	}
}

// What a quiet firing leaves behind is on the disk, and nothing of it where the
// choice is not made: the files of such alerts are as they were.
func TestStayingOnInTheFiles(t *testing.T) {
	b := newBench(t)
	b.quietUntil("12:00")
	b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 200)))
	b.steps(99, 101)
	read := func() []byte {
		t.Helper()
		if err := b.Flush(); err != nil {
			t.Fatal(err)
		}
		var all []byte
		for _, name := range []string{"alerts.json", stateName} {
			raw, err := os.ReadFile(filepath.Join(b.dir, name))
			if err != nil || !json.Valid(raw) {
				t.Fatal(err)
			}
			all = append(all, raw...)
		}
		return all
	}
	if raw := read(); bytes.Contains(raw, []byte(`"again"`)) || bytes.Contains(raw, []byte(`"unheard"`)) {
		t.Errorf("%s", raw)
	}
	b.create(again(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 100))))
	b.steps(99, 101)
	if raw := read(); !bytes.Contains(raw, []byte(`"again"`)) || !bytes.Contains(raw, []byte(`"unheard"`)) {
		t.Errorf("%s", raw)
	}
}

// People sleep, a program that a webhook speaks to does not: it hears of the
// first time, and not of the second. An order must not be placed twice.
func TestTheWebhookOfTwoTimesGoesOutOnce(t *testing.T) {
	hooks := func(b *bench) (n []bool) {
		for _, e := range b.Log(10) {
			n = append(n, e.Webhook != nil)
		}
		return n // the newest first
	}
	for _, x := range []struct {
		name    string
		hold    bool
		restart bool
		want    []bool
	}{
		{"", false, false, []bool{false, true}},
		{"with a restart", false, true, []bool{false, true}},
		{"held back in the quiet time", true, false, []bool{true, false}},
	} {
		t.Run(x.name, func(t *testing.T) {
			b := newBench(t)
			b.quietUntil("12:00")
			q := Quiet{On: true, HoldWebhooks: x.hold, Loud: []Span{{Days: weekdays, From: "12:00", To: "16:00", Zone: newYork}}}
			if _, err := b.SetQuiet(q); err != nil {
				t.Fatal(err)
			}
			in := again(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 100)))
			in.Notify.Webhook = &Webhook{URL: "https://example.com/order"}
			a := b.create(in)
			b.steps(99, 101)
			if x.restart {
				b.reopen()
			}
			b.setClock(at(t, newYork, "2026-12-16 12:00"))
			b.steps(99, 101)
			if got := hooks(b); !slices.Equal(got, x.want) || b.get(a.ID).Enabled {
				t.Errorf("webhooks %v, want %v", got, x.want)
			}
			// Switched on again it is a new one, and its webhook goes out.
			if _, err := b.Patch(a.ID, []byte(`{"enabled":true}`)); err != nil {
				t.Fatal(err)
			}
			b.steps(99, 101)
			if got := hooks(b); len(got) != 3 || !got[0] {
				t.Errorf("switched on again: %v", got)
			}
		})
	}
}
