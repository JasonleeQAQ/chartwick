package alerts

import (
	"testing"
	"time"
)

func TestOnlyMarkedAlertsArePushed(t *testing.T) {
	b := newBench(t)
	var told []LogEntry
	b.push = func(l []LogEntry) { told = append(told, l...) }
	a := b.create(on("US:SPY", "", TriggerEvery, cond(OpCrossing, 100)))
	if a.Notify.Push {
		t.Fatal("marked without being asked")
	}
	b.OnQuote("US:SPY", 99)
	if n := len(b.OnQuote("US:SPY", 101)); n != 1 || len(told) != 0 {
		t.Fatalf("%d fired, told of %+v", n, told)
	}
	for i, want := range []int{1, 0} { // a second time there is nothing to do
		if res, err := b.Bulk(ActionPush, []string{a.ID}); err != nil || res.Done != want {
			t.Fatalf("%d: %+v %v", i, res, err)
		}
	}
	b.setClock(b.at.Add(time.Hour))
	// The mark is no reason to forget on which side the price was.
	if n := len(b.OnQuote("US:SPY", 99)); n != 1 || len(told) != 1 || !told[0].Notify.Push || told[0].Message == "" {
		t.Fatalf("%d fired, told of %+v", n, told)
	}
	if _, err := b.Bulk(ActionPause, []string{a.ID}); err != nil {
		t.Fatal(err)
	}
	if _, err := b.Bulk(ActionNoPush, []string{a.ID}); err != nil {
		t.Fatal(err)
	}
	if got := b.get(a.ID); got.Notify.Push || got.Enabled {
		t.Errorf("%+v", got)
	}
}
