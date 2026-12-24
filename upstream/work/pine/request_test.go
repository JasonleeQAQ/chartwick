package pine

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"candle/market"
)

// source is a Data of bars and values made up by the tests.
type source struct {
	mu     sync.Mutex
	bars   map[string][]market.Bar // by "SYMBOL tf"
	info   map[string]SymbolInfo
	values map[string][]Value // by "kind symbol field"
	asked  []string
}

func (s *source) Bars(_ context.Context, symbol, interval string, from, to int64, opt BarOptions) ([]market.Bar, SymbolInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := symbol + " " + interval
	s.asked = append(s.asked, key+opt.Session)
	bars, ok := s.bars[key]
	if !ok {
		return nil, SymbolInfo{}, ErrNoSymbol
	}
	return slices.DeleteFunc(slices.Clone(bars), func(b market.Bar) bool { return b.T < from || b.T >= to }), s.info[symbol], nil
}

func (s *source) Values(_ context.Context, q ValueQuery) ([]Value, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := q.Kind + " " + q.Symbol + " " + q.Field
	s.asked = append(s.asked, key)
	if v, ok := s.values[key]; ok {
		return v, nil
	}
	if q.Kind == "dividends" {
		return nil, ErrNoSymbol
	}
	return nil, ErrNoSource
}

const hour = int64(3_600_000)

// every is a bar each step from start, closing at cs, high and low 1 off.
func every(start, step int64, cs ...float64) []market.Bar {
	bars := closes(cs...)
	for i := range bars {
		bars[i].T = start + int64(i)*step
	}
	return bars
}

func hourly() Env {
	return Env{IntervalMs: hour, Period: "60", Ticker: "AAA", Loc: time.UTC, LastClosed: true, DayOf: func(t int64) int64 { return t / dayMs * dayMs }}
}

func runData(t *testing.T, body string, bars []market.Bar, env Env, data Data) *Machine {
	t.Helper()
	m, err := tryData(body, bars, env, data)
	if err != nil {
		for _, e := range Errors(err) {
			t.Errorf("%d:%d %s", e.Line, e.Col, e.Msg)
		}
		t.Fatalf("%v in:\n%s", err, body)
	}
	return m
}

func tryData(body string, bars []market.Bar, env Env, data Data) (*Machine, error) {
	s, err := Compile("//@version=6\nindicator(\"t\")\n" + strings.Trim(body, "\n") + "\n")
	if err != nil {
		return nil, err
	}
	m := s.RunData(context.Background(), nil, bars, nil, 0, env, Requests{Data: data})
	return m, m.Err
}

func TestOtherSymbolSameTimeframe(t *testing.T) {
	bbb := every(0, hour, 10, 20, 30, 40, 50)
	bbb = slices.Delete(bbb, 2, 3) // it has none at 2:00
	data := &source{bars: map[string][]market.Bar{"X:BBB 60": bbb}}
	m := runData(t, `
plot(request.security("X:BBB", timeframe.period, close))
plot(request.security("X:BBB", "", close, gaps = barmerge.gaps_on))
plot(request.security("X:BBB", "60", close[1]))
plot(request.security("X:BBB", "60", ta.sma(close, 2)))
[o, h] = request.security("X:BBB", "60", [open, high])
plot(h)
log.info(request.security("X:BBB", "60", syminfo.ticker + str.tostring(bar_index)))
`, closes(1, 2, 3, 4, 5), hourly(), data)
	checkPlot(t, m, 0, 10, 20, 20, 40, 50)
	checkPlot(t, m, 1, 10, 20, na, 40, 50)
	checkPlot(t, m, 2, na, 10, 10, 20, 40)
	checkPlot(t, m, 3, na, 15, 15, 30, 45)
	checkPlot(t, m, 4, 11, 21, 21, 41, 51)
	if got := m.Logs[4].Msg; got != "BBB3" {
		t.Errorf("log %q", got)
	}
	if len(data.asked) != 1 {
		t.Errorf("asked %v: one request serves all", data.asked)
	}
}

func TestOtherSymbolLongerTimeframe(t *testing.T) {
	// Two days of 6-hour bars on the chart; BBB's days close at 100, 200, the
	// one before at 50.
	chart := every(dayMs, 6*hour, 1, 2, 3, 4, 5, 6, 7, 8)
	env := hourly()
	env.IntervalMs, env.Period = 6*hour, "360"
	data := &source{bars: map[string][]market.Bar{"BBB D": every(0, dayMs, 50, 100, 200)}}
	m := runData(t, `
plot(request.security("BBB", "D", close))
plot(request.security("BBB", "D", close, lookahead = barmerge.lookahead_on))
plot(request.security("BBB", "D", close[1], lookahead = barmerge.lookahead_on))
plot(request.security("BBB", "D", close, barmerge.gaps_on))
plot(request.security("BBB", "D", close, barmerge.gaps_on, barmerge.lookahead_on))
`, chart, env, data)
	checkPlot(t, m, 0, 50, 50, 50, 100, 100, 100, 100, 200)
	checkPlot(t, m, 1, 100, 100, 100, 100, 200, 200, 200, 200)
	checkPlot(t, m, 2, 50, 50, 50, 50, 100, 100, 100, 100)
	checkPlot(t, m, 3, 50, na, na, 100, na, na, na, 200)
	checkPlot(t, m, 4, 100, na, na, na, 200, na, na, na)
}

// The chart's own longer bars come from the source as far as they are
// complete, the one going on from the chart.
func TestOwnSymbolHistory(t *testing.T) {
	chart := every(3*dayMs, 6*hour, 1, 2, 3, 4, 5, 6)
	env := hourly()
	env.IntervalMs, env.Period, env.LastClosed = 6*hour, "360", false
	env.Now = func() int64 { return chart[5].T + hour }
	days := every(0, dayMs, 10, 20, 30, 44, 55)
	data := &source{bars: map[string][]market.Bar{"AAA D": days}}
	body := `
plot(request.security(syminfo.tickerid, "D", close))
plot(request.security(syminfo.tickerid, "D", ta.sma(close, 3)))
plot(request.security(syminfo.tickerid, "D", high))
`
	m := runData(t, body, chart, env, data)
	checkPlot(t, m, 0, 30, 30, 30, 44, 44, 6)
	checkPlot(t, m, 1, 20, 20, 20, 94.0/3, 94.0/3, (30+44+6)/3.0)
	checkPlot(t, m, 2, 31, 31, 31, 45, 45, 56)
	// Without a source, the chart's bars are all there is.
	m = runData(t, body, chart, env, nil)
	checkPlot(t, m, 0, na, na, na, 4, 4, 6)
}

func TestShorterTimeframe(t *testing.T) {
	quarter := hour / 4
	var cs []float64
	for i := range 12 {
		cs = append(cs, float64(i+1))
	}
	data := &source{bars: map[string][]market.Bar{"AAA 15": every(0, quarter, cs...)}}
	m := runData(t, `
xs = request.security_lower_tf(syminfo.tickerid, "15", close)
plot(xs.size())
plot(xs.sum())
[a, b] = request.security_lower_tf("AAA", "15", [volume, close > open ? "up" : "flat"])
plot(a.max())
log.info(b.join(","))
plot(request.security("AAA", "15", close))
plot(request.security("AAA", "15", close, lookahead = barmerge.lookahead_on))
n = request.security_lower_tf("AAA", "240", close, ignore_invalid_timeframe = true)
plot(na(n) ? 1 : 0)
`, closes(1, 2, 3), hourly(), data)
	checkPlot(t, m, 0, 4, 4, 4)
	checkPlot(t, m, 1, 10, 26, 42)
	checkPlot(t, m, 2, 40, 80, 120)
	checkPlot(t, m, 3, 4, 8, 12)
	checkPlot(t, m, 4, 1, 5, 9)
	checkPlot(t, m, 5, 1, 1, 1)
	if got := m.Logs[2].Msg; got != "flat,flat,flat,flat" {
		t.Errorf("log %q", got)
	}
}

// What the expression names is worked out on the bars asked for.
func TestRequestReadsTheScript(t *testing.T) {
	data := &source{bars: map[string][]market.Bar{"BBB 60": every(0, hour, 10, 30, 20, 50)}}
	for body, want := range map[string][]float64{`
src = close
src := src * 2
if src > 50
    src := 0
plot(request.security("BBB", "60", src))
`: {20, 0, 40, 0}, `
var float hi = na
hi := math.max(nz(hi), high)
plot(request.security("BBB", "60", hi))
`: {11, 31, 31, 51}, `
f(s, n) =>
    x = ta.sma(s, n)
    x + 1
get(sym, src, n) =>
    y = src * 10
    request.security(sym, "60", f(y, n))
plot(get("BBB", close, 2))
`: {na, 201, 251, 351}, `
xs = array.new<float>()
xs.push(close)
xs.push(open + 1)
sum(a) =>
    t = 0.0
    for x in a
        t += x
    t
plot(request.security("BBB", "60", sum(xs)))
`: {21, 61, 41, 101}, `
len = input.int(2)
[mid, up, lo] = ta.bb(close, len, 1)
plot(request.security("BBB", "60", mid))
`: {na, 20, 25, 35}, `
type Box2
    float w
    float h
b = Box2.new(close, 2)
b.w += 1
method area(Box2 this) => this.w * this.h
plot(request.security("BBB", "60", b.area()))
`: {22, 62, 42, 102}, `
total = 0.0
for i = 1 to 2
    total += request.security("BBB", "60", close * i)
plot(total)
`: {30, 90, 60, 150}, `
state = switch
    close > 25 => 1
    => -1
plot(request.security("BBB", "60", state))
`: {-1, 1, -1, 1}, `
a = request.security("BBB", "60", close)
plot(request.security("AAA", "60", a + close))
`: {11, 32, 23, 54}, `
src = input.source(close, "S")
plot(request.security("BBB", "60", src[1]))
`: {na, 10, 30, 20}} {
		m := runData(t, body, closes(1, 2, 3, 4), hourly(), data)
		checkPlot(t, m, 0, want...)
	}
}

func TestRequestGivesObjects(t *testing.T) {
	data := &source{bars: map[string][]market.Bar{"BBB 60": every(0, hour, 10, 30, 20)}}
	m := runData(t, `
type Info
    float c
    string name
    array<float> xs
make() =>
    Info.new(close, syminfo.ticker, array.from(open, high))
i = request.security("BBB", "60", make())
plot(i.c)
plot(i.xs.last())
log.info(i.name)
var keep = array.new<float>()
keep.push(close)
k = request.security("BBB", "60", keep)
plot(k.size())
plot(k.last())
mx = request.security("BBB", "60", matrix.new<float>(2, 1, close))
plot(mx.get(1, 0))
i.xs.push(1)
plot(i.xs.size())
enum E
    a
    b
e = request.security("BBB", "60", close > 15 ? E.b : E.a)
log.info(str.tostring(e))
p = request.security("BBB", "60", close > 15)
plot(p ? 1 : 0)
`, closes(1, 2, 3), hourly(), data)
	for j, want := range [][]float64{{10, 30, 20}, {11, 31, 21}, {1, 2, 3}, {10, 30, 20}, {10, 30, 20}, {3, 3, 3}, {0, 1, 1}} {
		checkPlot(t, m, j, want...)
	}
	if m.Logs[4].Msg != "BBB" || m.Logs[5].Msg != "b" || m.Logs[1].Msg != "a" {
		t.Errorf("logs %+v", m.Logs)
	}
}

func TestRequestProblems(t *testing.T) {
	bars := closes(1, 2, 3)
	data := &source{bars: map[string][]market.Bar{"BBB 60": every(0, hour, 10, 30, 20)}}
	for body, want := range map[string]string{
		`plot(request.security("NONE", "60", close))`:                                                                     "NONE",
		`plot(request.security("BBB", "7X", close))`:                                                                      "7X",
		`x = request.security_lower_tf("BBB", "D", close)`:                                                                "D",
		"l = request.security(\"BBB\", \"60\", line.new(0, 0, 1, 1))":                                                     "图形",
		"p = plot(close)\nx = request.security(\"BBB\", \"60\", p)":                                                       "plot()",
		"for i = 0 to 60\n    x = request.security(\"S\" + str.tostring(i), \"60\", close, ignore_invalid_symbol = true)": "40",
		`plot(request.security("BBB", "60", array.from(1).get(3)))`:                                                       "request.security",
	} {
		_, err := tryData(body, bars, hourly(), data)
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: %v, want %q", body, err, want)
		}
	}
	if _, err := tryData(`plot(request.security("BBB", "60", close))`, bars, hourly(), nil); err == nil || !strings.Contains(err.Error(), "BBB") {
		t.Errorf("without a source: %v", err)
	}
	m := runData(t, `plot(request.security("NONE", "60", close, ignore_invalid_symbol = true))`, bars, hourly(), data)
	checkPlot(t, m, 0, na, na, na)
	// One met only on a later bar is fetched as it comes.
	m = runData(t, "float x = na\nif bar_index == 2\n    x := request.security(\"BBB\", \"60\", close)\nplot(x)", bars, hourly(), data)
	checkPlot(t, m, 0, na, na, 20)
	// Many at once.
	m = runData(t, "t = 0.0\nfor s in array.from(\"BBB\", \"AAA\", \"BBB\")\n    t += request.security(s, \"60\", close)\nplot(t)", bars, hourly(), data)
	checkPlot(t, m, 0, 21, 62, 43)
}

func TestValues(t *testing.T) {
	data := &source{values: map[string][]Value{
		"dividends AAA gross":   {{T: hour + 5, V: 0.5}, {T: 3 * hour, V: 0.7}},
		"currency_rate USD EUR": {{T: 0, V: 0.5}, {T: 2 * hour, V: 0.25}},
		"financial NYSE:X EPS":  {{T: -5, V: 9}},
	}, bars: map[string][]market.Bar{"BBB 60": every(0, hour, 10, 30, 20, 40)}, info: map[string]SymbolInfo{"BBB": {Currency: "USD"}}}
	m := runData(t, `
plot(request.dividends(syminfo.tickerid, dividends.gross))
plot(request.dividends(syminfo.tickerid, gaps = barmerge.gaps_on))
plot(request.currency_rate("USD", "EUR"))
plot(request.financial("NYSE:X", "EPS", "FQ"))
plot(request.earnings(syminfo.tickerid))
plot(request.economic("US", "GDP"))
plot(request.security("BBB", "60", close, currency = "EUR"))
plot(request.splits("OTHER", splits.numerator))
plot(request.dividends("OTHER", ignore_invalid_symbol = true))
`, closes(1, 2, 3, 4), hourly(), data)
	for j, want := range [][]float64{{na, 0.5, 0.5, 0.7}, {na, 0.5, na, 0.7}, {0.5, 0.5, 0.25, 0.25}, {9, 9, 9, 9}, {na, na, na, na}, {na, na, na, na}, {5, 15, 5, 10}, {na, na, na, na}, {na, na, na, na}} {
		checkPlot(t, m, j, want...)
	}
	m = runData(t, "plot(request.dividends(syminfo.tickerid))\nplot(request.currency_rate(\"USD\", \"USD\"))", closes(1), hourly(), nil)
	checkPlot(t, m, 0, na)
	checkPlot(t, m, 1, 1)
}

// What is known from a midnight on is in no bar of the day before, also where
// the bars open with the session as those of stocks do, or hold a whole week.
func TestValuesOfADay(t *testing.T) {
	ny, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	at := func(day, hour int) int64 {
		return time.Date(2026, 11, day, hour, 30*min(hour, 1), 0, 0, ny).UnixMilli()
	}
	// Filed on Monday the 9th and on Friday the 13th.
	data := &source{values: map[string][]Value{"financial AAA EPS": {{T: at(10, 0), V: 1}, {T: at(14, 0), V: 2}}}}
	run := func(period string, size int64, days ...int) *Machine {
		var bars []market.Bar
		for _, d := range days {
			bars = append(bars, market.Bar{T: at(d, 9), O: 1, H: 1, L: 1, C: 1, V: 1})
		}
		env := Env{IntervalMs: size, Period: period, Ticker: "AAA", Loc: ny, LastClosed: true, DayOf: func(t int64) int64 { return t }}
		return runData(t, `plot(request.financial(syminfo.tickerid, "EPS", "FQ"))`, bars, env, data)
	}
	checkPlot(t, run("1D", dayMs, 6, 9, 10, 12, 13, 16), 0, na, na, 1, 1, 1, 2)
	checkPlot(t, run("1D", dayMs, 6, 9), 0, na, na)
	checkPlot(t, run("1D", dayMs, 12, 13), 0, 1, 1)
	checkPlot(t, run("1W", 7*dayMs, 2, 9, 16), 0, na, 1, 2)
	checkPlot(t, run("1W", 7*dayMs, 2, 9), 0, na, 1)
	checkPlot(t, run("60", hour, 9, 10), 0, na, 1)
	dates := []market.Bar{}
	for _, d := range []int{9, 10, 11} {
		dates = append(dates, market.Bar{T: time.Date(2026, 11, d, 0, 0, 0, 0, time.UTC).UnixMilli(), O: 1, H: 1, L: 1, C: 1, V: 1})
	}
	env := Env{IntervalMs: dayMs, Period: "1D", Ticker: "AAA", Loc: ny, LastClosed: true, DayOf: func(t int64) int64 { return t }}
	checkPlot(t, runData(t, `plot(request.financial(syminfo.tickerid, "EPS", "FQ"))`, dates, env, data), 0, na, 1, 1)
}

// What is dated by a day is on that day's bar, not on the one before it,
// which lasts until the next opening by the clock. A session that opens in the
// evening is of the day it ends on.
func TestValuesByDay(t *testing.T) {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Skip(err)
	}
	at := func(day, hour, minute int) int64 { return time.Date(2026, 3, day, hour, minute, 0, 0, loc).UnixMilli() }
	data := &source{values: map[string][]Value{"dividends AAA gross": {
		{T: at(3, 0, 0), V: 3}, {T: at(5, 0, 0), V: 5}, {T: at(7, 0, 0), V: 7}, // the 7th is a Saturday
	}}}
	for _, c := range []struct {
		name         string
		hour, minute int
		before       int // days by which a bar opens before its day
	}{{"stock", 9, 30, 0}, {"coin", 0, 0, 0}, {"future", 18, 0, 1}} {
		start := func(ms int64) int64 {
			d := time.UnixMilli(ms).In(loc)
			open := time.Date(d.Year(), d.Month(), d.Day(), c.hour, c.minute, 0, 0, loc)
			if open.UnixMilli() > ms {
				open = open.AddDate(0, 0, -1)
			}
			return open.UnixMilli()
		}
		env := Env{IntervalMs: dayMs, Period: "D", Ticker: "AAA", Loc: loc, LastClosed: true, DayOf: start}
		bars := closes(1, 2, 3, 4, 5, 6)
		for i, day := range []int{2, 3, 4, 5, 6, 9} { // over the change of the clocks on the 8th
			bars[i].T = at(day-c.before, c.hour, c.minute)
		}
		if c.name == "future" { // Monday's opens on Sunday
			bars[5].T = at(8, c.hour, c.minute)
		}
		t.Run(c.name, func(t *testing.T) {
			m := runData(t, "plot(request.dividends(syminfo.tickerid))\nplot(request.dividends(syminfo.tickerid, gaps = barmerge.gaps_on))", bars, env, data)
			checkPlot(t, m, 0, na, 3, 3, 5, 5, 7)
			checkPlot(t, m, 1, na, 3, na, 5, na, 7)
		})
	}
}

// As the chart goes on, a run on from the last gives what a new one does,
// with what the source has by then.
func TestRequestsLive(t *testing.T) {
	body := `
plot(request.security("BBB", "60", ta.ema(close, 3)))
plot(request.security("AAA", "240", ta.sma(close, 2)))
plot(request.security("BBB", "240", high))
xs = request.security_lower_tf("AAA", "30", close)
plot(xs.sum())
`
	s, err := Compile("//@version=6\nindicator(\"t\")" + body)
	if err != nil {
		t.Fatal(err)
	}
	chart := randomWalk(60, hour)
	other := randomWalk(400, hour/2)
	now := int64(0)
	upTo := func(bars []market.Bar) []market.Bar { // those begun by now, the last as it stands
		out := []market.Bar{}
		for _, b := range bars {
			if b.T <= now {
				out = append(out, b)
			}
		}
		if n := len(out); n > 0 {
			out[n-1].C += float64(now%97) / 100
			out[n-1].H = max(out[n-1].H, out[n-1].C)
		}
		return out
	}
	env := hourly()
	env.LastClosed = false
	env.Now = func() int64 { return now }
	make_ := func() *source {
		half := upTo(other)
		return &source{bars: map[string][]market.Bar{"BBB 60": AggregateBars(half, "60", env), "BBB 240": AggregateBars(half, "240", env),
			"AAA 240": AggregateBars(upTo(chart), "240", env), "AAA 30": half}}
	}
	data := make_()
	var m *Machine
	resumed := 0
	for step := 40; step < 60; step++ {
		for part := range int64(3) {
			now = chart[step].T + part*hour/3 + 1
			data.mu.Lock()
			data.bars = make_().bars
			data.mu.Unlock()
			bars := upTo(chart)
			m = s.RunData(context.Background(), m, bars, nil, 0, env, Requests{Data: data})
			if m.Err != nil {
				t.Fatal(m.Err)
			}
			if m.lastFrom > 0 {
				resumed++
			}
			fresh := s.RunData(context.Background(), nil, bars, nil, 0, env, Requests{Data: data})
			for j := range m.Plots {
				for i := range bars {
					if got, want := m.Plots[j][i], fresh.Plots[j][i]; !near(got, want) {
						t.Fatalf("step %d.%d plot %d bar %d of %d: %v, want %v", step, part, j, i, len(bars), got, want)
					}
				}
			}
		}
	}
	if resumed < 20 {
		t.Errorf("only %d of 60 runs went on from the last", resumed)
	}
}

func TestRequestBudget(t *testing.T) {
	data := &source{bars: map[string][]market.Bar{}}
	for i := range 10 {
		data.bars[fmt.Sprintf("S%d 60", i)] = every(0, hour, make([]float64, 500)...)
	}
	body := ""
	for i := range 10 {
		body += fmt.Sprintf("plot(request.security(\"S%d\", \"60\", close))\n", i)
	}
	env := hourly()
	env.MaxSteps = 4000
	_, err := tryData(body, every(450*hour, hour, make([]float64, 50)...), env, data)
	if !errors.Is(err, ErrStepLimit) {
		t.Errorf("steps: %v", err)
	}
	env.MaxSteps, env.MaxArrayElems = 0, 4000
	if _, err = tryData(body, every(450*hour, hour, make([]float64, 50)...), env, data); !errors.Is(err, ErrAllocLimit) {
		t.Errorf("memory: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	s, err := Compile("//@version=6\nindicator(\"t\")\n" + body)
	if err != nil {
		t.Fatal(err)
	}
	if m := s.RunData(ctx, nil, closes(1), nil, 0, hourly(), Requests{Data: data}); !errors.Is(m.Err, context.Canceled) {
		t.Errorf("canceled: %v", m.Err)
	}
}

func TestChartTypes(t *testing.T) {
	bars := every(0, hour, 100, 104, 111, 125, 118, 112, 99)
	boxes, at := renko(bars, 10)
	var got [][2]float64
	for _, b := range boxes {
		got = append(got, [2]float64{b.O, b.C})
	}
	// 111 fills 100-110, 125 fills 110-120; back from 120 it takes a close of
	// 100 or below: 99 fills 110-100.
	if want := [][2]float64{{100, 110}, {110, 120}, {110, 100}}; !slices.Equal(got, want) || !slices.Equal(at, []int{2, 3, 6}) {
		t.Errorf("renko %v at %v", got, at)
	}
	lines, _ := lineBreak(every(0, hour, 10, 12, 14, 13, 9, 11, 15), 3)
	if len(lines) != 0 { // bars that open where they close begin none
		t.Errorf("line break %v", lines)
	}
	lb := every(0, hour, 10, 12, 14, 13, 9, 11, 15)
	lb[0].O = 9.5
	lines, _ = lineBreak(lb, 3)
	got = nil
	for _, b := range lines {
		got = append(got, [2]float64{b.O, b.C})
	}
	if want := [][2]float64{{9.5, 10}, {10, 12}, {12, 14}, {12, 9}, {12, 15}}; !slices.Equal(got, want) {
		t.Errorf("line break %v", got)
	}
	data := &source{}
	m := runData(t, `
r = ticker.renko(syminfo.tickerid, "Traditional", 10)
plot(request.security(r, timeframe.period, close))
h = ticker.heikinashi(syminfo.tickerid)
plot(request.security(h, timeframe.period, open))
p = ticker.renko(syminfo.tickerid, "PercentageLTP", 1000.0 / 99)
plot(request.security(p, timeframe.period, close))
`, bars, hourly(), data)
	checkPlot(t, m, 0, na, na, 110, 120, 120, 120, 100)
	checkPlot(t, m, 2, na, na, 110, 120, 120, 120, 100)
	if got := m.Plots[1][1]; !near(got, 100) {
		t.Errorf("heikin ashi open %v", got)
	}
}
