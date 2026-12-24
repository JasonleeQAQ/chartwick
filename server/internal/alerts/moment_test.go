package alerts

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

func reaches(at int64) Condition {
	return Condition{Left: Operand{Type: SrcTime}, Op: OpReaches, Right: &Operand{Type: SrcTime, At: at}}
}

func vline(at int64) Condition {
	return Condition{Left: Operand{Type: SrcTime}, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{
		DocID: "main~US:SPY", ID: "v1", Tool: "vline", Points: []Anchor{{T: at, P: 100}},
	}}}
}

// wait is the clock going on by d, with what it sets off.
func (b *bench) wait(d time.Duration) []LogEntry {
	b.t.Helper()
	before := len(b.Log(0))
	b.setClock(b.at.Add(d))
	b.pass()
	log := b.Log(0)
	return log[:len(log)-before]
}

func (b *bench) pass() { b.Manager.tick().Wait() }

func TestATimeComes(t *testing.T) {
	b := newBench(t)
	b.bars = flat(5, 640)
	at := testStart.Add(time.Hour).Unix()
	a := b.create(on("US:SPY", "", TriggerEvery, reaches(at)))
	if a.Trigger != TriggerOnce || a.Type != TypeTime || a.Status != StatusActive || a.Conditions[0].Right.At != at || a.Kind != kindOther {
		t.Errorf("%+v", a)
	}
	if quotes, charts := b.RequiredFeeds(); len(quotes)+len(charts) > 0 {
		t.Errorf("a time needs no feed: %v %v", quotes, charts)
	}
	b.OnQuote("US:SPY", 700)
	if fired := b.wait(time.Hour - time.Second); len(fired) != 0 {
		t.Fatalf("a second early: %+v", fired)
	}
	// No quote and no bar comes: the market is closed.
	fired := b.wait(time.Second)
	if len(fired) != 1 {
		t.Fatalf("%d", len(fired))
	}
	if e := fired[0]; e.Type != TypeTime || e.DueAt != at || e.FiredAt != at || e.Price != 640 || e.Message != "SPY reached 2026-12-16 11:30 EST" || e.Condition != OpReaches {
		t.Errorf("%+v", e)
	}
	if a = b.get(a.ID); a.Status != StatusTriggered || a.TriggerCount != 1 || a.Enabled {
		t.Errorf("%+v", a)
	}
	if fired := b.wait(time.Hour); len(fired) != 0 {
		t.Errorf("again: %+v", fired)
	}
	// It cannot be switched on again before it has another time.
	for _, action := range []string{ActionResume, ActionRestart} {
		if res, err := b.Bulk(action, []string{a.ID}); err != nil || res.Done != 0 {
			t.Errorf("%s: %+v %v", action, res, err)
		}
	}
	if _, err := b.Patch(a.ID, []byte(`{"enabled":true}`)); !errors.Is(err, ErrInvalidAlert) || !strings.Contains(err.Error(), "past") {
		t.Errorf("%v", err)
	}
	if _, err := b.Patch(a.ID, []byte(`{"name":"done"}`)); err != nil {
		t.Errorf("renaming it: %v", err)
	}
	later := b.at.Add(time.Minute).Unix()
	if a, err := b.Patch(a.ID, []byte(fmt.Sprintf(`{"enabled":true,"conditions":[{"left":{"type":"time"},"op":"reaches","right":{"type":"time","at":%d}}]}`, later))); err != nil || a.Status != StatusActive {
		t.Fatalf("%+v %v", a, err)
	}
	if fired := b.wait(time.Minute); len(fired) != 1 || fired[0].DueAt != later {
		t.Errorf("%+v", fired)
	}
}

func TestTheServerWasOffAtTheTime(t *testing.T) {
	b := newBench(t)
	b.bars = flat(5, 640)
	at := testStart.Add(time.Hour).Unix()
	expires := on("US:SPY", "", TriggerOnce, reaches(at))
	expires.ExpiresAt = at + 60
	a, second := b.create(on("US:SPY", "", TriggerOnce, reaches(at))), b.create(expires)
	paused := b.create(on("US:SPY", "", TriggerOnce, reaches(at)))
	if _, err := b.Bulk(ActionPause, []string{paused.ID}); err != nil {
		t.Fatal(err)
	}
	b.Close()
	b.setClock(b.at.Add(3*time.Hour + 20*time.Second))
	b.open()
	fired := b.wait(0)
	if len(fired) != 2 {
		t.Fatalf("%+v", fired)
	}
	for _, e := range fired {
		if e.DueAt != at || e.FiredAt != b.at.Unix() || e.Message != "SPY reached 2026-12-16 11:30 EST, told 2h0m late" {
			t.Errorf("%+v", e)
		}
	}
	for _, id := range []string{a.ID, second.ID} {
		if a := b.get(id); a.Status != StatusTriggered {
			t.Errorf("%+v", a)
		}
	}
	b.reopen()
	if fired := b.wait(time.Second); len(fired) != 0 {
		t.Errorf("told again after another start: %+v", fired)
	}
	// One that was paused then has missed it.
	if res, err := b.Bulk(ActionResume, []string{paused.ID}); err != nil || res.Done != 0 || b.get(paused.ID).Status != StatusPaused {
		t.Errorf("%+v %v", res, err)
	}
}

func TestTimesThatCannotBe(t *testing.T) {
	b := newBench(t)
	b.lists["l1"] = []string{"US:SPY"}
	now := testStart.Unix()
	early := on("US:SPY", "", TriggerOnce, reaches(now+7200))
	early.ExpiresAt = now + 3600
	for name, in := range map[string]UpsertInput{
		"the past":              on("US:SPY", "", TriggerOnce, reaches(now)),
		"a line in the past":    on("US:SPY", "", TriggerOnce, vline(now-60)),
		"none":                  on("US:SPY", "", TriggerOnce, reaches(0)),
		"with another":          on("US:SPY", "", TriggerOnce, reaches(now+60), cond(OpCrossing, 5)),
		"after another":         on("US:SPY", "", TriggerOnce, cond(OpCrossing, 5), vline(now+60)),
		"a list":                {Watchlist: "l1", Conditions: []Condition{reaches(now + 60)}},
		"over before its time":  early,
		"a price reaching it":   on("US:SPY", "", TriggerOnce, Condition{Left: price(), Op: OpCrossing, Right: reaches(now + 60).Right}),
		"a price at a vertical": on("US:SPY", "", TriggerOnce, Condition{Left: price(), Op: OpCrossing, Right: vline(now + 60).Right}),
		"a level":               on("US:SPY", "", TriggerOnce, Condition{Left: Operand{Type: SrcTime}, Op: OpReaches, Right: number(5)}),
	} {
		if a, err := b.Create(in); !errors.Is(err, ErrInvalidAlert) {
			t.Errorf("%s: %+v %v", name, a, err)
		}
	}
}

func TestAVerticalLineIsFollowed(t *testing.T) {
	b := newBench(t)
	b.bars = flat(5, 640)
	at := testStart.Add(time.Hour).Unix()
	a := b.create(on("US:SPY", "", TriggerOnce, vline(at)))
	if d := a.Conditions[0].Right.Drawing; d.Shape != ShapeTime || a.Conditions[0].Op != OpReaches || a.Type != TypeTime {
		t.Errorf("%+v", a)
	}
	move := func(to int64) {
		b.FollowDrawings("main~US:SPY", 0, json.RawMessage(fmt.Sprintf(`{"drawings":[{"id":"v1","tool":"vline","points":[{"t":%d,"p":3}],"style":{}}]}`, to)), false)
	}
	move(at + 3600)
	if fired := b.wait(time.Hour); len(fired) != 0 {
		t.Fatalf("it was moved on: %+v", fired)
	}
	// Dragged behind now, it does not go off but says why it is quiet.
	move(b.at.Unix() - 600)
	if fired := b.wait(time.Second); len(fired) != 0 {
		t.Fatalf("%+v", fired)
	}
	if a = b.get(a.ID); a.Status != StatusError || a.Error.Code != ErrTimePassed {
		t.Errorf("%+v", a)
	}
	next := b.at.Add(10 * time.Minute).Unix()
	move(next)
	if a = b.get(a.ID); a.Status != StatusActive {
		t.Errorf("%+v", a)
	}
	b.FollowDrawings("main~US:SPY", 0, nil, false) // deleted: it goes on with the last time
	if fired := b.wait(10 * time.Minute); len(fired) != 1 || fired[0].DueAt != next {
		t.Errorf("%+v", fired)
	}
}

func TestATimeWithoutAPrice(t *testing.T) {
	b := newBench(t) // no bars at all
	in := on("US:SPY", "", TriggerOnce, reaches(testStart.Unix()+60))
	in.Message = "{{alert.name}} {{timenow}}"
	in.Name = "FOMC"
	b.create(in)
	fired := b.wait(time.Minute)
	if len(fired) != 1 || fired[0].Message != "FOMC 2026-12-16T15:31:00Z" || fired[0].Price != 0 {
		t.Fatalf("%+v", fired)
	}
	if _, err := json.Marshal(fired); err != nil {
		t.Error(err)
	}
}
