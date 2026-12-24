package alerts

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"chartwick/internal/happening"
)

// Offices give the same title every time, and so do daily columns. The page
// of an article has an address of its own.
func TestATitleThatComesAgain(t *testing.T) {
	b := newBench(t)
	b.bars = flat(5, 640)
	var list []Happening
	b.found = func(happening.Watch) happening.Found {
		var out []Happening // the newest first, of two days, as the news does
		for _, h := range slices.Backward(list) {
			if b.at.Unix()-h.At <= 48*3600 {
				out = append(out, h)
			}
		}
		return happening.Found{List: out}
	}
	b.create(on("US:SPY", "", TriggerEvery, happens(Event{Kind: "story"})))
	b.told(0)
	publish := func(url string) {
		h := story(url, b.at)
		h.Names, h.Title, h.Text = []string{"fomc"}, "Federal Reserve issues FOMC statement", "News: Federal Reserve issues FOMC statement"
		list = append(list, h)
	}
	for i := range 4 {
		b.setClock(b.at.Add(42 * 24 * time.Hour))
		publish("meeting" + strings.Repeat("x", i))
		if got := b.told(time.Minute); len(got) != 1 {
			t.Errorf("meeting %d: told %d times", i+1, len(got))
		}
		// The paper gives it another address and time.
		b.setClock(b.at.Add(3 * time.Hour))
		publish("moved" + strings.Repeat("x", i))
		if got := b.told(time.Minute); len(got) != 0 {
			t.Errorf("the same story of meeting %d: told %d times", i+1, len(got))
		}
	}
	for i := range 5 {
		b.setClock(b.at.Add(24*time.Hour - time.Minute))
		publish("day" + strings.Repeat("x", i))
		for n := range 3 {
			if got := b.told(time.Second); (len(got) == 1) != (n == 0) {
				t.Errorf("day %d, look %d: told %d times", i+1, n+1, len(got))
			}
		}
	}
	// What is too old to be told of is not kept.
	b.setClock(b.at.Add(8 * 24 * time.Hour))
	b.told(0)
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, mem := range b.heard {
		if len(mem.Keys) != 0 {
			t.Errorf("still kept: %v", mem.Keys)
		}
	}
}

// An alert nothing is asked for must not look as if it worked.
func TestNoRoomForAnAlert(t *testing.T) {
	b := newBench(t)
	b.bars = flat(5, 640)
	var most atomic.Int32
	most.Store(1)
	b.room = func(list []happening.Watch) []bool {
		out := make([]bool, len(list))
		for i := range out {
			out[i] = i < int(most.Load())
		}
		return out
	}
	b.found = func(w happening.Watch) happening.Found {
		if w.Words == "second" && most.Load() == 1 {
			t.Error("asked for what there is no room for")
		}
		return happening.Found{}
	}
	in := on("US:SPY", "", TriggerEvery, happens(Event{Kind: "story"}))
	first := b.create(in)
	if _, err := b.Create(in); !errors.Is(err, ErrNoRoom) {
		t.Errorf("a second: %v", err)
	}
	if _, err := b.Clone(first.ID); !errors.Is(err, ErrNoRoom) {
		t.Errorf("a copy: %v", err)
	}
	if n := b.kept.Load(); n > 1 {
		t.Errorf("room is kept for %d: a question has changed it", n)
	}
	b.create(on("US:SPY", "", "", cond(OpCrossing, 5))) // of another kind
	off := false
	in.Enabled, in.Conditions = &off, []Condition{happens(Event{Kind: "story", Words: "second"})}
	second := b.create(in)
	if _, err := b.Patch(second.ID, []byte(`{"enabled":true}`)); !errors.Is(err, ErrNoRoom) {
		t.Errorf("switched on: %v", err)
	}
	if _, err := b.Patch(first.ID, []byte(`{"message":"x"}`)); err != nil {
		t.Errorf("the one that has room: %v", err)
	}
	if _, err := b.Bulk(ActionResume, []string{second.ID}); err != nil {
		t.Fatal(err)
	}
	b.told(0)
	a, c := b.get(first.ID), b.get(second.ID)
	if a.Status != StatusActive || c.Status != StatusError || c.Error.Code != happening.NoRoom || c.Error.Zh == "" {
		t.Errorf("%s, %s %+v", a.Status, c.Status, c.Error)
	}
	most.Store(2) // another one was deleted
	if b.told(0); b.get(second.ID).Status != StatusActive {
		t.Errorf("%+v", b.get(second.ID))
	}
}

// A price that fires must not have all written anew that alerts on news
// remember.
func TestTheEventsFileIsWrittenForEventsOnly(t *testing.T) {
	b := newBench(t)
	b.bars = flat(5, 640)
	var list []Happening
	b.found = func(happening.Watch) happening.Found { return happening.Found{List: list} }
	b.create(on("US:SPY", "", TriggerEvery, happens(Event{Kind: "story"})))
	b.told(0)
	p := b.create(on("US:SPY", "", TriggerEvery, cond(OpCrossing, 700)))
	if err := b.Flush(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(b.dir, eventsName)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	b.OnQuote("US:SPY", 690)
	b.OnQuote("US:SPY", 710)
	if b.get(p.ID).TriggerCount != 1 {
		t.Fatal("the price has not fired")
	}
	if _, err := b.Patch(p.ID, []byte(`{"message":"x"}`)); err != nil {
		t.Fatal(err)
	}
	if err := b.Flush(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); err == nil {
		t.Error("written for an alert on a price")
	}
	list = []Happening{story("a", b.at.Add(time.Second))}
	if got := b.told(time.Minute); len(got) != 1 {
		t.Fatalf("%+v", got)
	}
	if err := b.Flush(); err != nil {
		t.Fatal(err)
	}
	b.reopen()
	if got := b.told(time.Minute); len(got) != 0 {
		t.Errorf("told again: %+v", got)
	}
}
