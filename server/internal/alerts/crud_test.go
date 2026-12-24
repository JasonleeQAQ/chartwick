package alerts

import (
	"bytes"
	"errors"
	"math"
	"strings"
	"testing"
	"time"
)

func TestValidation(t *testing.T) {
	b := newBench(t)
	sma := Operand{Type: SrcPlot, IndicatorID: "lib:sma"}
	with := func(change func(*UpsertInput)) UpsertInput {
		in := on("US:SPY", "", TriggerOnce, cond(OpCrossing, 100))
		change(&in)
		return in
	}
	box := &Operand{Type: SrcDrawing, Drawing: &Drawing{Tool: "rectangle", Points: []Anchor{{1, 5}, {2, 6}}}}
	six := make([]Condition, 6)
	for i := range six {
		six[i] = cond(OpGreater, 1)
	}
	for name, c := range map[string]struct {
		in   UpsertInput
		says string
	}{
		"symbol":        {on("../bad", "", "", cond(OpCrossing, 1)), "symbol"},
		"no conditions": {UpsertInput{Symbol: "US:SPY", Legacy: Legacy{Kind: "bogus"}}, "conditions"},
		"six":           {on("US:SPY", "", "", six...), "more than 5"},
		"operator":      {on("US:SPY", "", "", cond("near", 1)), "operator"},
		"not a number":  {on("US:SPY", "", "", cond(OpCrossing, math.NaN())), "finite"},
		"no right":      {on("US:SPY", "", "", cond(OpCrossing)), "right side"},
		"one bound":     {on("US:SPY", "", "", cond(OpInside, 1)), "second bound"},
		"no bars":       {on("US:SPY", "1m", "", cond(OpMovingUp, 1)), "bars"},
		"trigger":       {on("US:SPY", "", "sometimes", cond(OpCrossing, 1)), "trigger"},
		"timeframe":     {on("US:SPY", "99x", "", cond(OpCrossing, 1)), "timeframe"},
		"no timeframe":  {on("US:SPY", "", "", Condition{Left: price(), Op: OpCrossing, Right: &sma}), "tf is required"},
		"no indicator":  {on("US:SPY", "1m", "", Condition{Left: price(), Op: OpCrossing, Right: &Operand{Type: SrcPlot, IndicatorID: "builtin:none"}}), "not found"},
		"no plot":       {on("US:SPY", "1m", "", Condition{Left: price(), Op: OpCrossing, Right: &Operand{Type: SrcPlot, IndicatorID: "lib:sma", Plot: 40}}), "no plot"},
		"no alerts":     {on("US:SPY", "1m", "", Condition{Left: Operand{Type: SrcAlert, IndicatorID: "lib:sma"}}), "alert()"},
		"two sides":     {on("US:SPY", "1m", "", Condition{Left: price(), Op: OpCrossing, Right: box}), "edge"},
		"tool":          {on("US:SPY", "1m", "", Condition{Left: price(), Op: OpCrossing, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{Tool: "emoji"}}}), "emoji"},
		"cooldown":      {with(func(in *UpsertInput) { in.Trigger, in.CooldownSec = TriggerEvery, -5 }), "cooldown"},
		"past":          {with(func(in *UpsertInput) { in.ExpiresAt = 5 }), "past"},
		"name":          {with(func(in *UpsertInput) { in.Name = strings.Repeat("x", 300) }), "name"},
		"message":       {with(func(in *UpsertInput) { in.Message = strings.Repeat("x", 5000) }), "message"},
		"webhook":       {with(func(in *UpsertInput) { in.Notify = &Notify{Webhook: &Webhook{"http://127.0.0.1/"}} }), "webhook"},
		"sound":         {with(func(in *UpsertInput) { in.Notify = &Notify{Sound: &Sound{ID: "../x"}} }), "sound"},
	} {
		if _, err := b.Create(c.in); !errors.Is(err, ErrInvalidAlert) || !strings.Contains(err.Error(), c.says) {
			t.Errorf("%s: %v, want something of %q", name, err, c.says)
		}
	}
	a := b.create(on("AMEX:SPY", "", "", cond(OpCrossing, 550)))
	if a.Symbol != "US:SPY" || a.Trigger != TriggerOnce || a.Status != StatusActive {
		t.Errorf("%+v", a)
	}
}

// A page of version 1 must not take from an alert what it cannot know of.
func TestOldPagesKeepWhatTheyDoNotKnow(t *testing.T) {
	b := newBench(t)
	in := on("US:SPY", "", TriggerPerBar, cond(OpCrossing, 100))
	in.Name, in.Message = "Mine", strings.Repeat("long ", 200)
	in.Notify = &Notify{Sound: &Sound{ID: "bell"}, Webhook: &Webhook{"https://example.com/x"}}
	a := b.create(in)
	old := UpsertInput{Symbol: a.Symbol, Legacy: a.Legacy, TF: a.TF}
	old.Level = 105
	got, err := b.Update(a.ID, old)
	if err != nil {
		t.Fatal(err)
	}
	if *got.Conditions[0].Right.Value != 105 || got.Level != 105 || got.Name != "Mine" || got.Message != a.Message ||
		got.Trigger != TriggerPerBar || got.Notify.Popup || got.Notify.Sound.ID != "bell" || got.Notify.Webhook == nil {
		t.Fatalf("%+v", got)
	}
	// One it cannot show it can still switch off.
	b2 := b.create(on("US:SPY", "", "", cond(OpInside, 1, 2)))
	off := false
	if got, err = b.Update(b2.ID, UpsertInput{Symbol: "US:SPY", Legacy: b2.Legacy, Enabled: &off}); err != nil || got.Enabled || got.Conditions[0].Op != OpInside {
		t.Fatalf("%v %+v", err, got)
	}
}

func TestPatchCloneAndBulk(t *testing.T) {
	b := newBench(t)
	in := on("US:SPY", "", TriggerOnce, cond(OpCrossing, 100))
	in.Name, in.ExpiresAt = "One", b.at.Add(2*time.Hour).Unix()
	in.Notify = &Notify{Popup: true, Sound: &Sound{ID: "bell"}}
	a := b.create(in)
	b.OnQuote("US:SPY", 99)
	got, err := b.Patch(a.ID, []byte(`{"name":"Two"}`))
	if err != nil || got.Name != "Two" || got.Notify.Sound == nil || *got.Conditions[0].Right.Value != 100 || got.ExpiresAt != a.ExpiresAt {
		t.Fatalf("%v %+v", err, got)
	}
	if n := len(b.OnQuote("US:SPY", 101)); n != 1 {
		t.Fatal("a new name made it forget where the price was")
	}
	if _, err := b.Patch(a.ID, []byte(`[]`)); !errors.Is(err, ErrInvalidAlert) {
		t.Fatalf("%v", err)
	}
	c, err := b.Clone(a.ID)
	if err != nil || c.ID == a.ID || c.TriggerCount != 0 || c.Status != StatusPaused || c.Name != "Two" {
		t.Fatalf("%v %+v", err, c)
	}
	res, err := b.Bulk(ActionResume, []string{a.ID, c.ID, "none"})
	if err != nil || res.Done != 2 || len(res.Missing) != 1 {
		t.Fatalf("%v %+v", err, res)
	}
	b.setClock(b.at.Add(3 * time.Hour))
	b.SweepExpired()
	if got := b.get(a.ID); got.Status != StatusExpired {
		t.Fatalf("%+v", got)
	}
	if _, err := b.Bulk(ActionRestart, []string{a.ID}); err != nil {
		t.Fatal(err)
	}
	if got := b.get(a.ID); got.Status != StatusActive || got.ExpiresAt != b.at.Add(2*time.Hour).Unix() || got.TriggerCount != 0 {
		t.Fatalf("%+v", got)
	}
	if _, err := b.Bulk("explode", nil); !errors.Is(err, ErrInvalidAlert) {
		t.Fatal(err)
	}
	if list := b.Find(Filter{Text: "two", Status: StatusExpired}); len(list) != 1 || list[0].ID != c.ID {
		t.Fatalf("%+v", list)
	}
	if err := b.Delete(a.ID); err != nil {
		t.Fatal(err)
	}
	if err := b.Delete(a.ID); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
}

func TestMostAlerts(t *testing.T) {
	b := newBench(t)
	first := b.create(on("US:SPY", "", "", cond(OpCrossing, 100)))
	b.mu.Lock()
	for len(b.alerts) < MaxAlerts {
		a := first.clone()
		a.ID = newID("al")
		b.alerts = append(b.alerts, &a)
	}
	b.mu.Unlock()
	if _, err := b.Create(on("US:SPY", "", "", cond(OpCrossing, 100))); !errors.Is(err, ErrTooManyAlerts) {
		t.Fatal(err)
	}
}

func TestLogSearchAndCSV(t *testing.T) {
	b := newBench(t)
	b.maxLog = 3
	in := on("US:SPY", "", TriggerEvery, cond(OpCrossing, 100))
	in.Name, in.Message = "=Mine", "at {{close}}, \"now\""
	a := b.create(in)
	for _, p := range []float64{99, 101, 99, 102, 98} {
		b.setClock(b.at.Add(time.Minute))
		b.OnQuote("US:SPY", p)
	}
	all, total := b.Search(LogQuery{})
	if total != 3 || all[0].Price != 98 || all[0].AlertID != a.ID {
		t.Fatalf("%d %+v", total, all)
	}
	if got, n := b.Search(LogQuery{Limit: 1, Offset: 1}); n != 3 || len(got) != 1 || got[0].Price != 102 {
		t.Fatalf("%d %+v", n, got)
	}
	if got, _ := b.Search(LogQuery{Text: "AT 102", From: all[2].FiredAt, Symbol: "us:spy"}); len(got) != 1 {
		t.Fatalf("%+v", got)
	}
	var out bytes.Buffer
	if err := WriteCSV(&out, all[:1]); err != nil || !strings.Contains(out.String(), `,'=Mine,price,US:SPY,,"at 98, ""now""",98,98,100,`) {
		t.Fatalf("%v\n%s", err, out.String())
	}
	if n, err := b.DeleteLog([]string{all[0].ID}, LogQuery{}); n != 1 || err != nil {
		t.Fatal(n, err)
	}
	if err := b.ClearLog(); err != nil || len(b.Log(0)) != 0 {
		t.Fatal(err)
	}
}
