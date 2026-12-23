package pine

import (
	"regexp"
	"strings"
	"testing"
)

// The functions of our own under the name of a public library, against the
// same formulas written with the language's own.
func TestOwnTA(t *testing.T) {
	const cum = "e(x, n) =>\n    var float v = na\n    v := na(v) ? x : v + 2 / (n + 1) * (x - v)\n    v\nw(x, n) =>\n    var float v = na\n    v := na(v) ? x : v + (x - v) / n\n    v\n"
	for name, c := range map[string][2]string{
		"ao":        {"plot(ta.ao())", "plot(ta.sma(hl2, 5) - ta.sma(hl2, 34))"},
		"aroon":     {"[a, b] = ta.aroon(14)\nplot(a)\nplot(b)", "plot(100 * (14 + ta.highestbars(high, 15)) / 14)\nplot(100 * (14 + ta.lowestbars(low, 15)) / 14)"},
		"ema2":      {"plot(ta.ema2(close, 9))", cum + "plot(e(close, 9))"},
		"rma2":      {"plot(ta.rma2(close, 9))", cum + "plot(w(close, 9))"},
		"atr2":      {"plot(ta.atr2(9))", cum + "plot(w(ta.tr(true), 9))"},
		"dema":      {"plot(ta.dema(close, 9))", "plot(2 * ta.ema(close, 9) - ta.ema(ta.ema(close, 9), 9))"},
		"dema2":     {"plot(ta.dema2(close, 9))", cum + "plot(2 * e(close, 9) - e(e(close, 9), 9))"},
		"tema":      {"plot(ta.tema(close, 9))", "a = ta.ema(close, 9)\nb = ta.ema(a, 9)\nplot(3 * a - 3 * b + ta.ema(b, 9))"},
		"tema2":     {"plot(ta.tema2(close, 9))", cum + "a = e(close, 9)\nb = e(a, 9)\nplot(3 * a - 3 * b + e(b, 9))"},
		"trima":     {"plot(ta.trima(close, 9))\nplot(ta.trima(close, 10))", "plot(ta.sma(ta.sma(close, 5), 5))\nplot(ta.sma(ta.sma(close, 5), 6))"},
		"trima2":    {"plot(ta.trima2(close, 9))", "plot(ta.sma(ta.sma(close, 5), 5))"},
		"t3":        {"x = ta.t3(close, 5, 0.7)\nplot(bar_index > 120 ? x : na)", "a1 = ta.ema(close, 5)\na2 = ta.ema(a1, 5)\na3 = ta.ema(a2, 5)\na4 = ta.ema(a3, 5)\na5 = ta.ema(a4, 5)\na6 = ta.ema(a5, 5)\nv = 0.7\nx = -v * v * v * a6 + (3 * v * v + 3 * v * v * v) * a5 + (-6 * v * v - 3 * v - 3 * v * v * v) * a4 + (1 + 3 * v + v * v * v + 3 * v * v) * a3\nplot(bar_index > 120 ? x : na)"},
		"t3Alt":     {"plot(ta.t3Alt(close, 5, 0.7))", "g(x) => 1.7 * ta.ema(x, 5) - 0.7 * ta.ema(ta.ema(x, 5), 5)\nplot(g(g(g(close))))"},
		"rms":       {"plot(ta.rms(close, 9))", "plot(math.sqrt(math.sum(math.pow(close, 2), 9) / 9))"},
		"coppock":   {"plot(ta.coppock(close, 14, 11, 10))", "plot(ta.wma(100 * (close / close[14] - 1) + 100 * (close / close[11] - 1), 10))"},
		"dm":        {"plot(ta.dm(14))", "u = math.sum(high > high[1] ? high - high[1] : na(high[1]) ? na : 0, 14)\nd = math.sum(low < low[1] ? low[1] - low : na(low[1]) ? na : 0, 14)\nplot(u / (u + d))"},
		"eom":       {"plot(ta.eom(14, 10000))", "plot(ta.sma(volume == 0 ? 0 : 10000 * (hl2 - hl2[1]) * (high - low) / volume, 14))"},
		"ift":       {"plot(ta.ift((close - open) / 10))", "x = (close - open) / 10\nplot((math.exp(x) - math.exp(-x)) / (math.exp(x) + math.exp(-x)))"},
		"ht":        {"x = ta.ht(close)\nplot(bar_index > 5 ? x : na)", "plot(0.0962 * (close - close[6]) + 0.5769 * (close[2] - close[4]))"},
		"pzo":       {"plot(ta.pzo(14))", "plot(ta.ema(close > close[1] ? close : close < close[1] ? -close : na(close[1]) ? na : 0, 14) / ta.ema(close, 14) * 100)"},
		"vzo":       {"plot(ta.vzo(14))", "plot(ta.ema(close > close[1] ? volume : close < close[1] ? -volume : na(close[1]) ? na : 0, 14) / ta.ema(volume, 14) * 100)"},
		"szo":       {"plot(ta.szo(close, 14))", "s = close > close[1] ? 1 : close < close[1] ? -1 : na(close[1]) ? na : 0\na = ta.ema(s, 14)\nb = ta.ema(a, 14)\nplot((3 * a - 3 * b + ta.ema(b, 14)) / 14 * 100)"},
		"stochFull": {"[a, b] = ta.stochFull(14, 3, 3)\nplot(a)\nplot(b)", "k = ta.sma(100 * (close - ta.lowest(14)) / (ta.highest(14) - ta.lowest(14)), 3)\nplot(k)\nplot(ta.sma(k, 3))"},
		"stochRsi":  {"[a, b] = ta.stochRsi(14, 14, 3, 3, close)\nplot(a)\nplot(b)", "r = ta.rsi(close, 14)\nk = ta.sma(100 * (r - ta.lowest(r, 14)) / (ta.highest(r, 14) - ta.lowest(r, 14)), 3)\nplot(k)\nplot(ta.sma(k, 3))"},
		"uo":        {"plot(ta.uo(7, 14, 28))", "p = close - math.min(low, close[1])\ns = math.max(high, close[1]) - math.min(low, close[1])\na(n) => ta.sma(p, n) / ta.sma(s, n)\nplot(100 * (a(7) * 4 + a(14) * 2 + a(28)) / 7)"},
		"vhf":       {"plot(ta.vhf(close, 14))", "plot((ta.highest(close, 14) - ta.lowest(close, 14)) / (14 * ta.sma(math.abs(close - close[1]), 14)))"},
		"vi":        {"[a, b] = ta.vi(14)\nplot(a)\nplot(b)", "plot(ta.sma(math.abs(high - low[1]), 14) / ta.sma(ta.tr(true), 14))\nplot(ta.sma(math.abs(low - high[1]), 14) / ta.sma(ta.tr(true), 14))"},
		"ichimoku": {"[a, b, c, d] = ta.ichimoku(9, 26, 52)\nplot(a)\nplot(b)\nplot(c)\nplot(d)",
			"m(n) => math.avg(ta.highest(n), ta.lowest(n))\nplot(m(9))\nplot(m(26))\nplot(math.avg(m(9), m(26)))\nplot(m(52))"},
		"supertrend":    {"[a, b] = ta.supertrend(3, 10, false)\nplot(bar_index > 9 ? a : na)\nplot(b)", "[a, b] = ta.supertrend(3, 10)\nplot(bar_index > 9 ? a : na)\nplot(b)"},
		"highestSince":  {"plot(ta.highestSince(bar_index % 7 == 0))", "plot(high[0] > 0 ? ta.highest(high, bar_index % 7 + 1) : na)"},
		"lowestSince":   {"plot(ta.lowestSince(bar_index % 7 == 0, close))", "plot(ta.lowest(close, bar_index % 7 + 1))"},
		"changePercent": {"plot(ta.changePercent(close, open))", "plot((close / open - 1) * 100)"},
		"cagr":          {"plot(ta.cagr(0, 100, 63072000000, 121))", "plot(close > 0 ? 10 : na)"},
	} {
		if !close2(t, "import TradingView/ta/8\n"+c[0], c[1]) {
			t.Errorf("%s differs", name)
		}
	}
	// Those that are a rule more than a formula: what is always true of them.
	_, m := run(t, `//@version=6
indicator("t")
import TradingView/ta/7 as lib
plot(lib.frama(close, 16) <= ta.highest(high, 60) and lib.frama(close, 16) >= ta.lowest(low, 60) ? 1 : 0)
s = lib.stc(close, 23, 50, 10, 3, 3)
plot(s >= 0 and s <= 100 ? 1 : 0)
[stop, up] = lib.vStop(close, 20, 2)
plot((up ? close >= stop : close <= stop) ? 1 : 0)
[stop2, up2] = lib.vStop2(close, 20, 2)
plot((up2 ? close >= stop2 : close <= stop2) ? 1 : 0)
[line_, dir] = lib.supertrend2(3, 10, true)
plot((dir < 0 ? line_ < close : line_ > close) ? 1 : 0)
[a, b] = lib.rwi(14)
plot(a >= 0 and b >= 0 and (a > 0 or b > 0) ? 1 : 0)
f = lib.ft(hl2, 9)
plot(math.abs(f) < 8 ? 1 : 0)
`, testBars(300))
	for i := range m.Plots {
		for at := 80; at < 300; at++ {
			if m.Plots[i][at] != 1 {
				t.Errorf("plot %d is not so on bar %d", i, at)
				break
			}
		}
	}
	s, err := Compile("//@version=6\nindicator(\"t\")\nimport TradingView/ta/8\nplot(ta.dema(close, 3))\nplot(ta.frama(close, 16))\n")
	if err != nil || len(s.Warnings) != 1 || s.Warnings[0].Line != 5 || !strings.Contains(s.Warnings[0].Msg, "ta.frama") {
		t.Errorf("%v %v", err, s)
	}
	if _, err := Compile("//@version=6\nindicator(\"t\")\nimport TradingView/ta/8\nplot(ta.sma(close, 3))\nplot(ta.wpo(9))\n"); err == nil || Errors(err)[0].Line != 5 || !strings.Contains(err.Error(), "wpo") {
		t.Errorf("%v", err)
	}
	if left := regexp.MustCompile(`TradingView`).FindAllString(ownTA, -1); left != nil {
		t.Errorf("%v", left)
	}
}

// A script that asks for the trades by price runs, with a warning: it gets na.
func TestFootprints(t *testing.T) {
	src := `//@version=6
indicator("t")
fp = request.footprint(10, 70)
footprint kept = fp
volume_row top = na
var array<volume_row> rows = array.new<volume_row>()
float delta = na
if not na(fp)
    rows := fp.rows()
    top := fp.poc()
    delta := fp.delta()
    if top.has_buy_imbalance() and rows.size() > 0
        delta += rows.get(0).buy_volume() + top.up_price()
plot(delta)
plot(footprint.buy_volume(kept))
plot(na(kept) and na(fp.vah()) ? close : na)
f(footprint x) => x.total_volume()
plot(f(fp))
`
	s, m := run(t, src, testBars(5))
	if m.Err != nil || len(s.Warnings) != 1 || s.Warnings[0].Line != 3 || m.Plots[0][4] == m.Plots[0][4] || m.Plots[2][4] != testBars(5)[4].C {
		t.Errorf("%v %v %v", m.Err, s.Warnings, m.Plots)
	}
	for _, own := range []string{
		"footprint = request.footprint(10)\nplot(na(footprint.delta()) ? 1 : 0)",
		"type footprint\n    float x\nfp = footprint.new(1)\nq = request.footprint(10)\nplot(fp.x)",
	} {
		if _, m := run(t, "//@version=6\nindicator(\"t\")\n"+own+"\n", testBars(5)); m.Err != nil || m.Plots[0][4] != 1 {
			t.Errorf("%v %v\n%s", m.Err, m.Plots, own)
		}
	}
}

// close2 is whether two scripts draw the same, but for rounding.
func close2(t *testing.T, a, b string) bool {
	t.Helper()
	_, x := run(t, "//@version=6\nindicator(\"t\")\n"+a+"\n", testBars(200))
	_, y := run(t, "//@version=6\nindicator(\"t\")\n"+b+"\n", testBars(200))
	if len(x.Plots) != len(y.Plots) {
		return false
	}
	some := false
	for i := range x.Plots {
		for at, v := range x.Plots[i] {
			w := y.Plots[i][at]
			some = some || v == v
			if v != v && w != w {
				continue
			}
			if d := v - w; !(d <= 1e-8*(1+max(v, -v)) && -d <= 1e-8*(1+max(v, -v))) {
				t.Logf("plot %d bar %d: %v, want %v", i, at, v, w)
				return false
			}
		}
	}
	return some
}
