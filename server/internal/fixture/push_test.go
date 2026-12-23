package fixture

import (
	"context"
	"testing"
	"time"

	"chartwick/internal/provider"
)

func TestPushedPricesHold(t *testing.T) {
	p := New(DefaultNow, 0)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ticks := make(chan provider.Ticker, 10)
	go func() { _ = p.Watch(ctx, []string{"US:TEST"}, func(q provider.Ticker) { ticks <- q }) }()
	<-ticks
	before := get(t, p, "US:TEST", "1m", 0, 10)
	if err := p.Push("US:TEST", 150); err != nil {
		t.Fatal(err)
	}
	if q := <-ticks; q.Last != 150 {
		t.Fatalf("%+v", q)
	}
	p.Advance(2 * time.Minute)
	if err := p.Push("US:TEST", 90); err != nil {
		t.Fatal(err)
	}
	if q := <-ticks; q.Last != 90 {
		t.Fatalf("%+v", q)
	}
	after := get(t, p, "US:TEST", "1m", 0, 12)
	if len(after) != 12 {
		t.Fatalf("%d bars", len(after))
	}
	for i := range 9 { // what was over is as it was
		if after[i] != before[i] {
			t.Fatalf("bar %d: %+v, was %+v", i, after[i], before[i])
		}
	}
	if b := after[9]; b.O != before[9].O || b.H != 150 || b.C != 150 {
		t.Errorf("pushed: %+v", b)
	}
	if b := after[10]; b.O != 150 || b.H != 150 || b.L != 150 || b.C != 150 {
		t.Errorf("held: %+v", b)
	}
	if b := after[11]; b.O != 150 || b.H != 150 || b.L != 90 || b.C != 90 {
		t.Errorf("pushed again: %+v", b)
	}
	if d := get(t, p, "US:TEST", "1d", 0, 1)[0]; d.C != 90 || d.H != 150 {
		t.Errorf("day %+v", d)
	}
}
