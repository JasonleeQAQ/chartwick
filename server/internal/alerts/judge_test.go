package alerts

import (
	"encoding/json"
	"errors"
	"math"
	"strings"
	"testing"
	"time"

	"chartwick/internal/indicators"
	"chartwick/internal/provider"
)

func TestQuotesFirstNeverFiresAndJumpsCount(t *testing.T) {
	b := newBench(t)
	up := b.create(on("US:SPY", "", TriggerEvery, cond(OpCrossingUp, 100)))
	down := b.create(on("US:SPY", "", TriggerEvery, cond(OpCrossingDown, 100)))
	ids := func(entries []LogEntry) string {
		s := ""
		for _, e := range entries {
			s += map[string]string{up.ID: "u", down.ID: "d"}[e.AlertID]
		}
		return s
	}
	for i, c := range []struct {
		price float64
		want  string
	}{{98, ""}, {105, "u"}, {107, ""}, {95, "d"}, {95, ""}, {100, "u"}, {101, ""}, {99, "d"}} {
		if got := ids(b.OnQuote("US:SPY", c.price)); got != c.want {
			t.Fatalf("step %d at %v fired %q, want %q", i, c.price, got, c.want)
		}
	}
}

func TestTriggersOnQuotes(t *testing.T) {
	b := newBench(t)
	once := b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 100)))
	perBar := b.create(on("US:SPY", "5m", TriggerPerBar, cond(OpCrossing, 100)))
	perMinute := b.create(on("US:SPY", "", TriggerPerMinute, cond(OpCrossing, 100)))
	in := on("US:SPY", "", TriggerEvery, cond(OpCrossing, 100))
	in.CooldownSec = 90
	cool := b.create(in)
	quote := func(p float64) string {
		got := ""
		for _, e := range b.OnQuote("US:SPY", p) {
			got += map[string]string{once.ID: "1", perBar.ID: "b", perMinute.ID: "m", cool.ID: "c"}[e.AlertID]
		}
		return got
	}
	quote(95)
	for _, c := range []struct {
		after time.Duration
		price float64
		want  string
	}{
		{0, 105, "1bmc"},
		{10 * time.Second, 95, ""},
		{55 * time.Second, 105, "m"},  // 65 s later
		{30 * time.Second, 95, "c"},   // 95 s
		{4 * time.Minute, 105, "bmc"}, // another 5 minutes' bar
	} {
		b.setClock(b.at.Add(c.after))
		if got := quote(c.price); got != c.want {
			t.Fatalf("at %s: %q, want %q", b.at.Format("15:04:05"), got, c.want)
		}
	}
	if a := b.get(once.ID); a.Enabled || a.Status != StatusTriggered || a.TriggerCount != 1 {
		t.Fatalf("once: %+v", a)
	}
}

// "Every time" of a state that lasts is each time it begins, or after each
// cooldown while it lasts.
func TestStatesThatLast(t *testing.T) {
	b := newBench(t)
	every := b.create(on("US:SPY", "", TriggerEvery, cond(OpGreater, 100)))
	in := on("US:SPY", "", TriggerEvery, cond(OpGreater, 100))
	in.CooldownSec = 60
	cool := b.create(in)
	n := map[string]int{}
	for i, p := range []float64{101, 102, 103, 99, 104, 105} {
		b.setClock(b.at.Add(25 * time.Second))
		for _, e := range b.OnQuote("US:SPY", p) {
			n[e.AlertID]++
		}
		_ = i
	}
	if n[every.ID] != 2 || n[cool.ID] != 2 {
		t.Fatalf("every %d, with a cooldown %d; want 2 and 2", n[every.ID], n[cool.ID])
	}
}

func TestRestartNeitherRepeatsNorMisses(t *testing.T) {
	b := newBench(t)
	a := b.create(on("US:SPY", "", TriggerEvery, cond(OpCrossingUp, 100)))
	b.OnQuote("US:SPY", 95)
	if n := len(b.OnQuote("US:SPY", 101)); n != 1 {
		t.Fatalf("fired %d times", n)
	}
	b.reopen()
	if n := len(b.OnQuote("US:SPY", 102)); n != 0 {
		t.Fatal("fired again after a restart")
	}
	b.OnQuote("US:SPY", 97)
	b.reopen() // the price goes over the line while the server is down
	if n := len(b.OnQuote("US:SPY", 103)); n != 1 {
		t.Fatal("the crossing during the restart was missed")
	}
	if got := b.get(a.ID); got.TriggerCount != 2 || len(b.Log(0)) != 2 {
		t.Fatalf("count %d, log %d", got.TriggerCount, len(b.Log(0)))
	}
	// Switched off and on it begins anew.
	b.OnQuote("US:SPY", 97)
	if _, err := b.Bulk(ActionPause, []string{a.ID}); err != nil {
		t.Fatal(err)
	}
	b.OnQuote("US:SPY", 104)
	b.setClock(b.at.Add(time.Second))
	if _, err := b.Bulk(ActionResume, []string{a.ID}); err != nil {
		t.Fatal(err)
	}
	if n := len(b.OnQuote("US:SPY", 105)); n != 0 {
		t.Fatal("what happened while it was paused fired")
	}
}

func TestChartPricesStandInForSilentQuotes(t *testing.T) {
	b := newBench(t)
	b.create(on("US:SPY", "", TriggerEvery, cond(OpCrossing, 100)))
	b.OnQuote("US:SPY", 99.9)
	if n := len(b.OnChartPrice("US:SPY", 100.1)); n != 0 {
		t.Fatal("two sources took turns")
	}
	b.mu.Lock()
	b.last["US:SPY"] = lastPrice{price: 99.9, at: time.Now().Add(-time.Minute)}
	b.mu.Unlock()
	if n := len(b.OnChartPrice("US:SPY", 100.1)); n != 1 {
		t.Fatal("nobody watched")
	}
}

func TestBarsWicksGapsAndRefreshes(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 98)
	in := on("US:SPY", "1m", TriggerEvery, cond(OpCrossing, 100))
	in.Message = "{{high}}" // a quote does not know it
	b.create(in)
	step := func(name string, want int) {
		t.Helper()
		if n := len(b.judgeBars()); n != want {
			t.Fatalf("%s: fired %d, want %d", name, n, want)
		}
	}
	step("first look", 0)
	b.bar(1, 98, 101, 98, 99)
	step("wick up", 1)
	step("the same bars again", 0)
	b.bar(1, 98, 101, 98, 99.5)
	step("the old wick is no news", 0)
	b.bar(1, 98, 101, 98, 100.5)
	step("now the price itself", 1)
	b.bar(2, 103, 104, 102, 103)
	step("stays above", 0)
	b.bar(3, 97, 98, 96, 97)
	step("gap down", 1)
	b.reopen()
	step("after a restart", 0)
	b.bar(4, 97, 97, 97, 97)
	b.bar(5, 103, 104, 97, 103)
	b.bar(6, 104, 104, 103, 104)
	step("two bars later", 1)
}

func TestBarCloseWaitsForTheClose(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 98)
	a := b.create(on("US:SPY", "1m", TriggerBarClose, cond(OpCrossingUp, 100)))
	if a.Status != StatusActive {
		t.Fatalf("%+v", a)
	}
	if n := b.tick(0, 98); n != 0 {
		t.Fatal("fired at the start")
	}
	b.bar(1, 98, 105, 98, 104)
	if n := len(b.judgeBars()); n != 0 {
		t.Fatal("fired within the bar")
	}
	b.bar(1, 98, 105, 98, 99) // back below: it never happened
	b.bar(2, 99, 103, 99, 102)
	if n := len(b.judgeBars()); n != 0 {
		t.Fatal("fired for a wick")
	}
	b.setClock(time.UnixMilli(b.bars[len(b.bars)-1].T + 66_000)) // no trade follows
	b.tick0()
	if n := len(b.Log(0)); n != 1 {
		t.Fatalf("fired %d times at the close", n)
	}
	b.bar(3, 102, 103, 102, 103)
	b.judgeBars()
	b.reopen()
	b.judgeBars()
	if n := len(b.Log(0)); n != 1 {
		t.Fatalf("one close fired %d times", n)
	}
}

// tick0 is a beat of the manager's clock.
func (b *bench) tick0() { b.Manager.tick().Wait() }

func TestSeveralConditionsMeetWithinABar(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 98)
	in := on("US:SPY", "1m", TriggerEvery, cond(OpCrossingUp, 100), cond(OpGreater, 102))
	in.Message = "{{high}}"
	b.create(in)
	b.judgeBars()
	if n := b.tick(1, 101); n != 0 {
		t.Fatal("only one holds")
	}
	if n := b.tick(1, 103); n != 1 {
		t.Fatal("both held within the bar")
	}
	if n := b.tick(1, 104); n != 0 {
		t.Fatal("one crossing fired twice")
	}
	b.tick(2, 99)
	b.tick(3, 101)
	if n := b.tick(4, 103); n != 0 {
		t.Fatal("the crossing was a bar ago")
	}
}

func TestMovingEitherWay(t *testing.T) {
	for name, c := range map[string]struct {
		prices []float64
		fires  bool // on the last one
	}{
		"up":                           {[]float64{104, 105.1}, true},
		"down":                         {[]float64{96, 94.9}, true},
		"neither":                      {[]float64{104, 101, 99.8}, false},
		"down from the highest of two": {[]float64{104, 98.7}, true},
		"up from the lowest of two":    {[]float64{96, 100.9}, true},
	} {
		b := newBench(t)
		b.bars = flat(50, 100)
		move := cond(OpMovingPct, 5)
		move.Bars = 2
		b.create(on("US:SPY", "1m", TriggerOnce, move))
		b.judgeBars()
		for i, p := range c.prices {
			want := 0
			if c.fires && i == len(c.prices)-1 {
				want = 1
			}
			if got := b.tick(i+1, p); got != want {
				t.Errorf("%s: %d fired at %v, want %d", name, got, p, want)
			}
		}
		if log := b.Log(1); c.fires && log[0].Message != "SPY moving up or down 5% in 2 bars" {
			t.Errorf("says %q", log[0].Message)
		}
	}
}

func TestMovingWithinBars(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 100)
	c := cond(OpMovingUpPct, 5)
	c.Bars = 3
	b.create(on("US:SPY", "1m", TriggerEvery, c))
	b.judgeBars()
	for i, p := range []float64{101, 102, 103} {
		if b.tick(i+1, p) != 0 {
			t.Fatalf("fired at %v", p)
		}
	}
	if b.tick(4, 104) != 0 { // of 101, three bars back
		t.Fatal("looked back too far")
	}
	if b.tick(4, 106.2) != 1 {
		t.Fatal("5% within 3 bars did not fire")
	}
}

func TestIndicatorPlot(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 100)
	sma := &Operand{Type: SrcPlot, IndicatorID: "lib:sma", Inputs: map[string]any{"Length": 3.0}}
	a := b.create(UpsertInput{
		Symbol: "US:SPY", TF: "1m", Trigger: TriggerEvery, Message: `{{plot_0}} {{plot("` + "SMA" + `")}} {{interval}}`,
		Conditions: []Condition{{Left: price(), Op: OpCrossingUp, Right: sma}},
	})
	if a.Type != TypeIndicator || a.Kind != "indicator" || a.IndicatorID != "lib:sma" {
		t.Fatalf("%+v", a)
	}
	b.judgeBars()
	b.tick(1, 97)
	b.tick(2, 96)
	b.bar(3, 104, 104, 104, 104)
	got := b.judgeBars()
	if len(got) != 1 || math.Abs(got[0].Level-99) > 1e-9 || *got[0].Value != 104 {
		t.Fatalf("%+v", got)
	}
	if !strings.HasPrefix(got[0].Message, "99 ") || !strings.HasSuffix(got[0].Message, " 1") {
		t.Fatalf("message %q", got[0].Message)
	}
	if b.tick(4, 105) != 0 {
		t.Fatal("fired twice")
	}
	quotes, charts := b.RequiredFeeds()
	if len(quotes) != 0 || len(charts) != 1 || charts[0].Symbol != "US:SPY" || charts[0].TF != "1m" {
		t.Fatalf("feeds %v %v", quotes, charts)
	}
}

func script(b *bench, name, source string) string {
	b.t.Helper()
	s, err := b.scripts.Create(name, source)
	if err != nil {
		b.t.Fatal(err)
	}
	return s.ID
}

func TestWhatScriptsSay(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 100)
	id := script(b, "Says", `//@version=6
indicator("Says", overlay=true)
plot(close)
alertcondition(close > 110, "High", "over 110 at {{close}}")
if close > 120
    alert("very high " + str.tostring(close), alert.freq_once_per_bar)
`)
	high := b.create(on("US:SPY", "1m", TriggerPerBar, Condition{Left: Operand{Type: SrcCondition, IndicatorID: id, PlotTitle: "High"}}))
	b.create(on("US:SPY", "1m", TriggerOnce, Condition{Left: Operand{Type: SrcAlert, IndicatorID: id}}))
	if high.Type != TypeScript || high.Kind != kindOther {
		t.Fatalf("%+v", high)
	}
	b.judgeBars()
	if n := b.tick(1, 105); n != 0 {
		t.Fatalf("fired %d", n)
	}
	b.bar(2, 125, 125, 125, 125)
	got := b.judgeBars()
	if len(got) != 2 || got[0].Message != "over 110 at 125" || got[1].Message != "very high 125" {
		t.Fatalf("%+v", got)
	}
	if n := b.tick(2, 126); n != 0 {
		t.Fatalf("fired %d more on the bar", n)
	}
	if n := b.tick(3, 127); n != 2 {
		t.Fatalf("fired %d on the next bar", n)
	}
}

func TestEveryAlertCallOfABar(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 100)
	id := script(b, "Calls", `//@version=6
indicator("Calls", overlay=true)
plot(close)
if close > 110
    alert("one", alert.freq_once_per_bar)
    alert("two " + str.tostring(close), alert.freq_once_per_bar)
    alert("closed " + str.tostring(close), alert.freq_once_per_bar_close)
if close > 120
    alert("all " + str.tostring(close), alert.freq_all)
`)
	b.create(on("US:SPY", "1m", "", Condition{Left: Operand{Type: SrcAlert, IndicatorID: id}}))
	said := func() string {
		var out []string
		for _, e := range b.judgeBars() {
			out = append(out, e.Message)
		}
		return strings.Join(out, ", ")
	}
	want := func(step, want string) {
		t.Helper()
		if got := said(); got != want {
			t.Fatalf("%s: %q, want %q", step, got, want)
		}
	}
	want("as it begins", "")
	b.bar(1, 111, 111, 111, 111)
	want("two calls on a bar", "one, two 111")
	b.bar(1, 111, 112, 111, 112)
	want("the same bar", "")
	b.bar(2, 100, 100, 100, 100)
	want("the bar has closed", "closed 112")
	b.bar(3, 121, 121, 121, 121)
	want("with freq_all", "one, two 121, all 121")
	b.bar(3, 121, 122, 121, 122)
	want("too soon for freq_all", "")
	b.setClock(b.at.Add(alwaysGap * time.Second))
	want("the same price", "")
	b.bar(3, 121, 123, 121, 123)
	want("freq_all again", "all 123")
	b.reopen()
	want("after a restart", "")
}

func TestStrategyMessages(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 100)
	source := `//@version=6
//@strategy_alert_message {{strategy.order.action}} from the script
strategy("Texts", overlay=true, default_qty_type=strategy.fixed, default_qty_value=2)
if close > 110
    strategy.entry("Long", strategy.long, alert_message="go long")
if close < 90
    strategy.close("Long", disable_alert=true)
`
	id := script(b, "Texts", source)
	order := Condition{Left: Operand{Type: SrcOrder, IndicatorID: id}}
	in := on("US:SPY", "1m", "", order)
	in.Message = "{{strategy.order.alert_message}}!"
	b.create(in)
	b.create(on("US:SPY", "1m", "", order))
	b.judgeBars()
	b.bar(1, 111, 111, 111, 111)
	b.judgeBars()
	b.bar(2, 112, 112, 112, 112)
	if got := b.judgeBars(); len(got) != 2 || got[0].Message != "go long!" || got[1].Message != "buy from the script" {
		t.Fatalf("%+v", got)
	}
	b.bar(3, 80, 80, 80, 80)
	b.judgeBars()
	b.bar(4, 81, 81, 81, 81)
	if got := b.judgeBars(); len(got) != 0 {
		t.Fatalf("disable_alert, yet %+v", got)
	}
}

func TestStrategyOrders(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 100)
	id := script(b, "Trades", `//@version=6
strategy("Trades", overlay=true, default_qty_type=strategy.fixed, default_qty_value=2)
if close > 110
    strategy.entry("Long", strategy.long)
if close < 90
    strategy.close("Long")
`)
	in := on("US:SPY", "1m", "", Condition{Left: Operand{Type: SrcOrder, IndicatorID: id}})
	in.Message = "{{strategy.order.action}} {{strategy.order.contracts}} {{strategy.order.id}} {{strategy.market_position}}" +
		" {{strategy.position_size}} {{strategy.market_position_size}} {{strategy.prev_market_position}} {{strategy.prev_market_position_size}} {{strategy.order.price}}"
	a := b.create(in)
	if a.Type != TypeStrategy {
		t.Fatalf("%+v", a)
	}
	b.judgeBars()
	b.tick(1, 111)
	b.bar(2, 112, 112, 112, 112) // filled at its open
	got := b.judgeBars()
	if len(got) != 1 || got[0].Message != "buy 2 Long long 2 2 flat 0 112" {
		t.Fatalf("%+v", got)
	}
	if n := b.tick(2, 113); n != 0 {
		t.Fatal("one order, two firings")
	}
	b.reopen()
	if n := len(b.judgeBars()); n != 0 {
		t.Fatal("the order again after a restart")
	}
	b.tick(3, 80)
	b.bar(4, 81, 81, 81, 81)
	if got = b.judgeBars(); len(got) != 1 || got[0].Message != "sell 2 Long flat 0 0 long 2 81" {
		t.Fatalf("%+v", got)
	}
}

// An alert trades with the properties it was given, like the report they were
// set for.
func TestStrategyProperties(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 100)
	const src = `//@version=6
strategy("Trades", overlay=true, initial_capital=1000, default_qty_type=strategy.fixed, default_qty_value=2)
if close > 110
    strategy.entry("Long", strategy.long)
if close < 90
    strategy.close("Long")
plot(strategy.netprofit)
plot(strategy.initial_capital)
`
	id := script(b, "Trades", src)
	v := func(f float64) *float64 { return &f }
	props := &indicators.StrategyProps{InitialCapital: v(6000), QtyValue: v(7), CommissionValue: v(5)}
	kind := "cash_per_order"
	props.CommissionType = &kind
	add := func(o Operand, op string, right *Operand) Alert {
		in := on("US:SPY", "1m", TriggerEvery, Condition{Left: o, Op: op, Right: right})
		in.Message = "{{strategy.order.action}} {{strategy.order.contracts}}"
		return b.create(in)
	}
	rich := add(Operand{Type: SrcOrder, IndicatorID: id, Strategy: props}, "", nil)
	plain := add(Operand{Type: SrcOrder, IndicatorID: id}, "", nil)
	// 7 bought at 112 and sold at 81, less two commissions; without the properties it is -62.
	cost := add(Operand{Type: SrcPlot, IndicatorID: id, Plot: 0, Strategy: props}, OpLess, number(-226))
	less := add(Operand{Type: SrcPlot, IndicatorID: id, Plot: 0}, OpLess, number(-63))
	capital := add(Operand{Type: SrcPlot, IndicatorID: id, Plot: 1, Strategy: props}, OpGreater, number(5999))
	poor := add(Operand{Type: SrcPlot, IndicatorID: id, Plot: 1}, OpGreater, number(1000))
	if rich.Conditions[0].Left.Strategy == nil {
		t.Fatal("the properties were not kept")
	}
	b.judgeBars()
	said := map[string][]string{}
	hear := func() {
		for _, e := range b.judgeBars() {
			said[e.AlertID] = append(said[e.AlertID], e.Message)
		}
	}
	b.tick(1, 111)
	b.bar(2, 112, 112, 112, 112)
	hear()
	b.tick(3, 80)
	b.bar(4, 81, 81, 81, 81)
	hear()
	b.reopen()
	b.bar(5, 82, 82, 82, 82)
	hear()
	if got := strings.Join(said[rich.ID], ", "); got != "buy 7, sell 7" {
		t.Errorf("with the properties: %q", got)
	}
	if got := strings.Join(said[plain.ID], ", "); got != "buy 2, sell 2" {
		t.Errorf("without: %q", got)
	}
	for _, x := range []struct {
		what  string
		a     Alert
		fires bool
	}{{"commission", cost, true}, {"no commission", less, false}, {"capital", capital, true}, {"own capital", poor, false}} {
		if got := b.get(x.a.ID).TriggerCount > 0; got != x.fires {
			t.Errorf("%s: fired %v", x.what, got)
		}
	}

	bad := on("US:SPY", "1m", "", Condition{Left: Operand{Type: SrcOrder, IndicatorID: id, Strategy: &indicators.StrategyProps{InitialCapital: v(-1)}}})
	if _, err := b.Create(bad); !errors.Is(err, ErrInvalidAlert) {
		t.Errorf("a negative capital: %v", err)
	}
	other := script(b, "X", "//@version=6\nindicator(\"X\")\nplot(close)\n")
	if a := add(Operand{Type: SrcPlot, IndicatorID: other, Strategy: props}, OpGreater, number(1)); a.Conditions[0].Left.Strategy != nil {
		t.Error("an indicator has no properties")
	}
}

func TestScriptErrorsShowAndClear(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 100)
	good := "//@version=6\nindicator(\"X\")\nplot(close + 1)\n"
	id := script(b, "X", good)
	a := b.create(on("US:SPY", "1m", TriggerEvery, Condition{
		Left: Operand{Type: SrcPlot, IndicatorID: id}, Op: OpCrossing, Right: number(110),
	}))
	b.judgeBars()
	if _, err := b.scripts.Update(id, "X", "//@version=6\nindicator(\"X\")\nplot(clos)\n"); err != nil {
		t.Fatal(err)
	}
	b.tick(1, 101)
	if got := b.get(a.ID); got.Status != StatusError || got.Error.Code != ErrScript {
		t.Fatalf("status %s %+v", got.Status, got.Error)
	}
	if _, err := b.scripts.Update(id, "X", good); err != nil {
		t.Fatal(err)
	}
	b.tick(2, 112)
	if got := b.get(a.ID); got.Status != StatusActive || got.TriggerCount != 1 {
		t.Fatalf("status %s, count %d: it did not go on from before the error", got.Status, got.TriggerCount)
	}
}

func TestWatchlistFiresPerSymbol(t *testing.T) {
	b := newBench(t)
	b.lists["w"] = []string{"US:SPY", "US:AAPL", "US:SPY"}
	a := b.create(UpsertInput{Watchlist: "w", Trigger: TriggerOnce, Conditions: []Condition{cond(OpCrossing, 100)}, Message: "{{ticker}}"})
	b.OnQuote("US:SPY", 99)
	b.OnQuote("US:AAPL", 99)
	if got := b.OnQuote("US:SPY", 101); len(got) != 1 || got[0].Message != "SPY" || got[0].Type != TypeWatchlist {
		t.Fatalf("%+v", got)
	}
	if len(b.OnQuote("US:SPY", 99)) != 0 || !b.get(a.ID).Enabled {
		t.Fatal("once is once for each symbol")
	}
	b.lists["w"] = append(b.lists["w"], "US:MSFT")
	b.WatchlistsChanged()
	if quotes, _ := b.RequiredFeeds(); len(quotes) != 3 {
		t.Fatalf("feeds %v", quotes)
	}
	b.lists["w"] = b.lists["w"][:2]
	b.WatchlistsChanged()
	if got := b.OnQuote("US:AAPL", 101); len(got) != 1 {
		t.Fatalf("%+v", got)
	}
	if got := b.get(a.ID); got.Status != StatusTriggered {
		t.Fatalf("all fired: %+v", got)
	}
	delete(b.lists, "w")
	if _, err := b.Bulk(ActionRestart, []string{a.ID}); err != nil {
		t.Fatal(err)
	}
	if got := b.get(a.ID); got.Status != StatusError || got.Error.Code != ErrNoWatchlist {
		t.Fatalf("%+v", got)
	}
}

func TestDrawingToolsOfTheFrontEnd(t *testing.T) {
	for tool, want := range map[string]string{
		"hline": ShapeLevel, "hray": ShapeLevel, "cross": ShapeLevel, "trendline": ShapeLine, "infoline": ShapeLine, "angle": ShapeLine,
		"arrow": ShapeLine, "ray": ShapeLine, "extended": ShapeLine, "channel": ShapeChannel, "rectangle": ShapeBox, "fib": ShapeLevels, "fibext": ShapeLevels,
	} {
		if got := toolShapes[toolKey(tool)]; got != want {
			t.Errorf("%s: %q, want %q", tool, got, want)
		}
	}
	d := Drawing{Shape: ShapeLine, Tool: "trendline", Points: []Anchor{{0, 1}, {60, 2}}}
	var now docDrawing
	if err := json.Unmarshal([]byte(`{"id":"d","tool":"trendline","points":[{"t":0,"p":1},{"t":60,"p":2}],"style":{"extendL":true,"extendR":false}}`), &now); err != nil {
		t.Fatal(err)
	}
	if !d.follow(now, 1) || !d.ExtendLeft || d.ExtendRight {
		t.Errorf("%+v", d)
	}
	now.Tool = strings.Repeat("x", 1000) // from a document, not checked like an alert
	if d.follow(now, 1); d.Tool != "trendline" {
		t.Errorf("took over a tool's name of %d characters", len(d.Tool))
	}
}

func TestDrawingIsFollowed(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 100)
	t0 := testStart.Unix()
	a := b.create(on("US:SPY", "1m", TriggerEvery, Condition{Left: price(), Op: OpCrossing, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{
		DocID: "l~US:SPY", ID: "d1", Tool: "trendLine", ExtendRight: true, Points: []Anchor{{t0 - 600, 105}, {t0, 105}},
	}}}))
	if a.Type != TypeDrawing || a.Conditions[0].Right.Drawing.Shape != ShapeLine {
		t.Fatalf("%+v", a)
	}
	b.judgeBars()
	if b.tick(1, 104) != 0 || b.tick(2, 106) != 1 {
		t.Fatal("the line was not crossed at 105")
	}
	doc := `{"drawings":[{"id":"d1","tool":"trendLine","points":[{"t":1,"p":110},{"t":2,"p":110}],"style":{"extend":"right"}}]}`
	b.FollowDrawings("l~US:SPY", 0, []byte(doc), false)
	if b.tick(3, 107) != 0 || b.tick(4, 111) != 1 {
		t.Fatal("the edit was not followed")
	}
	b.FollowDrawings("l~US:SPY", 0, nil, false)
	if d := b.get(a.ID).Conditions[0].Right.Drawing; !d.Gone || d.Points[0].P != 110 {
		t.Fatalf("%+v", d)
	}
}

// An alert that counts the hours before and after the regular ones in is judged
// on the prices of all of them, one for the regular hours on none of the others.
func TestPricesOutsideTheRegularHours(t *testing.T) {
	b := newBench(t)
	in := on("US:SPY", "", TriggerEvery, cond(OpCrossing, 100))
	in.Session = provider.SessionETH
	all := b.create(in)
	in.Session = provider.SessionRTH
	usual := b.create(in)
	quotes, charts := b.RequiredFeeds()
	if len(quotes) != 1 || quotes[0] != "US:SPY" || len(charts) != 1 || charts[0].Interval != "1m+eth" {
		t.Fatalf("%v, %v", quotes, charts)
	}
	b.OnQuote("US:SPY", 99)
	b.OnAllDayQuote("US:SPY", 99)
	if got := b.OnAllDayQuote("US:SPY", 101); len(got) != 1 || got[0].AlertID != all.ID {
		t.Fatalf("%+v", got)
	}
	if got := b.OnAllDayChartPrice("US:SPY", 99); len(got) != 0 {
		t.Fatalf("a chart's price while quotes come: %+v", got)
	}
	// The regular price stays below: the evening's 101 was never one of its.
	if got := b.OnQuote("US:SPY", 99.5); len(got) != 0 {
		t.Fatalf("%+v", got)
	}
	if got := b.OnQuote("US:SPY", 100.5); len(got) != 1 || got[0].AlertID != usual.ID {
		t.Fatalf("%+v", got)
	}
}

// Quotes do not say the price of another session than a symbol's own where
// they are not of a US stock: an alert for that is judged on its bars.
func TestAnotherSessionIsJudgedOnItsBars(t *testing.T) {
	b := newBench(t)
	in := on("CME:NQ", "", TriggerEvery, cond(OpCrossing, 100))
	in.Session = provider.SessionRTH
	a := b.create(in)
	in.Session = provider.SessionETH // what CME:NQ has anyway
	usual := b.create(in)
	if a.Session != provider.SessionRTH || usual.Session != "" {
		t.Fatalf("%q, %q", a.Session, usual.Session)
	}
	b.OnQuote("CME:NQ", 99)
	if got := b.OnQuote("CME:NQ", 101); len(got) != 1 || got[0].AlertID != usual.ID {
		t.Fatalf("%+v", got)
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.groups) != 1 {
		t.Fatalf("%d series", len(b.groups))
	}
	for s := range b.groups {
		if _, session := provider.SplitInterval(s.Interval); session != provider.SessionRTH {
			t.Fatalf("judged on %+v", s)
		}
	}
}

// A script is worked out on the older prices its chart shows.
func TestAlertOnPricesWithTheDividends(t *testing.T) {
	b := newBench(t)
	in := on("US:SPY", "1m", TriggerBarClose, cond(OpCrossing, 100))
	usual := b.create(in)
	in.Adj = provider.AdjSplits
	a := b.create(in)
	in.Symbol = "TVC:SPX"
	index := b.create(in)
	if a.Adj != provider.AdjSplits || usual.Adj != "" || index.Adj != "" {
		t.Fatalf("%q, %q, %q", a.Adj, usual.Adj, index.Adj)
	}
	b.mu.Lock()
	seen := map[string]bool{}
	for s := range b.groups {
		seen[s.Interval] = true
	}
	b.mu.Unlock()
	if len(seen) != 2 || !seen["1m"] || !seen["1m+splits"] {
		t.Fatalf("%v", seen)
	}
	in = usual.input()
	in.Adj = "none"
	if _, err := b.Create(in); err == nil {
		t.Fatal("an adjustment there is not")
	}
}

// A script whose data does not come holds up its own alert, not those on
// other symbols that wait for a bar to be over.
func TestASlowScriptDelaysNoOtherAlert(t *testing.T) {
	b := newBench(t)
	b.bars, b.silent = flat(50, 98), "US:TLT"
	id := script(b, "Asks", "//@version=6\nindicator(\"Asks\")\nplot(request.security(\"US:TLT\", \"60\", close), \"P\")\n")
	plain := b.create(on("US:SPY", "1m", TriggerBarClose, cond(OpCrossingUp, 100)))
	b.tick(0, 98)
	b.bar(1, 98, 105, 98, 104)
	b.judgeBars()
	for _, symbol := range []string{"US:QQQ", "US:DIA", "US:IWM", "US:AAPL", "US:MSFT"} {
		b.create(on(symbol, "1m", TriggerBarClose, Condition{Left: Operand{Type: SrcPlot, IndicatorID: id, PlotTitle: "P"}, Op: OpGreater, Right: number(1)}))
	}
	b.setClock(b.at.Add(2 * time.Minute))
	b.mu.Lock()
	for _, g := range b.groups {
		g.due = 1
	}
	b.mu.Unlock()
	end := time.Now().Add(5 * time.Second)
	b.Manager.tick()
	for b.get(plain.ID).TriggerCount == 0 && time.Now().Before(end) {
		time.Sleep(10 * time.Millisecond)
	}
	if time.Now().After(end) {
		t.Fatal("it waits for the scripts of the others")
	}
}

// An alert that is quiet because its script fails says so in the log: once,
// not each time it is tried, and not again after a restart.
func TestScriptErrorsAreLogged(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 100)
	id := script(b, "X", "//@version=6\nindicator(\"X\")\nk = input.int(1)\nif k > 1 and barstate.islast\n    runtime.error(\"too much at \" + str.tostring(close))\nplot(close)\n")
	with := func(k float64) Alert {
		return b.create(on("US:SPY", "1m", TriggerEvery, Condition{
			Left: Operand{Type: SrcPlot, IndicatorID: id, Inputs: map[string]any{"in_0": k}}, Op: OpCrossing, Right: number(110)}))
	}
	with(1)
	bad := with(2)
	b.judgeBars()
	for i := range 5 {
		b.tick(1+i, 101+float64(i))
	}
	log := b.Log(0)
	if len(log) != 1 || log[0].AlertID != bad.ID || log[0].Problem == nil || !strings.Contains(log[0].Message, "too much") {
		t.Fatalf("%+v", log)
	}
	if got := b.get(bad.ID); got.TriggerCount != 0 {
		t.Errorf("it counts as fired %d times", got.TriggerCount)
	}
	st := b.states[stateKey(bad.ID, "US:SPY")]
	st.FailedAt -= failedAgain
	b.tick(7, 109)
	if n := len(b.Log(0)); n != 2 {
		t.Errorf("%d entries an hour later", n)
	}
}
