package alerts

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"chartwick/internal/provider"
)

// levelIn is a level of a market profile of the trading day, in rows of a dollar
// and blocks of half an hour.
func levelIn(name string, back int, more map[string]any) Operand {
	in := map[string]any{"of": "tpo", "level": name, "period": "day", "back": back, "tf": "1m", "zone": "America/New_York", "rowSize": 1, "block": 30}
	for k, v := range more {
		in[k] = v
	}
	return Operand{Type: SrcLevel, Inputs: in}
}

func onLevel(op string, l Operand) UpsertInput {
	return on("US:SPY", "", TriggerOnce, Condition{Left: price(), Op: op, Right: &l})
}

// session fills the day of testStart, or the one before, from 9:30 New York on
// with blocks of half an hour that go over the given ranges.
func session(daysBack int, ranges ...[2]float64) (out []provider.Bar) {
	open := time.Date(2026, 12, 16-daysBack, 14, 30, 0, 0, time.UTC).UnixMilli()
	for i, r := range ranges {
		for k := range 30 {
			t := open + int64(i*30+k)*60_000
			out = append(out, provider.Bar{T: t, O: r[0], H: r[1], L: r[0], C: r[1], V: 1})
		}
	}
	return out
}

func TestLevelOfYesterday(t *testing.T) {
	b := newBench(t)
	// 100–103, 102–106, 105–110, 109–112: single prints 103–105 and 106–109.
	b.bars = append(session(1, [2]float64{100, 103}, [2]float64{102, 106}, [2]float64{105, 110}, [2]float64{109, 112}), session(0, [2]float64{111, 111}, [2]float64{111, 111})...)
	a := b.create(onLevel(OpCrossing, levelIn("single", 1, nil)))
	if a.Type != TypeIndicator || a.Kind != "other" {
		t.Errorf("type %q, kind %q", a.Type, a.Kind)
	}
	now, err := b.Levels(context.Background(), "US:SPY", "", "", levelIn("single", 1, nil).Inputs)
	if err != nil || len(now.Singles) != 2 || now.Singles[0] != [2]float64{103, 105} || now.Singles[1] != [2]float64{106, 109} {
		t.Fatalf("levels %+v, %v", now, err)
	}
	for i, p := range []float64{111, 110, 109.5} {
		if b.tick(i, p) != 0 {
			t.Fatalf("fired at %v", p)
		}
	}
	b.bar(3, 109.5, 109.5, 108.9, 109.2)
	e := b.judgeBars()
	if len(e) != 1 || e[0].Level != 109 || e[0].Message != "SPY crossing yesterday's single prints" {
		t.Fatalf("got %+v", e)
	}
}

func TestLevelMoves(t *testing.T) {
	b := newBench(t)
	// Today: 100–101 twice and up; the control point is there.
	b.bars = session(0, [2]float64{100, 101}, [2]float64{100, 101})
	b.create(onLevel(OpCrossing, levelIn("poc", 0, nil)))
	b.create(onLevel(OpCrossingUp, levelIn("vah", 0, nil)))
	if n := b.tick(0, 105); n != 0 {
		t.Fatal("fired on the first look")
	}
	at := func() float64 {
		now, err := b.Levels(context.Background(), "US:SPY", "", "", levelIn("poc", 0, nil).Inputs)
		if err != nil || now.POC == nil {
			t.Fatalf("%+v, %v", now, err)
		}
		return *now.POC
	}
	if at() != 100.5 {
		t.Fatalf("poc %v", at())
	}
	// The price stays where it is until the control point has come over it: that is no crossing.
	fired := 0
	for m := 1; m < 125; m++ {
		fired += b.tick(m, 104.9+float64(m%2)*0.05)
	}
	if poc := at(); poc != 104.5 || fired != 0 {
		t.Fatalf("poc %v, fired %d", poc, fired)
	}
	if n := b.tick(125, 104.4); n != 1 {
		t.Fatalf("fired %d at the level that moved", n)
	}
}

func TestLevelAbsent(t *testing.T) {
	b := newBench(t)
	b.bars = session(0, [2]float64{100, 101}, [2]float64{100, 101})
	b.create(onLevel(OpCrossing, levelIn("poc", 1, nil))) // no yesterday
	if n := b.tick(0, 100) + b.tick(1, 105); n != 0 {
		t.Fatal("fired without a level")
	}
	if a := b.List()[0]; a.Error != nil || a.Status != StatusActive {
		t.Errorf("%+v", a)
	}
}

func TestLevelAsBounds(t *testing.T) {
	b := newBench(t)
	b.bars = append(session(1, [2]float64{100, 110}, [2]float64{103, 106}, [2]float64{103, 106}), session(0, [2]float64{112, 112}, [2]float64{112, 112})...)
	lo, hi := levelIn("val", 1, nil), levelIn("vah", 1, nil)
	b.create(on("US:SPY", "", TriggerOnce, Condition{Left: price(), Op: OpEntering, Right: &lo, Right2: &hi}))
	now, _ := b.Levels(context.Background(), "US:SPY", "", "", lo.Inputs)
	if b.tick(0, 112) != 0 || b.tick(1, *now.VAH+0.1) != 0 || b.tick(2, *now.VAH-0.1) != 1 {
		t.Fatalf("value area %v–%v", *now.VAL, *now.VAH)
	}
}

func TestLevelChecks(t *testing.T) {
	b := newBench(t)
	good := levelIn("poc", 0, nil)
	for name, in := range map[string]UpsertInput{
		"left side":  on("US:SPY", "", TriggerOnce, Condition{Left: good, Op: OpCrossing, Right: number(1)}),
		"volume":     onLevel(OpCrossing, levelIn("single", 0, map[string]any{"of": "volume"})),
		"no level":   onLevel(OpCrossing, levelIn("", 0, nil)),
		"zone":       onLevel(OpCrossing, levelIn("poc", 0, map[string]any{"zone": "Nowhere"})),
		"greater":    onLevel(OpGreater, levelIn("single", 0, nil)),
		"rows":       onLevel(OpCrossing, levelIn("poc", 0, map[string]any{"rowSize": -1})),
		"back":       onLevel(OpCrossing, levelIn("poc", 2, nil)),
		"wrong type": onLevel(OpCrossing, levelIn("poc", 0, map[string]any{"every": "x"})),
	} {
		if _, err := b.Create(in); err == nil {
			t.Errorf("%s was taken", name)
		}
	}
}

// The version before must keep an alert on a level as it is, and so must this
// one the alerts of the version before.
func TestLevelStored(t *testing.T) {
	b := newBench(t)
	b.bars = flat(10, 100)
	a := b.create(onLevel(OpCrossing, levelIn("poc", 0, map[string]any{"parts": []any{map[string]any{"name": "London", "start": 480, "end": 990, "zone": "Europe/London"}}})))
	b.reopen()
	got := b.get(a.ID)
	was, _ := json.Marshal(a.Conditions)
	is, _ := json.Marshal(got.Conditions)
	if string(was) != string(is) {
		t.Errorf("was %s\nis  %s", was, is)
	}
	b.Close()
	files, _ := filepath.Glob(filepath.Join(b.dir, "alerts*.json"))
	var text string
	for _, f := range files {
		raw, _ := os.ReadFile(f)
		text += string(raw)
	}
	// What the version before knows of an operand, by the names it has for it.
	for _, want := range []string{`"type":"level"`, `"inputs":`, `"kind":"other"`} {
		if !strings.Contains(strings.ReplaceAll(text, `": `, `":`), want) {
			t.Errorf("no %s in %s", want, text)
		}
	}
	b.open()
}

func BenchmarkLevels(bm *testing.B) {
	spec := levelIn("poc", 0, map[string]any{"of": "volume", "rows": 24, "rowSize": 0})
	o := &spec
	m := &Manager{}
	mapper, _ := provider.LoadMapper("")
	m.mapper = mapper
	_, j, err := m.levelJobOf(&Alert{}, "US:SPY", o)
	if err != nil {
		bm.Fatal(err)
	}
	list := make([]provider.Bar, 1440)
	for i := range list {
		p := 100 + float64(i%97)/10
		list[i] = provider.Bar{T: testStart.UnixMilli() - int64(len(list)-i)*60_000, O: p, H: p + 1, L: p - 1, C: p, V: 10}
	}
	for bm.Loop() {
		j.spec.At(list, testStart.UnixMilli(), true)
	}
}
