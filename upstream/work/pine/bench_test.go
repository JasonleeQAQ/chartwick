package pine

import (
	"context"
	"testing"

	"candle/market"
)

// sixtyLines is a script of the size and the kind people write: averages,
// a function, history, arrays, drawings, a table and alerts.
const sixtyLines = `//@version=6
indicator("Sixty lines", overlay = true, max_lines_count = 100, max_labels_count = 100)
fastLen = input.int(12, "Fast", minval = 1)
slowLen = input.int(26, "Slow", minval = 1)
rsiLen = input.int(14, "RSI")
bandMult = input.float(2.0, "Bands", step = 0.1)
src = input.source(close, "Source")
showPivots = input.bool(true, "Pivots")
upColor = input.color(color.teal, "Up")
downColor = input.color(color.red, "Down")

type Swing
    float price
    int bar
    bool high

smooth(float x, simple int n) =>
    a = ta.ema(x, n)
    b = ta.ema(a, n)
    2 * a - b

fast = smooth(src, fastLen)
slow = smooth(src, slowLen)
rsi = ta.rsi(src, rsiLen)
[mid, upper, lower] = ta.bb(src, 20, bandMult)
[macdLine, signalLine, hist] = ta.macd(src, 12, 26, 9)
atr = ta.atr(14)
trend = fast > slow ? 1 : fast < slow ? -1 : 0
var Swing last = na
var swings = array.new<Swing>()
ph = ta.pivothigh(high, 5, 5)
pl = ta.pivotlow(low, 5, 5)
if showPivots and (not na(ph) or not na(pl))
    s = Swing.new(na(ph) ? pl : ph, bar_index - 5, not na(ph))
    if not na(last)
        line.new(last.bar, last.price, s.bar, s.price, color = s.high ? upColor : downColor)
    last := s
    swings.push(s)
    if swings.size() > 50
        swings.shift()
highs = 0
for s in swings
    if s.high
        highs += 1
volumeSum = 0.0
for i = 0 to 9
    volumeSum += nz(volume[i])
buy = ta.crossover(fast, slow) and rsi < 70 and close > mid
sell = ta.crossunder(fast, slow) and rsi > 30 and close < mid
if buy or sell
    label.new(bar_index, buy ? low - atr : high + atr, buy ? "Buy " + str.tostring(close, format.mintick) : "Sell", color = buy ? upColor : downColor)
plot(fast, "Fast", trend > 0 ? upColor : downColor, 2)
plot(slow, "Slow", color.gray)
u = plot(upper, "Upper", color.new(color.blue, 50))
l = plot(lower, "Lower", color.new(color.blue, 50))
fill(u, l, color.new(color.blue, 92))
plot(volumeSum / 10, "Volume", display = display.data_window)
bgcolor(hist > 0 and trend > 0 ? color.new(upColor, 95) : na)
alertcondition(buy, "Buy", "{{ticker}} crossed up at {{close}}")
if barstate.islast
    t = table.new(position.top_right, 2, 2)
    t.cell(0, 0, "RSI"), t.cell(1, 0, str.tostring(rsi, "#.0"))
    t.cell(0, 1, "Highs"), t.cell(1, 1, str.tostring(highs))
`

func benchmark(b *testing.B, src string, bars []market.Bar, req Requests) {
	s, err := Compile(src)
	if err != nil {
		b.Fatal(err)
	}
	inputs := make([]float64, len(s.Inputs))
	for i, in := range s.Inputs {
		inputs[i] = in.Def
	}
	env := hourly()
	b.ReportAllocs()
	for b.Loop() {
		if m := s.RunData(context.Background(), nil, bars, inputs, 0, env, req); m.Err != nil {
			b.Fatal(m.Err)
		}
	}
}

// Under 50 ms on 5,000 bars.
func BenchmarkSixtyLines(b *testing.B) { benchmark(b, sixtyLines, testBars(5000), Requests{}) }

// The same as a strategy with stops and targets.
func BenchmarkStrategy(b *testing.B) {
	benchmark(b, `//@version=6
strategy("t", initial_capital = 100000, default_qty_type = strategy.percent_of_equity, default_qty_value = 10, commission_value = 0.05)
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)
if ta.crossover(fast, slow)
    strategy.entry("L", strategy.long)
if ta.crossunder(fast, slow)
    strategy.entry("S", strategy.short)
strategy.exit("LX", "L", stop = strategy.position_avg_price * 0.98, limit = strategy.position_avg_price * 1.03)
strategy.exit("SX", "S", trail_points = 100, trail_offset = 50)
plot(strategy.equity)
`, testBars(5000), Requests{})
}

// Two other timeframes of the chart's symbol and one of another.
func BenchmarkRequests(b *testing.B) {
	benchmark(b, `//@version=6
indicator("t")
day = request.security(syminfo.tickerid, "D", ta.sma(close, 20))
[h, l] = request.security(syminfo.tickerid, "240", [high[1], low[1]], lookahead = barmerge.lookahead_on)
other = request.security("OTHER", "60", ta.rsi(close, 14))
plot(day)
plot(h - l)
plot(other)
`, testBars(5000), Requests{Data: &source{bars: map[string][]market.Bar{"OTHER 60": testBars(5000)}}})
}

func BenchmarkCompile(b *testing.B) {
	b.ReportAllocs()
	for b.Loop() {
		if _, err := Compile(sixtyLines); err != nil {
			b.Fatal(err)
		}
	}
}
