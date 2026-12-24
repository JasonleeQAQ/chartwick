package app

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"chartwick/internal/events"
	"chartwick/internal/paper"
	"chartwick/internal/provider"
)

// payer is a source of events with one dividend, and a split once it is told.
type payer struct {
	mu    sync.Mutex
	now   time.Time
	found events.Found
}

func (p *payer) Covers(string) bool { return true }

func (p *payer) Events(context.Context, string) (events.Found, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.found, nil
}

func (p *payer) set(at string, list ...events.Event) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.now, _ = time.Parse(time.RFC3339, at)
	if len(list) > 0 {
		p.found = events.Found{Events: list, Sources: []string{"Test"}}
	}
}

func (p *payer) clock() time.Time {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.now
}

// Paper trading on the real store of events: the ex-date is corrected before
// the day of payment and that day after it, and the shares split in between, so
// that the source tells the amount for the new ones. 10 shares get 0.40 each,
// once.
func TestADividendOfTheEventsIsPaidOnce(t *testing.T) {
	paid := func(ex, on string, amount float64) events.Event {
		return events.Event{Kind: events.Dividend, Date: ex, Paid: on, Amount: amount, Currency: "USD"}
	}
	p := &payer{}
	p.set("2026-12-16T15:00:00Z", paid("2026-12-17", "2026-12-29", 0.40))
	store, err := events.NewStore(p, t.TempDir(), p.clock)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	zone := func(string) string { return "America/New_York" }
	open := func() *paper.Manager {
		m, err := paper.Open(paper.Config{
			DataDir: dir, Every: time.Hour, Now: p.clock,
			Normalize: func(s string) (string, bool) { return s, true },
			Info:      func(_ context.Context, s string) (provider.Info, error) { return provider.StaticInfo(s) },
			Bars:      func(context.Context, string, string, bool, int64, int) ([]paper.Bar, error) { return nil, nil },
			Splits:    splitsOf(store, zone), Dividends: dividendsOf(store, zone),
		})
		if err != nil {
			t.Fatal(err)
		}
		return m
	}
	m := open()
	var a struct {
		ID      string
		Balance float64
		Due     []paper.Payout
	}
	look := func() {
		t.Helper()
		a.Due = nil
		if err := json.Unmarshal(m.Accounts()[0], &a); err != nil {
			t.Fatal(err)
		}
	}
	look()
	m.OnQuote("US:TEST", 399)
	m.OnQuote("US:TEST", 400)
	if _, o, err := m.Place(t.Context(), a.ID, paper.Request{Symbol: "US:TEST", Side: paper.Buy, Type: paper.Market, Qty: 10}, nil); err != nil || o.Status != paper.Filled {
		t.Fatalf("%+v %v", o, err)
	}
	// The store answers with what it knows and asks in the background.
	settle := func(done func() bool) {
		t.Helper()
		for range 400 {
			m.Poll(t.Context())
			if look(); done() {
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
		t.Fatalf("balance %v, due %+v", a.Balance, a.Due)
	}
	p.set("2026-12-18T15:00:00Z", paid("2026-12-18", "2026-12-29", 0.40))
	settle(func() bool { return len(a.Due) == 1 && a.Due[0].Amount == 4 })
	split := events.Event{Kind: events.Split, Date: "2026-12-22", Ratio: "4:1"}
	p.set("2026-12-22T14:30:05Z", split, paid("2026-12-18", "2026-12-29", 0.10))
	settle(func() bool {
		m.OnQuote("US:TEST", 100)
		look()
		return len(a.Due) == 1 && a.Due[0].Amount == 4
	})
	p.set("2026-12-29T15:00:00Z")
	settle(func() bool { return a.Balance == 100_004 && len(a.Due) == 0 })
	m.Close()
	p.set("2027-01-05T15:00:00Z", split, paid("2026-12-18", "2027-01-05", 0.10))
	m = open()
	defer m.Close()
	for range 50 {
		m.Poll(t.Context())
		time.Sleep(2 * time.Millisecond)
	}
	if look(); a.Balance != 100_004 || len(a.Due) != 0 {
		t.Fatalf("balance %v, due %+v", a.Balance, a.Due)
	}
}
