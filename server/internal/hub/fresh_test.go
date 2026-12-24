package hub

import (
	"context"
	"testing"
	"time"

	"candle/market"

	"chartwick/internal/alerts"
	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// scripted gives the quotes a test sends, one after the other.
type scripted struct {
	repeating
	quotes chan provider.Ticker
	taken  chan struct{}
}

func (s *scripted) Stream(ctx context.Context, _, _ string, _ func(provider.Bar, bool, int64)) error {
	<-ctx.Done()
	return ctx.Err()
}

func (s *scripted) Watch(ctx context.Context, _ []string, fn func(provider.Ticker)) error {
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case q := <-s.quotes:
			fn(q)
			s.taken <- struct{}{}
		}
	}
}

// Two sources taking turns make no move that never happened: a price older
// than the one known, or of a session that is over, fires nothing.
func TestOldQuotesFireNothing(t *testing.T) {
	const sym, level = "TVC:SPX", 7225.45
	prov := &scripted{quotes: make(chan provider.Ticker), taken: make(chan struct{})}
	mapper, err := provider.LoadMapper("")
	if err != nil {
		t.Fatal(err)
	}
	store, err := bars.NewStore(prov, bars.Config{})
	if err != nil {
		t.Fatal(err)
	}
	m, err := alerts.Open(alerts.Config{DataDir: t.TempDir(), Mapper: mapper, Bars: store})
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	at := level
	if _, err := m.Create(alerts.UpsertInput{Symbol: sym, Trigger: alerts.TriggerOnce, Conditions: []alerts.Condition{{
		Left: alerts.Operand{Type: alerts.SrcPrice}, Op: alerts.OpCrossing, Right: &alerts.Operand{Type: alerts.SrcValue, Value: &at},
	}}}); err != nil {
		t.Fatal(err)
	}
	h := New(prov, mapper, store, Config{Alerts: m, ReconnectBase: time.Millisecond})
	defer h.Close()
	h.PinQuotes([]string{sym})

	now := time.Now().UnixMilli()
	send := func(price float64, traded int64) {
		select {
		case prov.quotes <- provider.Ticker{Symbol: sym, Last: price, Open: 7349.16, At: traded}:
			<-prov.taken
		case <-time.After(10 * time.Second):
			t.Fatal("nobody watches")
		}
	}
	fired := func() bool { return m.List()[0].TriggerCount > 0 }
	shown := func() float64 {
		h.mu.Lock()
		defer h.mu.Unlock()
		return h.lastQuotes[sym].Last
	}

	send(6893.46, now-10*86_400_000) // the first thing known is ten days old: shown, not judged
	if shown() != 6893.46 {
		t.Fatalf("shows %g", shown())
	}
	send(7297.33, now-20_000)
	send(7180, now-40*60_000) // the slower source has its turn
	if shown() != 7297.33 {
		t.Fatalf("went back to %g", shown())
	}
	send(7298, now-10_000)
	send(0, now-9_000)
	time.Sleep(200 * time.Millisecond)
	if fired() {
		t.Fatal("an old price fired")
	}
	send(7200, now-1_000) // this one is real
	for end := time.Now().Add(10 * time.Second); !fired(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("a real crossing did not fire")
		}
	}
}

func TestLateBarsAreNotThePriceOfNow(t *testing.T) {
	h := &Hub{quoteAt: map[string]int64{}}
	five := provider.Series{Symbol: "TVC:SPX", TF: "5m", Interval: "5m"}
	at := func(hour, minute int) time.Time { return time.Date(2026, 12, 22, hour, minute, 0, 0, time.UTC) }
	bar := func(hour, minute int) provider.Bar { return provider.Bar{T: at(hour, minute).UnixMilli(), C: 7300} }
	if h.isNow(five, bar(15, 30), at(16, 8)) {
		t.Fatal("half an hour late, and no quote to say so")
	}
	if !h.isNow(five, bar(16, 5), at(16, 8)) {
		t.Fatal("the running bar is of now")
	}
	h.quoteAt["TVC:SPX"] = at(16, 11).UnixMilli()
	if h.isNow(five, bar(16, 5), at(16, 12)) || !h.isNow(five, bar(16, 10), at(16, 12)) {
		t.Fatal("the quote is newer than the bar before, not than this one")
	}
	if !h.isNow(five, bar(20, 55), at(23, 0)) {
		t.Fatal("after the close the last bar is the price")
	}
	h.heardAt = map[string]int64{"TVC:SPX": at(23, 1).UnixMilli()} // a source that does not say when it was traded
	if h.isNow(five, bar(20, 55), at(23, 2)) {
		t.Fatal("a quote came after the bar was over")
	}
}

// After the close the regular price stands still. What is traded then fires the
// alerts that count those hours in, and no other.
func TestEveningPricesFireOnlyWhereTheyCount(t *testing.T) {
	const sym = "US:TEST"
	now := time.Date(2026, 12, 22, 21, 30, 0, 0, time.UTC)
	prov := &scripted{quotes: make(chan provider.Ticker), taken: make(chan struct{})}
	mapper, err := provider.LoadMapper("")
	if err != nil {
		t.Fatal(err)
	}
	store, err := bars.NewStore(prov, bars.Config{})
	if err != nil {
		t.Fatal(err)
	}
	m, err := alerts.Open(alerts.Config{DataDir: t.TempDir(), Mapper: mapper, Bars: store})
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	at := 102.0
	for _, session := range []string{provider.SessionRTH, provider.SessionETH} {
		if _, err := m.Create(alerts.UpsertInput{Symbol: sym, Session: session, Trigger: alerts.TriggerEvery, Conditions: []alerts.Condition{{
			Left: alerts.Operand{Type: alerts.SrcPrice}, Op: alerts.OpCrossing, Right: &alerts.Operand{Type: alerts.SrcValue, Value: &at},
		}}}); err != nil {
			t.Fatal(err)
		}
	}
	h := New(prov, mapper, store, Config{Alerts: m, ReconnectBase: time.Millisecond, Now: func() time.Time { return now }})
	defer h.Close()
	h.PinQuotes([]string{sym})
	closed := now.Add(-30 * time.Minute).UnixMilli()
	for i, p := range []float64{101, 101.5, 103, 103.5} {
		traded := now.Add(time.Duration(i-10) * time.Minute)
		select {
		case prov.quotes <- provider.Ticker{Symbol: sym, Last: 100, Open: 99, At: closed, Volume: 5000, Ext: market.ExtQuote{Session: market.SessionPost, Price: p, Base: 100, At: traded.UnixMilli()}}:
			<-prov.taken
		case <-time.After(10 * time.Second):
			t.Fatal("nobody watches")
		}
	}
	for _, a := range m.List() {
		if want := map[string]int{provider.SessionETH: 1}[a.Session]; a.TriggerCount != want {
			t.Errorf("session %q fired %d times", a.Session, a.TriggerCount)
		}
	}
	h.mu.Lock()
	q := h.lastQuotes[sym]
	h.mu.Unlock()
	if q.Vol != 5000 || q.Last != 100 || q.Ext.Session != "post" || q.Ext.Price != 103.5 || q.Ext.Chg < 0.0349 || q.Ext.Chg > 0.0351 || q.Ext.Until != time.Date(2026, 12, 23, 1, 0, 0, 0, time.UTC).Unix() {
		t.Errorf("%+v", q)
	}
}
