package pine

import (
	"errors"
	"fmt"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"candle/lang"
	"candle/market"
)

const limitsHead = "//@version=6\nindicator(\"x\", overlay = true)\n"

// Source that calls for endless recursion, or for code without end, is
// refused: a stack that overflows cannot be recovered from.
func TestSourceTooDeepOrTooMuch(t *testing.T) {
	rep := strings.Repeat
	long := "f(x) =>\n    y = x\n" + rep("    y += x * 2 + 1\n", 2000) + "    y\n"
	calls := "z = 0.0\n" + rep("z += f(close)\n", 2000) + "plot(z)\n"
	for name, body := range map[string]string{
		"parentheses":   "plot(" + rep("(", 120_000) + "1" + rep(")", 120_000) + ")",
		"unclosed":      "plot(" + rep("(", 250_000),
		"signs":         "plot(" + rep("- ", 120_000) + "1)",
		"nots":          "x = " + rep("not ", 60_000) + "true",
		"calls":         "plot(" + rep("nz(", 40_000) + "close" + rep(")", 40_000) + ")",
		"lists":         "x = " + rep("[", 250_000),
		"choices":       "x = " + rep("true ? 1 : ", 20_000) + "1",
		"sum":           "x = close" + rep(" + close", 30_000),
		"history":       "x = close" + rep("[1]", 60_000),
		"methods":       "x = close" + rep(".nz()", 40_000),
		"fields":        "x = nz(close)" + rep(".a", 90_000),
		"types":         "x = array.new<" + rep("array<", 40_000) + "int>()",
		"long function": long + calls,
	} {
		_, err := Compile(limitsHead + body + "\n")
		var e *Error
		if !errors.As(err, &e) {
			t.Errorf("%s: compiled, or no *Error: %v", name, err)
		}
	}
	if _, err := Compile(limitsHead + "x = close" + rep(" + close", 500) + "\ny = " + rep("(", 200) + "x" + rep(")", 200) + "\nplot(y)\n"); err != nil {
		t.Errorf("an expression of a usual size: %v", err)
	}
}

// runLimited runs a script as the server does, but within few steps.
func runLimited(t *testing.T, body string, bars []market.Bar) *Machine {
	t.Helper()
	s, err := Compile(limitsHead + body)
	if err != nil {
		t.Fatalf("%v in\n%.300s", err, body)
	}
	return s.Run(nil, bars, nil, 0, Env{IntervalMs: 60_000, MaxSteps: 400_000, MaxArrayElems: 2_000_000})
}

// Functions that go through long arrays, texts, matrices and maps count for
// what they do, so that the limit of steps ends a loop of them.
func TestLongWorkCounts(t *testing.T) {
	arr := "var a = array.new<float>(100000, 1.5)\n"
	text := "s = str.repeat(\"ab\", 20000)\n"
	loop := func(body string) string { return "for i = 0 to 190000\n    " + body + "\nplot(1)\n" }
	for name, body := range map[string]string{
		"sum":       arr + loop("x = array.sum(a)"),
		"median":    arr + loop("x = array.median(a)"),
		"sort":      arr + loop("array.sort(a)"),
		"shift":     arr + loop("array.unshift(a, array.pop(a))"),
		"replace":   text + loop("x = str.length(str.replace_all(s + str.tostring(i), \"a\", \"c\"))"),
		"compare":   text + "a = array.from(s + \"1\", s + \"2\", s + \"3\", s + \"4\")\n" + loop("array.sort(a)"),
		"format":    "s = str.repeat(\"#\", 40000)\n" + loop("x = str.tostring(close, s)"),
		"regex":     text + loop("x = str.match(s, \"(a?){20}c\")"),
		"map":       "m = map.new<int, float>()\nfor i = 0 to 30000\n    map.put(m, i, 1)\n" + loop("map.put_all(m, m)"),
		"matrix":    "m = matrix.new<float>(300, 300, 1.5)\n" + loop("x = matrix.avg(m)"),
		"transpose": "m = matrix.new<float>(300, 300, 1.5)\n" + loop("matrix.sort(m)"),
	} {
		start := time.Now()
		m := runLimited(t, body, closes(1, 2, 3))
		if !errors.Is(m.Err, ErrStepLimit) {
			t.Errorf("%s: %v after %d steps", name, m.Err, m.steps)
		}
		t.Logf("%s: %s", name, time.Since(start))
	}
	m := runLimited(t, "var a = array.new<float>(500, 1.5)\nx = array.avg(a) + array.max(a)\nplot(x)\n", make([]market.Bar, 1000))
	if m.Err != nil {
		t.Errorf("arrays of a usual size: %v", m.Err)
	}
}

// What the broker does with thousands of orders and entries counts too, and it
// ends when the run is canceled.
func TestManyOrdersCount(t *testing.T) {
	s, err := Compile(`//@version=6
strategy("x", pyramiding=5000)
if bar_index == 1
    for i = 0 to 1000
        strategy.entry("e" + str.tostring(i), strategy.long, qty=1)
if bar_index == 3
    for i = 0 to 1000
        strategy.exit("x" + str.tostring(i), qty=0.0001, limit=i < 990 ? 500 : 5)
plot(1)`)
	if err != nil {
		t.Fatal(err)
	}
	bars := closes(10, 11, 10, 11, 10, 11, 10, 11)
	env := Env{IntervalMs: 60_000, MaxSteps: 400_000}
	if m := s.Run(nil, bars, nil, 0, env); !errors.Is(m.Err, ErrStepLimit) {
		t.Errorf("%v after %d steps", m.Err, m.steps)
	}
	var stop atomic.Bool
	env.MaxSteps, env.Cancel = 0, &stop
	time.AfterFunc(200*time.Millisecond, func() { stop.Store(true) })
	start := time.Now()
	if m := s.Run(nil, bars, nil, 0, env); !errors.Is(m.Err, ErrCanceled) || time.Since(start) > time.Second {
		t.Errorf("canceled after 0.2 s: %v after %s", m.Err, time.Since(start))
	}
}

// A run fills only so many orders, and only so many wait: the error says it.
func TestOrdersHaveALimit(t *testing.T) {
	bars := make([]market.Bar, 700)
	for i := range bars {
		bars[i] = market.Bar{T: int64(i) * 60_000, O: 10, H: 11, L: 9, C: 10, V: 1}
	}
	for _, c := range []struct {
		name, body string
		orders     int // a bar
		says       string
	}{
		{"filled", "strategy.order(str.tostring(i), i % 2 == 0 ? strategy.long : strategy.short, qty = 1)", 400, lang.F("策略成交的订单太多，一次运行最多 %d 笔", maxOrders)},
		{"fewer filled", "strategy.order(str.tostring(i), i % 2 == 0 ? strategy.long : strategy.short, qty = 1)", 350, ""},
		{"waiting", "strategy.order(str.tostring(bar_index * 100 + i), strategy.long, qty = 1, limit = 1)", 100, lang.F("策略同时挂着的订单太多，最多 %d 笔", maxWaiting)},
		{"fewer waiting", "strategy.order(str.tostring(bar_index * 14 + i), strategy.long, qty = 1, limit = 1)", 14, ""},
		{"exits", "strategy.exit(str.tostring(bar_index * 100 + i), \"L\", limit = 1000)", 100, lang.F("策略同时挂着的订单太多，最多 %d 笔", maxWaiting)},
	} {
		s, err := Compile(fmt.Sprintf("//@version=6\nstrategy(\"x\", pyramiding = 1000)\nif bar_index == 0\n    strategy.entry(\"L\", strategy.long, qty = 1)\nfor i = 1 to %d\n    %s\n", c.orders, c.body))
		if err != nil {
			t.Fatal(c.name, err)
		}
		says := ""
		if m := s.Run(nil, bars, nil, 0, Env{IntervalMs: 60_000}); m.Err != nil {
			says = m.Err.Error()
		}
		if c.says == "" && says != "" || !strings.Contains(says, c.says) {
			t.Errorf("%s: %q", c.name, says)
		}
	}
}

func TestTextsAndPatternsTooLarge(t *testing.T) {
	text := "s = str.repeat(\"a\", 40000)\n"
	for name, body := range map[string]string{
		"format":        text + "x = str.format(str.repeat(\"{0}\", 13000), s)\nplot(1)\n",
		"pattern":       text + "x = str.match(s, str.repeat(\"b\", 10000))\nplot(1)\n",
		"repeats":       text + "x = str.match(s, \"(?:(?:b{100}){10}){10}\")\nplot(1)\n",
		"pattern, text": text + "x = str.match(s, \"(?:b?){1000}(?:c?){1000}\")\nplot(1)\n",
	} {
		if m := runLimited(t, body, closes(1)); m.Err == nil || errors.Is(m.Err, ErrStepLimit) {
			t.Errorf("%s: %v", name, m.Err)
		}
	}
	m := runLimited(t, "x = str.match(\"BINANCE:BTCUSDT\", \"[A-Z]{1,20}:([A-Z0-9]+)\")\nplot(str.length(x))\n", closes(1))
	if m.Err != nil || m.Plots[0][0] != 15 {
		t.Errorf("a pattern of a usual size: %v %v", m.Err, m.Plots)
	}
}

// The product of a matrix's new sizes must not overflow to the old one.
func TestReshapeOverflow(t *testing.T) {
	for _, size := range []string{"4294967296, 4294967296", "1000000000000, 0"} {
		m := runLimited(t, "m = matrix.new<float>(0, 0)\nmatrix.reshape(m, "+size+")\nmatrix.sort(m)\nplot(1)\n", closes(1))
		if m.Err == nil {
			t.Errorf("reshape to %s passed", size)
		}
	}
}

// What the newest bar changes in arrays of earlier bars is kept to run it
// again. That must not grow with each change.
func TestChangesOfOneBarAreBounded(t *testing.T) {
	bars := closes(1, 2, 3, 4)
	src := `var a = array.new<float>(1000, 0)
var b = array.new<float>(0)
array.push(b, bar_index)
if barstate.islast
    array.set(a, 5, array.get(a, 5) + 1)
    array.push(b, 7)
    for i = 0 to 3000
        array.set(a, i % 1000, i)
        array.push(b, i)
    for i = 0 to 500
        array.reverse(a)
        array.shift(b)
plot(array.get(a, 5) + array.size(b))
`
	m := runLimited(t, src, bars)
	if m.Err != nil {
		t.Fatal(m.Err)
	}
	if n := len(m.arrs.before); n > 1000 {
		t.Errorf("%d changes kept", n)
	}
	want := m.Plots[0][3]
	for k := range 3 {
		if m = m.s.Run(m, bars, nil, 3, m.env); m.Err != nil || m.Plots[0][3] != want {
			t.Fatalf("run again %d: %v, %v, want %v", k, m.Err, m.Plots[0][3], want)
		}
	}
}

func TestPolylinePoints(t *testing.T) {
	src := "a = array.new<chart.point>(%d, chart.point.from_index(0, 1.0))\npolyline.new(a)\nplot(1)\n"
	if m := runLimited(t, fmt.Sprintf(src, 10_001), closes(1)); m.Err == nil {
		t.Error("10,001 points passed")
	}
	if m := runLimited(t, fmt.Sprintf(src, 10_000), closes(1)); m.Err != nil {
		t.Error(m.Err)
	}
}

func TestTooManyColumns(t *testing.T) {
	var b strings.Builder
	for i := range 3000 {
		fmt.Fprintf(&b, "plot(close * %d)\n", i)
	}
	if m := runLimited(t, b.String(), make([]market.Bar, 5000)); !errors.Is(m.Err, ErrAllocLimit) {
		t.Errorf("3000 plots on 5000 bars: %v", m.Err)
	}
	if m := runLimited(t, b.String(), make([]market.Bar, 100)); m.Err != nil {
		t.Errorf("3000 plots on 100 bars: %v", m.Err)
	}
}

// Periods back are gone through one by one, as many as a script asks for.
func TestManyPeriodsBackEnd(t *testing.T) {
	for _, body := range []string{`time("D", "", "", 0, 1000000000000000)`, `time_close("1", "", "", 0, -1000000000000000)`} {
		s, err := Compile("//@version=6\nindicator(\"x\")\nplot(" + body + ")\n")
		if err != nil {
			t.Fatal(err)
		}
		var cancel atomic.Bool
		env := testEnv
		env.Cancel, env.MaxSteps = &cancel, 1_000_000_000
		done := make(chan error, 1)
		go func() { done <- s.Run(nil, randomWalk(5, 3_600_000), nil, 0, env).Err }()
		time.Sleep(50 * time.Millisecond)
		cancel.Store(true)
		select {
		case err := <-done:
			if !errors.Is(err, ErrCanceled) {
				t.Errorf("%s: %v", body, err)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("%s goes on after it was canceled", body)
		}
	}
}

// What a script keeps of long texts is what is counted: not the whole of a
// text for a piece of it, nor each way of writing a time zone, for good.
func TestPiecesOfTextsAreSmall(t *testing.T) {
	inUse := func() int64 {
		runtime.GC()
		runtime.GC()
		var s runtime.MemStats
		runtime.ReadMemStats(&s)
		return int64(s.HeapAlloc)
	}
	for name, piece := range map[string]string{
		"substring": `str.substring(long + str.tostring(i), 0, 10)`,
		"split":     `str.split(str.tostring(i) + "," + long, ",").get(0)`,
		"match":     `str.match(str.tostring(i) + long, "^\\d+")`,
		"trim":      `str.trim(str.repeat(" ", 30000) + str.tostring(i))`,
		"prefix":    `syminfo.prefix(str.tostring(i) + ":" + long)`,
		"zone":      `str.tostring(hour(time, "UTC+" + str.repeat("0", 20000 + i) + "05:00"))`,
	} {
		s, err := Compile("//@version=6\nindicator(\"x\")\ntype T\n    string e\nvar a = array.new<T>()\nlong = str.repeat(\"x\", 30000)\nif barstate.isfirst\n    for i = 1 to 600\n        a.push(T.new(" + piece + "))\nplot(a.size())\n")
		if err != nil {
			t.Fatal(name, err)
		}
		before := inUse()
		m := s.Run(nil, randomWalk(5, 3_600_000), nil, 0, testEnv)
		if m.Err != nil || m.Plots[0][4] != 600 {
			t.Fatal(name, m.Err)
		}
		if kept := inUse() - before; kept > 4<<20 {
			t.Errorf("%s: %d MB are kept, Bytes says %d", name, kept>>20, m.Bytes())
		}
		runtime.KeepAlive(m)
	}
}
