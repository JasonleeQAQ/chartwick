package pine

import (
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"candle/market"
)

func TestAlertEvents(t *testing.T) {
	src := `//@version=6
//@strategy_alert_message {{strategy.order.action}} {{strategy.order.contracts}} {{ticker}} now {{strategy.market_position}} {{strategy.position_size}} was {{strategy.prev_market_position}}
strategy("t")
plot(close, "Price")
plot(volume * 2, "Twice")
if close > 101
    alert("over " + str.tostring(close), alert.freq_once_per_bar_close)
alert("a", alert.freq_all)
for i = 1 to 2
    alert("b" + str.tostring(i))
alertcondition(close < open, "Falling", "{{ticker}} {{interval}} at {{close}}: {{plot_1}} {{plot(\"Price\")}} {{time}} {{other}}")
alertcondition(bar_index == 0, "First")
if bar_index == 0
    strategy.entry("L", strategy.long)
if bar_index == 1
    strategy.close("L", alert_message = "{{strategy.order.id}} at {{strategy.order.price}}")
if bar_index == 2
    strategy.entry("Q", strategy.long, disable_alert = true)
`
	s, err := Compile(src)
	if err != nil {
		t.Fatal(err)
	}
	bars := []market.Bar{bar(0, 100, 101, 99, 100), bar(1, 100, 103, 99, 102), bar(2, 103, 104, 99, 100), bar(3, 100, 101, 99, 100)}
	env := Env{IntervalMs: 3_600_000, Period: "60", Ticker: "AAA", Tick: 0.01}
	m := s.Run(nil, bars, nil, 0, env)
	if m.Err != nil {
		t.Fatal(m.Err)
	}
	var got []string
	for _, e := range m.AlertEvents(0) {
		if e.Time != bars[e.Bar].T {
			t.Errorf("time of %+v", e)
		}
		got = append(got, string(rune('0'+e.Bar))+" "+e.Kind+" "+e.Title+" "+e.Freq+": "+e.Message)
	}
	want := []string{
		"0 alert  all: a", "0 alert  once_per_bar: b1", "0 condition First : First",
		"1 alert  once_per_bar_close: over 102", "1 alert  all: a", "1 alert  once_per_bar: b1", "1 order L : buy 1 AAA now long 1 was flat",
		"2 alert  all: a", "2 alert  once_per_bar: b1", "2 condition Falling : AAA 60 at 100: " + numText(bars[2].V*2) + " 100 1970-01-01T02:00:00Z {{other}}",
		"2 order L : L at 103",
		"3 alert  all: a", "3 alert  once_per_bar: b1",
	}
	if !slices.Equal(got, want) {
		t.Errorf("got  %q\nwant %q", got, want)
	}
	if e := m.AlertEvents(1)[0]; e.Line != 7 || e.Bar != 1 {
		t.Errorf("%+v, want line 7 of bar 1", e)
	}
	if m.AlertCalls[1].Message != "b2" { // as ever: the last of the bar
		t.Errorf("AlertCalls %+v", m.AlertCalls)
	}
	// The newest bar again, now over 101: its alerts are those of the last run.
	n := len(m.AlertEvents(0))
	bars[3].C = 101.5
	m = s.Run(m, bars, nil, 3, env)
	if l := len(m.AlertEvents(0)); l != n+1 {
		t.Errorf("%d events, want %d", l, n+1)
	}
}

func TestProfileOfLines(t *testing.T) {
	src := `//@version=6
indicator("t")
f(x) =>
    sum = 0.0
    for i = 1 to 50
        sum += x * i
    sum
a = f(close)
if bar_index % 2 == 0
    a += 1
plot(a)
`
	s, err := Compile(src)
	if err != nil {
		t.Fatal(err)
	}
	env := Env{IntervalMs: 3_600_000, Profile: true}
	m := s.Run(nil, testBars(100), nil, 0, env)
	if m.Err != nil {
		t.Fatal(m.Err)
	}
	lines := map[int]LineProfile{}
	var all, first time.Duration
	for _, l := range m.Profile() {
		lines[l.Line] = l
		all += l.Self
	}
	for line, count := range map[int]int{4: 100, 5: 100, 6: 5000, 8: 100, 9: 100, 10: 50, 11: 100} {
		if lines[line].Count != count {
			t.Errorf("line %d ran %d times, want %d", line, lines[line].Count, count)
		}
	}
	for _, line := range []int{8, 9, 11} {
		first += lines[line].Time
	}
	if all > first+first/100 || all < first-first/100 {
		t.Errorf("the lines alone take %v, the outer ones %v", all, first)
	}
	if lines[8].Steps < lines[5].Steps || lines[5].Steps < 5000 || lines[8].Self > lines[8].Time {
		t.Errorf("lines %+v", lines)
	}
	// The same numbers as without, and none of it then.
	env.Profile = false
	plain := s.Run(nil, testBars(100), nil, 0, env)
	if plain.Profile() != nil || !slices.Equal(plain.Plots[0], m.Plots[0]) {
		t.Error("a run without the profile differs")
	}
}

// Long messages on many bars: only those asked for are made.
func TestNewestAlertEvents(t *testing.T) {
	long := "{{close}}" + strings.Repeat("x", 30_000)
	src := "//@version=6\n//@strategy_alert_message " + long + "\nstrategy(\"t\")\n"
	for range 5 {
		src += "alertcondition(true, \"C\", \"" + long + "\")\n"
	}
	src += "alert(\"a\")\nif bar_index % 2 == 0\n    strategy.entry(\"L\", strategy.long)\nelse\n    strategy.close(\"L\")\n"
	s, err := Compile(src)
	if err != nil {
		t.Fatal(err)
	}
	var bars []market.Bar
	for i := range 1000 {
		bars = append(bars, bar(i, 100, 101, 99, 100))
	}
	m := s.Run(nil, bars, nil, 0, Env{IntervalMs: 3_600_000, Period: "60", Ticker: "AAA", Tick: 0.01})
	if m.Err != nil {
		t.Fatal(m.Err)
	}
	all := m.AlertEvents(900)
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	some := m.NewestAlertEvents(0, 20)
	runtime.ReadMemStats(&after)
	if !slices.Equal(some, all[len(all)-20:]) {
		t.Error("not the newest ones")
	}
	if made := after.TotalAlloc - before.TotalAlloc; made > 20<<20 {
		t.Errorf("made %d MB for 20 events", made>>20)
	}
	for _, e := range m.NewestAlertEvents(0, 50, "alert") {
		if e.Kind != "alert" || e.Message != "a" {
			t.Fatalf("%+v", e)
		}
	}
	if s := fillIn(strings.Repeat("{{x}}", 1000), func(string) (string, bool) { return strings.Repeat("y", maxText), true }); len(s) > 4*maxText {
		t.Errorf("filled in to %d MB", len(s)>>20)
	}
}

// A strategy that is calculated as bars close has not said anything on one
// that goes on; one of every tick has, and so has an indicator.
func TestAStrategyIsHeardAtTheClose(t *testing.T) {
	bars := []market.Bar{bar(0, 100, 101, 99, 100), bar(1, 100, 103, 99, 102)}
	for _, c := range []struct {
		head string
		want int
	}{{`strategy("t")`, 0}, {`strategy("t", calc_on_every_tick = true)`, 1}, {`indicator("t")`, 1}} {
		s, err := Compile("//@version=6\n" + c.head + "\nplot(close)\nif close > 101\n    alert(\"over\")\n")
		if err != nil {
			t.Fatal(err)
		}
		env := Env{IntervalMs: 3_600_000, Period: "60", Ticker: "AAA", Tick: 0.01, Broker: BrokerOptions{Wait: true}}
		m := s.Run(nil, bars, nil, 0, env)
		if got := len(m.AlertEvents(1)); got != c.want || m.Err != nil {
			t.Errorf("%s: %d calls on the bar going on, want %d (%v)", c.head, got, c.want, m.Err)
		}
		env.LastClosed = true
		if m = s.Run(m, bars, nil, 0, env); len(m.AlertEvents(1)) != 1 || m.Err != nil {
			t.Errorf("%s: %d calls at the close (%v)", c.head, len(m.AlertEvents(1)), m.Err)
		}
	}
}

// For alerts the last bars were seen as they traded, complete or not.
func TestBarsSeenLive(t *testing.T) {
	s, err := Compile(`//@version=6
indicator("t")
plot(barstate.isrealtime ? 1 : 0)
plot(barstate.ishistory ? 1 : 0)
plot(barstate.islastconfirmedhistory ? 1 : 0)
plot(barstate.isconfirmed ? 1 : 0)
`)
	if err != nil {
		t.Fatal(err)
	}
	if !s.AsksLive {
		t.Error("it is not known that the script asks")
	}
	var bars []market.Bar
	for i := range 4 {
		bars = append(bars, bar(i, 100, 101, 99, 100))
	}
	for _, c := range []struct {
		from   int // seen live from this bar on, -1 for none
		closed bool
		want   [4]string
	}{
		{-1, false, [4]string{"0001", "1110", "0010", "1110"}},
		{-1, true, [4]string{"0000", "1111", "0001", "1111"}},
		{2, false, [4]string{"0011", "1100", "0100", "1110"}},
		{2, true, [4]string{"0011", "1100", "0100", "1111"}},
	} {
		env := Env{IntervalMs: 3_600_000, Period: "60", LastClosed: c.closed}
		if c.from >= 0 {
			env.LiveFrom = bars[c.from].T
		}
		m := s.Run(nil, bars, nil, 0, env)
		if m.Err != nil {
			t.Fatal(m.Err)
		}
		for i, want := range c.want {
			got := ""
			for _, v := range m.Plots[i] {
				got += numText(v)
			}
			if got != want {
				t.Errorf("live from %d, closed %v: plot %d is %s, want %s", c.from, c.closed, i, got, want)
			}
		}
	}
	if s, _ := Compile("//@version=6\nindicator(\"t\")\nplot(barstate.isconfirmed ? 1 : 0)\n"); s.AsksLive {
		t.Error("isconfirmed is the same for all")
	}
}
