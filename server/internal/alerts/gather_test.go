package alerts

import (
	"slices"
	"sync"
	"testing"
	"time"
)

// notices are the messages sent, each the symbols it is about.
type notices struct {
	mu         sync.Mutex
	push, mail [][]string
	done       []func(WebhookResult)
}

func (n *notices) of(list []LogEntry) (out []string) {
	for _, e := range list {
		out = append(out, e.Symbol)
	}
	return out
}

func (n *notices) read() (push, mail [][]string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	return slices.Clone(n.push), slices.Clone(n.mail)
}

func (b *bench) noticed(pause time.Duration) *notices {
	n := &notices{}
	b.gather.pause = pause
	b.push = func(l []LogEntry) { n.mu.Lock(); defer n.mu.Unlock(); n.push = append(n.push, n.of(l)) }
	b.Manager.email = func(l []LogEntry, f func(WebhookResult)) {
		n.mu.Lock()
		defer n.mu.Unlock()
		n.mail, n.done = append(n.mail, n.of(l)), append(n.done, f)
	}
	return n
}

func sameNotices(a, b [][]string) bool {
	return slices.EqualFunc(a, b, func(x, y []string) bool { return slices.Equal(x, y) })
}

// crossing has an alert on the list cross 100 for each of symbols.
func (b *bench) crossing(t *testing.T, symbols ...string) Alert {
	t.Helper()
	b.lists = map[string][]string{"w": symbols}
	in := UpsertInput{Watchlist: "w", Trigger: TriggerEvery, Conditions: []Condition{cond(OpCrossing, 100)}}
	in.Notify = &Notify{Push: true, Email: true}
	a := b.create(in)
	for _, s := range symbols {
		b.OnQuote(s, 99)
	}
	for _, s := range symbols {
		if n := len(b.OnQuote(s, 101)); n != 1 {
			t.Fatalf("%s: %d fired", s, n)
		}
	}
	return a
}

func TestOneNoticeForManyShares(t *testing.T) {
	b := newBench(t)
	n := b.noticed(200 * time.Millisecond)
	b.crossing(t, "US:SPY", "US:AAPL", "US:META")
	first, all := []string{"US:SPY"}, []string{"US:SPY", "US:AAPL", "US:META"}
	if push, mail := n.read(); !sameNotices(push, [][]string{first}) || len(mail) != 0 {
		t.Fatalf("at once: %v %v", push, mail)
	}
	b.until("they are told of", func() bool { _, mail := n.read(); return len(mail) > 0 })
	if push, mail := n.read(); !sameNotices(push, [][]string{first, all}) || !sameNotices(mail, [][]string{all}) {
		t.Fatalf("then: %v %v", push, mail)
	}
	n.done[0](WebhookResult{Status: webhookOK, Code: 250})
	log := b.Log(10)
	if len(log) != 3 || slices.ContainsFunc(log, func(e LogEntry) bool { return e.Email.Status != webhookOK }) {
		t.Errorf("each has what became of the letter: %+v", log)
	}

	// One alone is told of once, and a later one is another notice.
	b.setClock(b.at.Add(time.Hour))
	b.OnQuote("US:AAPL", 99)
	b.until("the letter", func() bool { _, mail := n.read(); return len(mail) == 2 })
	if push, mail := n.read(); len(push) != 3 || !slices.Equal(push[2], []string{"US:AAPL"}) || !slices.Equal(mail[1], push[2]) {
		t.Errorf("one alone: %v %v", push, mail)
	}
}

func TestAlertsOnOneSymbolAreNotGathered(t *testing.T) {
	b := newBench(t)
	n := b.noticed(time.Hour)
	for _, s := range []string{"US:SPY", "US:AAPL"} {
		in := on(s, "", TriggerEvery, cond(OpCrossing, 100))
		in.Notify = &Notify{Push: true, Email: true}
		b.create(in)
		b.OnQuote(s, 99)
		b.OnQuote(s, 101)
	}
	want := [][]string{{"US:SPY"}, {"US:AAPL"}}
	if push, mail := n.read(); !sameNotices(push, want) || !sameNotices(mail, want) {
		t.Errorf("%v %v", push, mail)
	}
}

// What waits for more to come goes out when the program ends.
func TestGatheredBeforeTheEnd(t *testing.T) {
	b := newBench(t)
	n := b.noticed(time.Hour)
	b.crossing(t, "US:SPY", "US:AAPL")
	b.reopen()
	all := []string{"US:SPY", "US:AAPL"}
	if push, mail := n.read(); len(push) != 2 || !slices.Equal(push[1], all) || !sameNotices(mail, [][]string{all}) {
		t.Errorf("%v %v", push, mail)
	}
}
