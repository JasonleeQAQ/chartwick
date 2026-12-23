package alerts

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"chartwick/internal/provider"
)

// A tape is bars that go by, with what an alert on a script says to each.
type tape struct {
	*bench
	said []string
	by   map[string][]string // of each alert, by its id
}

func (p *tape) look(what string) {
	p.t.Helper()
	for _, e := range p.judgeBars() {
		p.said = append(p.said, what+": "+e.Message)
		if p.by != nil {
			p.by[e.AlertID] = append(p.by[e.AlertID], what+": "+e.Message)
		}
	}
}

// The bars of a minute close at 105, 108, 114 and 90; what is asked for is
// over 110. The first one is over it for a moment only.
func (p *tape) play() {
	p.t.Helper()
	p.look("begin")
	p.bar(1, 105, 111, 105, 111)
	p.look("1 at 111")
	p.bar(1, 105, 112, 105, 112)
	p.look("1 at 112")
	p.bar(1, 105, 112, 105, 108)
	p.look("1 at 108")
	p.bar(2, 108, 113, 108, 113)
	p.look("2 at 113")
	p.bar(2, 108, 114, 108, 114)
	p.look("2 at 114")
	p.at = testStart.Add(3*time.Minute + 6*time.Second)
	p.look("2 over")
	p.bar(3, 114, 114, 114, 114)
	p.look("3 at 114")
	p.bar(3, 114, 114, 90, 90)
	p.look("3 at 90")
	p.bar(4, 91, 91, 91, 91)
	p.look("4 at 91")
}

// What a script may say, and when: an indicator while a bar goes on, unless
// it asks for the close; a strategy at the close, unless it is calculated on
// every tick.
func TestWhenAScriptIsHeard(t *testing.T) {
	const everyBar, atTheClose = "1 at 111: c 111, 2 at 113: c 113, 3 at 114: c 114", "2 over: c 114"
	indicator := func(freq, only string) string {
		return fmt.Sprintf("//@version=6\nindicator(\"X\")\nplot(close)\nif close > 110%s\n    alert(\"c \" + str.tostring(close), alert.freq_%s)\n", only, freq)
	}
	strategy := func(settings, freq string) string {
		return fmt.Sprintf(`//@version=6
strategy("X"%s)
if close > 110
    strategy.entry("L", strategy.long, comment="up")
    alert("c " + str.tostring(close), alert.freq_%s)
if close < 100
    strategy.close("L")
`, settings, freq)
	}
	cases := []struct{ name, source, kind, want string }{
		{"once per bar", indicator("once_per_bar", ""), SrcAlert, everyBar},
		{"all", indicator("all", ""), SrcAlert, everyBar}, // again only after alwaysGap
		{"once per bar close", indicator("once_per_bar_close", ""), SrcAlert, atTheClose},
		{"isconfirmed", indicator("once_per_bar", " and barstate.isconfirmed"), SrcAlert, atTheClose},
		{"isrealtime and isconfirmed", indicator("once_per_bar", " and barstate.isrealtime and barstate.isconfirmed"), SrcAlert, atTheClose},
		{"isrealtime at the close", indicator("once_per_bar_close", " and barstate.isrealtime"), SrcAlert, atTheClose},
		{"not ishistory at the close", indicator("once_per_bar_close", " and not barstate.ishistory"), SrcAlert, atTheClose},
		{"islast at the close", indicator("once_per_bar_close", " and barstate.islast"), SrcAlert, atTheClose},
		{"a strategy", strategy("", "once_per_bar"), SrcAlert, atTheClose},
		{"a strategy, all", strategy("", "all"), SrcAlert, atTheClose},
		{"a strategy on every tick", strategy(", calc_on_every_tick=true", "once_per_bar"), SrcAlert, everyBar},
		{"orders", strategy("", "all"), SrcOrder, "3 at 114: buy 114 L up, 4 at 91: sell 91 L L"},
		{"a stop order", "//@version=6\nstrategy(\"X\")\nif strategy.position_size == 0\n    strategy.entry(\"S\", strategy.long, stop=112)\n", SrcOrder, "1 at 112: buy 112 S S"},
		{"orders at the close", strategy(", process_orders_on_close=true", "all"), SrcOrder, "2 over: buy 114 L up, 4 at 91: sell 90 L L"},
	}
	p := &tape{bench: newBench(t), by: map[string][]string{}}
	p.bars = flat(50, 105)
	var ids []string
	for _, c := range cases {
		in := on("US:SPY", "1m", "", Condition{Left: Operand{Type: c.kind, IndicatorID: script(p.bench, c.name, c.source)}})
		if c.kind == SrcOrder {
			in.Message = "{{strategy.order.action}} {{strategy.order.price}} {{strategy.order.id}} {{strategy.order.comment}}"
		}
		ids = append(ids, p.create(in).ID)
	}
	p.play()
	for i, c := range cases {
		if got := strings.Join(p.by[ids[i]], ", "); got != c.want {
			t.Errorf("%s:\n got %q\nwant %q", c.name, got, c.want)
		}
	}
}

// An alert that begins while its bar goes on is of that bar, whichever way the
// script says it; what was over is past.
func TestAnAlertBeginsWithinABar(t *testing.T) {
	const source = `//@version=6
indicator("X")
plot(close)
alertcondition(close > 110, "High", "condition {{close}}")
if close > 110
    alert("call " + str.tostring(close))
    alert("closed " + str.tostring(close), alert.freq_once_per_bar_close)
`
	begin := func(over bool) *tape {
		p := &tape{bench: newBench(t)}
		p.bars = append(flat(50, 105)[1:], provider.Bar{T: testStart.UnixMilli() + 60_000, O: 111, H: 111, L: 111, C: 111, V: 1})
		p.at = testStart.Add(90 * time.Second)
		if over {
			p.at = testStart.Add(3 * time.Minute)
		}
		id := script(p.bench, "X", source)
		p.create(on("US:SPY", "1m", TriggerPerBar, Condition{Left: Operand{Type: SrcCondition, IndicatorID: id, PlotTitle: "High"}}))
		p.create(on("US:SPY", "1m", "", Condition{Left: Operand{Type: SrcAlert, IndicatorID: id}}))
		p.look("begin")
		return p
	}
	p := begin(false)
	if got := strings.Join(p.said, ", "); got != "begin: condition 111, begin: call 111" {
		t.Errorf("within the bar: %q", got)
	}
	p.said, p.at = nil, testStart.Add(2*time.Minute+6*time.Second)
	if p.look("over"); strings.Join(p.said, ", ") != "over: closed 111" {
		t.Errorf("at its close: %q", p.said)
	}
	if p = begin(true); p.said != nil {
		t.Errorf("a bar that was over: %q", p.said)
	}
}

// Some sources go on changing a bar after its next has begun, or have none
// after it for a while: a close is told of when it is one.
func TestACloseIsJudgedOnItsLastPrices(t *testing.T) {
	const source = `//@version=6
strategy("X")
alertcondition(close > 110, "High", "condition {{close}}")
if close > 110
    strategy.entry("L", strategy.long)
    alert("strategy " + str.tostring(close))
plot(close)
`
	start := func() *tape {
		p := &tape{bench: newBench(t)}
		p.late = provider.Lateness{Most: 40 * time.Second, Least: 25 * time.Second}
		p.bars = flat(50, 105)
		id := script(p.bench, "X", source)
		p.create(on("US:SPY", "1m", TriggerBarClose, Condition{Left: Operand{Type: SrcCondition, IndicatorID: id, PlotTitle: "High"}}))
		p.create(on("US:SPY", "1m", "", Condition{Left: Operand{Type: SrcAlert, IndicatorID: id}}))
		in := on("US:SPY", "1m", "", Condition{Left: Operand{Type: SrcOrder, IndicatorID: id}})
		in.Message = "{{strategy.order.action}} {{strategy.order.price}}"
		p.create(in)
		p.look("begin")
		p.bar(1, 105, 112, 105, 112)
		p.look("1")
		return p
	}
	step := func(p *tape, after time.Duration, want string) {
		t.Helper()
		p.at, p.said = testStart.Add(2*time.Minute+after), nil
		p.look("")
		if got := strings.Join(p.said, ""); got != want {
			t.Errorf("%s after the end: %q, want %q", after, got, want)
		}
	}
	// 112 was not the close.
	p := start()
	p.bar(2, 109, 109, 109, 109)
	step(p, 2*time.Second, "")
	p.bars[len(p.bars)-2].C = 109
	p.change(1)
	step(p, 16*time.Second, "")
	step(p, 26*time.Second, "")

	// 112 was, but for a little.
	p = start()
	p.bar(2, 113, 113, 113, 113)
	step(p, 2*time.Second, "")
	p.bars[len(p.bars)-2].C = 111.5
	p.change(1)
	step(p, 16*time.Second, "")
	step(p, 26*time.Second, ": condition 111.5: strategy 111.5: buy 113")
	step(p, 30*time.Second, "")

	// None follows: the end of the session.
	p = start()
	step(p, 30*time.Second, "")
	step(p, 41*time.Second, ": condition 112: strategy 112")
}

// Whoever waits for a close is looked after by the clock.
func TestTheClockLooksAtCloses(t *testing.T) {
	for _, kind := range []string{SrcAlert, SrcOrder} {
		p := &tape{bench: newBench(t)}
		p.bars = flat(50, 111)
		p.create(on("US:SPY", "1m", "", Condition{Left: Operand{Type: kind, IndicatorID: script(p.bench, "X", `//@version=6
strategy("X", process_orders_on_close=true)
if close > 110
    strategy.entry("L", strategy.long)
    alert("up")
`)}}))
		p.look("begin")
		p.mu.Lock()
		for _, g := range p.groups {
			if want := testStart.Add(65 * time.Second).UnixMilli(); g.due != want {
				t.Errorf("%s: looks again at %d, want %d", kind, g.due, want)
			}
		}
		p.mu.Unlock()
	}
}
