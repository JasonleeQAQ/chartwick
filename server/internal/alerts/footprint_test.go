package alerts

import (
	"context"
	"math"
	"strings"
	"testing"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

func printed(figure string, more ...any) Operand {
	in := map[string]any{"figure": figure, "rowSize": 1.0}
	for i := 0; i+1 < len(more); i += 2 {
		in[more[i].(string)] = more[i+1]
	}
	return Operand{Type: SrcFootprint, Inputs: in}
}

func coin(tf, trigger string, c Condition) UpsertInput { return on("BTCUSDT", tf, trigger, c) }

// coins is a bench with quiet minutes of BTCUSDT and bars of five of them, up
// to but without the one that opens at the start.
func coins(t *testing.T) *bench {
	b := newBench(t)
	b.of = map[string][]provider.Bar{"1m": nil, "5m": nil}
	for i := -100; i < 0; i++ {
		b.trade(i, 100, 101, 10, 5)
	}
	return b
}

// trade sets the minute n: the price went from low to high, v traded, buy of
// it bought. The bar of five minutes follows.
func (b *bench) trade(n int, low, high, v, buy float64) {
	b.t.Helper()
	minute := provider.Bar{T: testStart.UnixMilli() + int64(n)*60_000, O: low, H: high, L: low, C: high, V: v, Buy: buy}
	put := func(tf string, bar provider.Bar) {
		b.clock.Lock()
		list := b.of[tf]
		if k := len(list); k > 0 && list[k-1].T == bar.T {
			list[k-1] = bar
		} else {
			b.of[tf] = append(list, bar)
		}
		b.clock.Unlock()
		if !b.store.MergeLive("BTCUSDT", tf, bar) {
			if _, _, err := b.store.Get(context.Background(), "BTCUSDT", tf, 0, bars.DefaultLimit); err != nil {
				b.t.Fatal(err)
			}
		}
	}
	put("1m", minute)
	five := provider.Bar{T: minute.T - minute.T%300_000, L: math.Inf(1), H: math.Inf(-1)}
	for _, m := range b.of["1m"] {
		if m.T < five.T {
			continue
		}
		if five.V == 0 {
			five.O = m.O
		}
		five.H, five.L, five.C = max(five.H, m.H), min(five.L, m.L), m.C
		five.V += m.V
		five.Buy += m.Buy
	}
	put("5m", five)
	b.clock.Lock()
	defer b.clock.Unlock()
	if at := time.UnixMilli(minute.T + 1000); b.at.Before(at) {
		b.at = at
	}
}

func (b *bench) judge(tf string) []LogEntry {
	b.t.Helper()
	s, err := provider.ResolveSeries(b.mapper, "BTCUSDT", tf, "")
	if err != nil {
		b.t.Fatal(err)
	}
	return b.OnBars(context.Background(), s, 0)
}

func (b *bench) fires(what, tf string, want int) []LogEntry {
	b.t.Helper()
	got := b.judge(tf)
	if len(got) != want {
		b.t.Fatalf("%s: %d fired, want %d: %+v", what, len(got), want, got)
	}
	return got
}

func TestDeltaOfTheBar(t *testing.T) {
	b := coins(t)
	b.trade(0, 100, 101, 10, 5)
	b.create(coin("5m", TriggerPerBar, Condition{Left: printed(printDelta), Op: OpCrossingUp, Right: number(50)}))
	b.fires("begin", "5m", 0)
	b.trade(1, 100, 101, 100, 60)
	b.fires("delta 20", "5m", 0)
	b.trade(1, 100, 101, 140, 100) // the price is the same, the volume is not
	e := b.fires("delta 60", "5m", 1)[0]
	if e.Value == nil || *e.Value != 60 || !strings.Contains(e.Message, "volume delta") {
		t.Errorf("%+v", e)
	}
	b.trade(2, 100, 101, 50, 40)
	b.fires("goes on", "5m", 0)
}

// Imbalances are each told once: not again as the price moves, not again after
// a restart, but again when there are more, and on the next bar.
func TestImbalancesAreToldOnce(t *testing.T) {
	b := coins(t)
	b.trade(0, 100, 101, 10, 5)
	in := coin("5m", TriggerEvery, Condition{Left: printed(printBuyImbalance), Op: OpFires})
	a := b.create(in)
	if a.Conditions[0].Op != OpFires || a.Conditions[0].Right != nil {
		t.Errorf("made %+v", a.Conditions[0])
	}
	b.fires("begin", "5m", 0)
	b.trade(1, 100, 104, 100, 92)
	if e := b.fires("bought", "5m", 1)[0]; !strings.Contains(e.Message, "new buy imbalance") {
		t.Errorf("message %q", e.Message)
	}
	b.trade(1, 100, 104, 101, 93)
	b.fires("the same ones", "5m", 0)
	b.reopen()
	b.trade(1, 100, 104, 102, 94)
	b.fires("after a restart", "5m", 0)
	b.trade(2, 100, 108, 300, 290)
	b.fires("more of them", "5m", 1)
	b.trade(3, 100, 104, 4000, 0)
	b.fires("they go", "5m", 0)
	b.trade(5, 100, 104, 100, 90)
	b.fires("the next bar", "5m", 1)
}

// One that is made while the bar has some already is about new ones.
func TestImbalancesFromBefore(t *testing.T) {
	b := coins(t)
	b.trade(0, 100, 104, 100, 90)
	b.create(coin("5m", TriggerEvery, Condition{Left: printed(printBuyStack), Op: OpFires}))
	b.fires("begin", "5m", 0)
	b.trade(1, 100, 104, 1, 1)
	b.fires("no more of them", "5m", 0)
}

// At the close of a bar its last minute may come later than the bar itself.
func TestClosedFootprintWaitsForItsMinutes(t *testing.T) {
	b := coins(t)
	b.trade(0, 100, 101, 10, 5)
	b.create(coin("5m", TriggerBarClose, Condition{Left: printed(printBuyImbalance), Op: OpFires}))
	b.fires("begin", "5m", 0)
	for i := 1; i < 4; i++ {
		b.trade(i, 100, 101, 10, 5)
	}
	b.trade(4, 100, 104, 100, 95)
	b.fires("not over yet", "5m", 0)
	b.trade(5, 100, 101, 10, 5)
	b.setClock(b.at.Add(5 * time.Second))
	b.fires("over", "5m", 1)
	b.trade(6, 100, 101, 10, 5)
	b.fires("nothing twice", "5m", 0)
}

func TestPriceReachesThePOC(t *testing.T) {
	b := coins(t)
	b.trade(0, 105, 106, 1000, 500)
	for i := 1; i < 5; i++ {
		b.trade(i, 110, 111, 10, 5)
	}
	b.trade(5, 110, 111, 10, 5)
	right := printed(printPOC, "back", 1.0)
	a := b.create(coin("5m", TriggerPerBar, Condition{Left: price(), Op: OpCrossing, Right: &right}))
	b.fires("begin", "5m", 0)
	if now := b.get(a.ID).Now; len(now) != 1 || now[0].Right == nil || *now[0].Right < 105 || *now[0].Right > 106 {
		t.Errorf("stands at %+v", now)
	}
	b.trade(6, 107, 108, 10, 5)
	b.fires("not there yet", "5m", 0)
	b.trade(7, 104, 105, 10, 5)
	if e := b.fires("reached", "5m", 1)[0]; e.Level < 105 || e.Level > 106 {
		t.Errorf("%+v", e)
	}
}

func TestWhatAFootprintIsNotFor(t *testing.T) {
	b := newBench(t)
	poc, value := printed(printPOC), number(5)
	delta := Condition{Left: printed(printDelta), Op: OpGreater, Right: value}
	for name, in := range map[string]UpsertInput{
		"a share":           on("US:SPY", "5m", TriggerOnce, delta),
		"another exchange":  on("BITSTAMP:BTCUSD", "5m", TriggerOnce, delta),
		"no bars":           coin("", TriggerOnce, delta),
		"no such figure":    coin("5m", TriggerOnce, Condition{Left: printed("nonsense"), Op: OpGreater, Right: value}),
		"a price alone":     coin("5m", TriggerOnce, Condition{Left: poc, Op: OpCrossing, Right: value}),
		"delta and a price": coin("5m", TriggerOnce, Condition{Left: printed(printDelta), Op: OpCrossing, Right: &poc}),
		"a wild option":     coin("5m", TriggerOnce, Condition{Left: printed(printDelta, "imbalance", 1.0), Op: OpGreater, Right: value}),
		"nothing to reach":  coin("5m", TriggerOnce, Condition{Left: printed(printDelta), Op: OpFires}),
	} {
		if a, err := b.Create(in); err == nil {
			t.Errorf("%s: made %+v", name, a)
		}
	}
}

// As the page makes them: no size of a row is said, and nothing but the bars
// tells the price step of a coin.
func TestRowsWhereNoSizeIsSaid(t *testing.T) {
	for _, tc := range []struct{ price, want float64 }{{36.66, 0.01}, {91013, 1}, {0.00001234, 1e-8}, {0.1, 0.1}} {
		if got := priceStep([]provider.Bar{{O: 1, H: tc.price, L: 1, C: 1}}); math.Abs(got/tc.want-1) > 1e-9 {
			t.Errorf("step of %v: %v, want %v", tc.price, got, tc.want)
		}
	}
	b := coins(t)
	b.trade(0, 100, 101, 10, 5)
	auto := func(figure string, more ...any) Operand { return printed(figure, append(more, "rowSize", 0.0)...) }
	poc := auto(printPOC, "back", 1.0)
	at := b.create(coin("5m", TriggerOnce, Condition{Left: price(), Op: OpCrossing, Right: &poc}))
	b.create(coin("5m", TriggerEvery, Condition{Left: auto(printBuyImbalance), Op: OpFires}))
	b.fires("begin", "5m", 0)
	if now := b.get(at.ID).Now; len(now) != 1 || now[0].Right == nil || *now[0].Right < 100 || *now[0].Right > 101 {
		t.Errorf("the POC stands at %+v", now)
	}
	b.trade(1, 102, 106, 100, 90)
	if got := b.fires("bought", "5m", 1); !strings.Contains(got[0].Message, "new buy imbalance") {
		t.Errorf("%+v", got)
	}
}

// What the bars of a footprint are made of.
func TestBarsInsideAFootprint(t *testing.T) {
	b := newBench(t)
	for tf, want := range map[string]string{"1m": "1m", "5m": "1m", "1h": "1m", "4h": "1m", "1D": "1m", "1W": "1h", "1M": "1h"} {
		own, err := provider.ResolveSeries(b.mapper, "BTCUSDT", tf, "")
		if err != nil {
			t.Fatal(err)
		}
		o := printed(printBuyImbalance)
		if _, j, err := b.printJobOf(own, &o); err != nil || j.series.Interval != want {
			t.Errorf("%s of %+v, want %s: %v", tf, j, want, err)
		}
	}
}
