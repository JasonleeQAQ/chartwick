package alerts

import (
	"os"
	"path/filepath"
	"testing"

	"chartwick/internal/extras"
)

// A backup may have alerts on indicators that are not here, of
// another server say: they come along and say what they lack.
func TestSavedAlertOnAnIndicatorThatIsMissing(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 100)
	missing := func(id string) Saved {
		return Saved{ID: "a-1", UpsertInput: on("US:SPY", "1m", TriggerPerBar, Condition{Left: Operand{Type: SrcPlot, IndicatorID: id, PlotTitle: "X"}, Op: OpGreater, Right: number(1)})}
	}
	for _, id := range []string{"user:gone-1a2b", "nonsense"} {
		if _, err := b.CheckSaved(missing(id), nil); err == nil {
			t.Errorf("%s is taken", id)
		}
	}
	if refused, err := b.PutBack([]Saved{missing("mine:gone")}, nil); err != nil || len(refused) > 0 {
		t.Fatal(refused, err)
	}
	b.judgeBars()
	a := b.get("a-1")
	if o := a.Conditions[0].Left; o.IndicatorID != "mine:gone" || o.PlotTitle != "X" || a.Error == nil || a.Error.Code != ErrNoIndicator {
		t.Errorf("%+v %+v", a, a.Error)
	}
	b.reopen()
	if a := b.get("a-1"); a.Conditions[0].Left.IndicatorID != "mine:gone" || !a.Enabled {
		t.Errorf("%+v", a)
	}
}

// withNames gives the server of b a folder of extras with this file of other
// names an indicator may have in saved data.
func (b *bench) withNames(text string) {
	b.t.Helper()
	dir := b.t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "indicators"), 0o700); err != nil {
		b.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "indicators", "names.txt"), []byte(text), 0o600); err != nil {
		b.t.Fatal(err)
	}
	folder, err := extras.Open(dir)
	if err != nil {
		b.t.Fatal(err)
	}
	b.extras = folder
	b.reopen()
}

// An alert keeps the name it was saved with, and with it what its state is of:
// it goes on where it was, and does not fire again on a bar on which it has
// fired. While the file of names is missing or broken it waits, and nothing of
// it is changed or lost.
func TestAlertUnderAnotherName(t *testing.T) {
	const names = "mine:levels = lib:intraday_pivots"
	// Worked out from the alert as it is written. Another value here lets every
	// saved alert on an indicator begin anew.
	const written = "c8k7hq140lwh"
	b := newBench(t)
	b.bars = flat(200, 100)
	b.withNames(names)
	a := b.create(on("US:SPY", "1m", TriggerPerBar, cond(OpGreater, 110),
		Condition{Left: Operand{Type: SrcPlot, IndicatorID: "mine:levels", PlotTitle: "Pivot", Inputs: map[string]any{"in_0": 1}}, Op: OpGreater, Right: number(1)}))
	b.judgeBars()
	if n := b.tick(1, 120); n != 1 {
		t.Fatalf("%d fired", n)
	}
	for _, c := range []struct {
		names string
		found bool
	}{{names, true}, {"", false}, {"mine:levels lib:intraday_pivots", false}, {"\xff" + names, false}, {names, true}} {
		b.withNames(c.names)
		b.judgeBars()
		if n := len(b.Log(10)); n != 1 {
			t.Errorf("names %q: fired %d times on one bar", c.names, n)
		}
		got := b.get(a.ID)
		if o := got.Conditions[1].Left; o.IndicatorID != "mine:levels" || o.PlotTitle != "Pivot" || o.Inputs["in_0"] == nil || !got.Enabled {
			t.Errorf("names %q: the alert is %+v", c.names, got)
		}
		if missing := got.Error != nil && got.Error.Code == ErrNoIndicator; missing == c.found {
			t.Errorf("names %q: error %+v", c.names, got.Error)
		}
		b.mu.Lock()
		st := b.states[stateKey(a.ID, "US:SPY")]
		b.mu.Unlock()
		if st == nil || st.Of != written {
			t.Errorf("names %q: the state is %+v, want one of %q", c.names, st, written)
		}
	}
	if n := b.tick(2, 130); n != 1 {
		t.Errorf("%d fired on the next bar", n)
	}
}
