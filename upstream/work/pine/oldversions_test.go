package pine

import (
	"fmt"
	"strings"
	"testing"
)

// picture is all that a run gave, by what it is.
func picture(m *Machine) map[string]string {
	out := map[string]string{
		"plots": fmt.Sprint(m.Plots), "plot colours": fmt.Sprint(m.PlotColors), "plot offsets": fmt.Sprint(m.PlotOffset), "widths": fmt.Sprint(m.PlotWidth),
		"levels": fmt.Sprint(m.HlinePrice, m.HlineColor), "fills": fmt.Sprint(m.FillColors), "backgrounds": fmt.Sprint(m.BgColors, m.BgOff),
		"bar colours": fmt.Sprint(m.BarColors), "shapes": fmt.Sprint(m.ShapeVals, m.ShapeCols, m.ShapeTextCols, m.ShapeOff), "alerts": fmt.Sprint(m.AlertVals),
		"drawings": fmt.Sprintf("%+v %+v %+v", m.Labels(), m.Lines(), m.Boxes()),
	}
	if s := m.Strategy; s != nil {
		out["trades"] = fmt.Sprintf("%+v %v", s.Trades, s.EquityCurve)
	}
	return out
}

// runsAs checks that a script of an old version, "4" or "" for none written,
// gives what now, one of version 6 or 5, gives.
func runsAs(t *testing.T, version, old, now string) {
	t.Helper()
	bars := testBars(300)
	run := func(src string) (*Script, *Machine) {
		p, err := Compile(src)
		if err != nil {
			e := Errors(err)[0]
			t.Errorf("version %s: %s\n%d:%d %s", version, src, e.Line, e.Col, e.Msg)
			return nil, nil
		}
		m := p.Run(nil, bars, nil, 0, stockEnv(60))
		if m.Err != nil {
			t.Errorf("version %s: %s\nstopped: %v", version, src, m.Err)
			return nil, nil
		}
		return p, m
	}
	head := ""
	if version != "" {
		head = "//@version=" + version + "\n"
	}
	if !strings.Contains(old, "study(") && !strings.Contains(old, "strategy(") {
		old = "study(\"t\")\n" + old
	}
	at := "6"
	if v, rest, ok := strings.Cut(now, "|"); ok && v == "5" {
		at, now = v, rest
	}
	if !strings.Contains(now, "indicator(") && !strings.Contains(now, "strategy(") {
		now = "indicator(\"t\")\n" + now
	}
	a, ma := run(head + old + "\n")
	b, mb := run("//@version=" + at + "\n" + now + "\n")
	if ma == nil || mb == nil {
		return
	}
	pa, pb := picture(ma), picture(mb)
	for k, v := range pb {
		if pa[k] != v {
			t.Errorf("version %s: %s\nother %s: %.300s\nwant %.300s", version, old, k, pa[k], v)
		}
	}
	for i := range max(len(a.Inputs), len(b.Inputs)) {
		if i >= len(a.Inputs) || i >= len(b.Inputs) || fmt.Sprintf("%+v", a.Inputs[i]) != fmt.Sprintf("%+v", b.Inputs[i]) {
			t.Errorf("version %s: %s\nother inputs: %+v\nwant %+v", version, old, a.Inputs, b.Inputs)
			break
		}
	}
}

// Functions that only got a namespace in version 5, with the names their
// parameters had before.
func TestRenamedFunctions(t *testing.T) {
	for _, c := range []struct{ old, now string }{
		{"sma(close, 5)", "ta.sma(close, 5)"}, {"sma(source=close, length=5)", "ta.sma(close, 5)"}, {"sma(x=close, y=5)", "ta.sma(close, 5)"},
		{"ema(close, 5)", "ta.ema(close, 5)"}, {"rma(close, 5)", "ta.rma(close, 5)"}, {"rma(x=close, y=5)", "ta.rma(close, 5)"}, {"wma(x=close, y=5)", "ta.wma(close, 5)"},
		{"vwma(close, 5)", "ta.vwma(close, 5)"}, {"vwma(x=close, y=5)", "ta.vwma(close, 5)"}, {"swma(close)", "ta.swma(close)"}, {"swma(x=close)", "ta.swma(close)"},
		{"hma(close, 9)", "ta.hma(close, 9)"}, {"alma(close, 9, 0.85, 6)", "ta.alma(close, 9, 0.85, 6)"}, {"alma(series=close, length=9, offset=0.85, sigma=6)", "ta.alma(close, 9, 0.85, 6)"},
		{"linreg(close, 9, 0)", "ta.linreg(close, 9, 0)"}, {"linreg(source=close, length=9, offset=1)", "ta.linreg(close, 9, 1)"},
		{"rsi(close, 14)", "ta.rsi(close, 14)"}, {"rsi(x=close, y=14)", "ta.rsi(close, 14)"},
		{"rsi(rma(max(change(close), 0), 14), rma(-min(change(close), 0), 14))", "100 - 100 / (1 + ta.rma(math.max(ta.change(close), 0), 14) / ta.rma(-math.min(ta.change(close), 0), 14))"},
		{"cci(close, 20)", "ta.cci(close, 20)"}, {"mfi(hlc3, 14)", "ta.mfi(hlc3, 14)"}, {"mfi(series=hlc3, length=14)", "ta.mfi(hlc3, 14)"},
		{"cmo(close, 9)", "ta.cmo(close, 9)"}, {"cmo(series=close, length=9)", "ta.cmo(close, 9)"}, {"cog(close, 9)", "ta.cog(close, 9)"},
		{"stoch(close, high, low, 14)", "ta.stoch(close, high, low, 14)"}, {"wpr(14)", "ta.wpr(14)"}, {"tsi(close, 13, 25)", "ta.tsi(close, 13, 25)"},
		{"tsi(source=close, short_length=13, long_length=25)", "ta.tsi(close, 13, 25)"}, {"mom(close, 10)", "ta.mom(close, 10)"}, {"roc(close, 10)", "ta.roc(close, 10)"},
		{"atr(14)", "ta.atr(14)"}, {"tr", "ta.tr"}, {"tr(true)", "ta.tr(true)"}, {"sar(0.02, 0.02, 0.2)", "ta.sar(0.02, 0.02, 0.2)"}, {"sar(start=0.02, inc=0.02, max=0.2)", "ta.sar(0.02, 0.02, 0.2)"},
		{"change(close)", "ta.change(close)"}, {"change(close, 3)", "ta.change(close, 3)"}, {"change(source=close, length=3)", "ta.change(close, 3)"},
		{"highest(high, 10)", "ta.highest(high, 10)"}, {"highest(10)", "ta.highest(10)"}, {"lowest(low, 10)", "ta.lowest(low, 10)"}, {"lowest(10)", "ta.lowest(10)"},
		{"highestbars(high, 10)", "ta.highestbars(high, 10)"}, {"highestbars(10)", "ta.highestbars(10)"}, {"lowestbars(low, 10)", "ta.lowestbars(low, 10)"},
		{"stdev(close, 20)", "ta.stdev(close, 20)"}, {"variance(close, 20)", "ta.variance(close, 20)"}, {"dev(close, 20)", "ta.dev(close, 20)"},
		{"median(close, 9)", "ta.median(close, 9)"}, {"mode(round(close), 9)", "ta.mode(math.round(close), 9)"}, {"range(close, 9)", "ta.range(close, 9)"},
		{"correlation(close, open, 20)", "ta.correlation(close, open, 20)"}, {"correlation(source_a=close, source_b=open, length=20)", "ta.correlation(close, open, 20)"},
		{"percentrank(close, 20)", "ta.percentrank(close, 20)"}, {"percentile_linear_interpolation(close, 20, 40)", "ta.percentile_linear_interpolation(close, 20, 40)"},
		{"percentile_nearest_rank(source=close, length=20, percentage=40)", "ta.percentile_nearest_rank(close, 20, 40)"},
		{"pivothigh(high, 3, 3)", "ta.pivothigh(high, 3, 3)"}, {"pivothigh(3, 3)", "ta.pivothigh(3, 3)"}, {"pivotlow(source=low, leftbars=3, rightbars=2)", "ta.pivotlow(low, 3, 2)"}, {"pivotlow(low, left=3, right=2)", "ta.pivotlow(low, 3, 2)"},
		{"valuewhen(close > open, high, 1)", "ta.valuewhen(close > open, high, 1)"}, {"barssince(close > open)", "ta.barssince(close > open)"},
		{"cum(volume)", "ta.cum(volume)"}, {"cum(x=volume)", "ta.cum(volume)"}, {"sum(volume, 10)", "math.sum(volume, 10)"}, {"sum(x=volume, y=10)", "math.sum(volume, 10)"},
		{"bbw(close, 20, 2)", "ta.bbw(close, 20, 2)"}, {"bbw(series=close, length=20, mult=2)", "ta.bbw(close, 20, 2)"}, {"kcw(close, 20, 2)", "ta.kcw(close, 20, 2)"},
		{"kcw(series=close, length=20, mult=2, useTrueRange=false)", "ta.kcw(close, 20, 2, false)"},
		{"vwap", "ta.vwap"}, {"vwap(close)", "ta.vwap(close)"}, {"vwap(x=close)", "ta.vwap(close)"}, {"obv", "ta.obv"}, {"accdist", "ta.accdist"}, {"iii", "ta.iii"},
		{"nvi", "ta.nvi"}, {"pvi", "ta.pvi"}, {"pvt", "ta.pvt"}, {"wad", "ta.wad"}, {"wvad", "ta.wvad"},
		{"cross(close, open) ? 1 : 0", "ta.cross(close, open) ? 1 : 0"}, {"crossover(x=close, y=open) ? 1 : 0", "ta.crossover(close, open) ? 1 : 0"},
		{"crossunder(close, open) ? 1 : 0", "ta.crossunder(close, open) ? 1 : 0"}, {"rising(close, 3) ? 1 : 0", "ta.rising(close, 3) ? 1 : 0"}, {"falling(source=close, length=3) ? 1 : 0", "ta.falling(close, 3) ? 1 : 0"},

		{"abs(open - close)", "math.abs(open - close)"}, {"abs(x=open - close)", "math.abs(open - close)"}, {"sign(x=open - close)", "math.sign(open - close)"},
		{"max(open, close)", "math.max(open, close)"}, {"max(open, close, 100, high)", "math.max(open, close, 100, high)"}, {"min(open, close)", "math.min(open, close)"}, {"avg(open, close, high)", "math.avg(open, close, high)"},
		{"round(close / 3)", "math.round(close / 3)"}, {"round(x=close / 3)", "math.round(close / 3)"}, {"round(close / 3, 2)", "math.round(close / 3, 2)"}, {"round(x=close / 3, precision=2)", "math.round(close / 3, 2)"},
		{"floor(close / 3)", "math.floor(close / 3)"}, {"ceil(x=close / 3)", "math.ceil(close / 3)"}, {"sqrt(x=close)", "math.sqrt(close)"}, {"pow(base=close, exponent=2)", "math.pow(close, 2)"},
		{"exp(x=close / 100)", "math.exp(close / 100)"}, {"log(x=close)", "math.log(close)"}, {"log10(x=close)", "math.log10(close)"},
		{"sin(x=close) + cos(x=close) + tan(x=close)", "math.sin(close) + math.cos(close) + math.tan(close)"}, {"asin(x=0.5) + acos(x=0.5) + atan(x=0.5)", "math.asin(0.5) + math.acos(0.5) + math.atan(0.5)"},
		{"round_to_mintick(x=close / 3)", "math.round_to_mintick(close / 3)"}, {"todegrees(1) + toradians(90)", "math.todegrees(1) + math.toradians(90)"},

		{"nz(close[5])", "nz(close[5])"}, {"nz(close[5], 7)", "nz(close[5], 7)"}, {"nz(x=close[5], y=7)", "nz(close[5], 7)"}, {"na(x=close[5]) ? 1 : 0", "na(close[5]) ? 1 : 0"}, {"fixnan(x=close > open ? close : na)", "fixnan(close > open ? close : na)"},
		{"offset(close, 3)", "close[3]"}, {"offset(source=close, offset=3)", "close[3]"},
		{"iff(close > open, 1, 2)", "close > open ? 1 : 2"}, {"iff(condition=close > open, then=high, _else=low)", "close > open ? high : low"}, {"iff(volume, 1, 0)", "volume != 0 and not na(volume) ? 1 : 0"},
		{"tonumber(\"1.5\")", "str.tonumber(\"1.5\")"}, {"str.length(tostring(close))", "str.length(str.tostring(close))"}, {"str.length(tostring(x=close, y=\"#.#\"))", "str.length(str.tostring(close, \"#.#\"))"},
		{"bar_index", "bar_index"},
		{"time(\"D\")", "time(\"D\")"}, {"time(resolution=\"D\")", "time(\"D\")"}, {"time(timeframe.period, \"0930-1130\")", "time(timeframe.period, \"0930-1130\")"},
		{"time(resolution=\"60\", session=\"0930-1130\", timezone=\"America/New_York\")", "time(\"60\", \"0930-1130\", \"America/New_York\")"}, {"time_close(resolution=\"D\")", "time_close(\"D\")"},
		{"hour(time) + minute(time) + dayofweek(time) + dayofmonth(x=time)", "hour(time) + minute(time) + dayofweek(time) + dayofmonth(time)"},
	} {
		runsAs(t, "4", "plot("+c.old+")", "plot("+c.now+")")
	}
	for _, c := range []struct{ old, now string }{
		{"[a, b, c] = bb(close, 20, 2)\nplot(a)\nplot(b)\nplot(c)", "[a, b, c] = ta.bb(close, 20, 2)\nplot(a)\nplot(b)\nplot(c)"},
		{"[a, b, c] = kc(series=close, length=20, mult=2)\nplot(a + b + c)", "[a, b, c] = ta.kc(close, 20, 2)\nplot(a + b + c)"},
		{"[a, b, c] = macd(close, 12, 26, 9)\nplot(a)\nplot(b)\nplot(c)", "[a, b, c] = ta.macd(close, 12, 26, 9)\nplot(a)\nplot(b)\nplot(c)"},
		{"[a, b, c] = macd(source=close, fastlen=12, slowlen=26, siglen=9)\nplot(c)", "[a, b, c] = ta.macd(close, 12, 26, 9)\nplot(c)"},
		{"[a, b, c] = dmi(14, 14)\nplot(a)\nplot(b)\nplot(c)", "[a, b, c] = ta.dmi(14, 14)\nplot(a)\nplot(b)\nplot(c)"},
		{"[a, b] = supertrend(3, 10)\nplot(a)\nplot(b)", "[a, b] = ta.supertrend(3, 10)\nplot(a)\nplot(b)"},
	} {
		runsAs(t, "4", c.old, c.now)
	}
}

// What else version 5 changed.
func TestVersion4To5(t *testing.T) {
	const pair = "a = plot(high)\nb = plot(low)\n"
	for _, c := range []struct{ old, now string }{
		{"study(\"t\", \"s\", overlay=true, format=format.price, precision=2, resolution=\"\")\nplot(close)", "indicator(\"t\", \"s\", overlay=true, format=format.price, precision=2, timeframe=\"\")\nplot(close)"},
		{"study(\"t\", resolution=\"D\", resolution_gaps=false)\nplot(sma(close, 3))", "indicator(\"t\", timeframe=\"D\", timeframe_gaps=false)\nplot(ta.sma(close, 3))"},
		{"study(\"t\", max_bars_back=500)\nmax_bars_back(close, 200)\nplot(close[100])", "indicator(\"t\", max_bars_back=500)\nplot(close[100])"},

		{"plot(input(14, \"L\", input.integer, 1, 50))", "plot(input.int(14, \"L\", 1, 50))"},
		{"plot(input(title=\"M\", type=input.float, defval=1.5, minval=0.5, maxval=9, step=0.5))", "plot(input.float(1.5, \"M\", 0.5, 9, 0.5))"},
		{"plot(input(14, \"L\", input.integer, 1, 50, false, 2))", "plot(input.int(14, \"L\", 1, 50, 2))"},
		{"plot(input(14, \"L\", input.integer, options=[7, 14, 21]))", "plot(input.int(14, \"L\", options=[7, 14, 21]))"},
		{"s = input(\"b\", \"S\", options=[\"a\", \"b\"])\nplot(s == \"b\" ? 1 : 0)", "s = input.string(\"b\", \"S\", options=[\"a\", \"b\"])\nplot(s == \"b\" ? 1 : 0)"},
		{"s = input(\"b\", \"S\", input.string)\nplot(s == \"b\" ? 1 : 0)", "s = input.string(\"b\", \"S\")\nplot(s == \"b\" ? 1 : 0)"},
		{"plot(input(true, \"B\", input.bool) ? 1 : 0)", "plot(input.bool(true, \"B\") ? 1 : 0)"},
		{"r = input(\"D\", \"R\", input.resolution)\nplot(time(r))", "r = input.timeframe(\"D\", \"R\")\nplot(time(r))"},
		{"r = input(title=\"R\", type=input.session, defval=\"0930-1130\")\nplot(time(timeframe.period, r))", "r = input.session(\"0930-1130\", \"R\")\nplot(time(timeframe.period, r))"},
		{"r = input(\"NASDAQ:AAPL\", \"R\", input.symbol)\nplot(r == \"\" ? 0 : 1)", "r = input.symbol(\"NASDAQ:AAPL\", \"R\")\nplot(r == \"\" ? 0 : 1)"},
		{"plot(input(hl2, \"Source\", input.source))", "plot(input.source(hl2, \"Source\"))"},
		{"plot(close, color=input(color.red, \"C\", input.color))", "plot(close, color=input.color(#ff5252, \"C\"))"},
		{"plot(input(timestamp(\"2020-01-01\"), \"T\", input.time))", "plot(input.time(timestamp(\"2020-01-01\"), \"T\"))"},
		{"plot(input(14, \"L\", input.integer, group=\"G\", inline=\"i\", tooltip=\"tip\"))", "plot(input.int(14, \"L\", group=\"G\", inline=\"i\", tooltip=\"tip\"))"},

		{"plot(close, \"a\", color.blue, 2, plot.style_linebr, 40)", "plot(close, \"a\", color.new(color.blue, 40), 2, plot.style_linebr)"},
		{"plot(close, \"a\", color.blue, 2, plot.style_area, false, 40, 10, 3)", "plot(close, \"a\", color.new(color.blue, 40), 2, plot.style_area, false, 10, 3)"},
		{"plot(close, \"a\", color.blue, 2, plot.style_area, 40, true, 10, 3)", "plot(close, \"a\", color.new(color.blue, 40), 2, plot.style_area, true, 10, 3)"},
		{"plot(close, transp=40, color=color.blue)", "plot(close, color=color.new(color.blue, 40))"},
		{"plot(close, transp=40, color=close > open ? color.blue : color.green)", "plot(close, color=color.new(close > open ? color.blue : color.green, 40))"},
		{"plotshape(close > open, \"s\", shape.circle, location.belowbar, color.green, 30, 2, \"up\", color.white)", "plotshape(close > open, \"s\", shape.circle, location.belowbar, color.new(color.green, 30), 2, \"up\", color.white)"},
		{"plotshape(close > open, style=shape.labelup, color=color.green, transp=0, size=size.tiny)", "plotshape(close > open, style=shape.labelup, color=color.green, size=size.tiny)"},
		{"plotchar(close > open, \"s\", \"x\", location.top, color.green, 30, 2, \"up\", color.white)", "plotchar(close > open, \"s\", \"x\", location.top, color.new(color.green, 30), 2, \"up\", color.white)"},
		{"plotarrow(close - open, \"s\", color.green, color.orange, 30, 1, 5, 50)", "plotarrow(close - open, \"s\", color.new(color.green, 30), color.new(color.orange, 30), 1, 5, 50)"},
		{"bgcolor(close > open ? color.green : na)", "bgcolor(close > open ? color.new(color.green, 90) : na)"},
		{"bgcolor(close > open ? color.green : na, 70)", "bgcolor(close > open ? color.new(color.green, 70) : na)"},
		{"bgcolor(color.green, transp=70, offset=2)", "bgcolor(color.new(color.green, 70), offset=2)"},
		{"bgcolor(color.new(color.green, 40))", "bgcolor(color.new(color.green, 40))"},
		{pair + "fill(a, b, color.green)", pair + "fill(a, b, color.new(color.green, 90))"},
		{pair + "fill(a, b, color.green, 75)", pair + "fill(a, b, color.new(color.green, 75))"},
		{pair + "fill(a, b, color=color.green, transp=75, title=\"f\")", pair + "fill(a, b, color=color.new(color.green, 75), title=\"f\")"},
		{pair + "fill(plot1=a, plot2=b, color=color.new(color.green, 40))", pair + "fill(a, b, color.new(color.green, 40))"},
		{"a = hline(70)\nb = hline(30)\nfill(a, b, color.green)", "a = hline(70)\nb = hline(30)\nfill(a, b, color.new(color.green, 90))"},
		{"hline(price=50, title=\"m\", color=color.gray, linestyle=hline.style_dotted, linewidth=2)", "hline(50, \"m\", color.gray, hline.style_dotted, 2)"},
		{"barcolor(close > open ? color.lime : na)", "barcolor(close > open ? color.lime : na)"},
		{"alertcondition(close > open, title=\"a\", message=\"b\")\nplot(close)", "alertcondition(close > open, title=\"a\", message=\"b\")\nplot(close)"},

		{"plot(security(syminfo.tickerid, \"D\", close))", "plot(request.security(syminfo.tickerid, \"D\", close))"},
		{"plot(security(symbol=syminfo.tickerid, resolution=\"D\", expression=close, lookahead=barmerge.lookahead_on))", "plot(request.security(syminfo.tickerid, \"D\", close, lookahead=barmerge.lookahead_on))"},
		{"plot(security(syminfo.tickerid, \"D\", close, barmerge.gaps_on, barmerge.lookahead_on))", "plot(request.security(syminfo.tickerid, \"D\", close, barmerge.gaps_on, barmerge.lookahead_on))"},
		{"plot(security(heikinashi(syminfo.tickerid), timeframe.period, close))", "plot(request.security(ticker.heikinashi(syminfo.tickerid), timeframe.period, close))"},
		{"plot(str.length(tickerid(syminfo.prefix, syminfo.ticker, session.regular)))", "plot(str.length(ticker.new(syminfo.prefix, syminfo.ticker, session.regular)))"},

		// Both sides of and and or run on every bar.
		{"f() =>\n    var c = 0\n    c := c + 1\n    c\np = close > open and f() > 9\nq = close > open or f() > 9\nplot(p ? 1 : 0)\nplot(q ? 1 : 0)",
			"f() =>\n    var c = 0\n    c := c + 1\n    c\nd = f()\np = close > open and d > 9\nq = close > open or d > 9\nplot(p ? 1 : 0)\nplot(q ? 1 : 0)"},
		{"b = close > open ? true : na\nplot(na(b) ? 1 : 0)\nplot(b ? 1 : 0)", "plot(close > open ? 0 : 1)\nplot(close > open ? 1 : 0)"},
		{"b = close > open\nplot(na(b[1]) ? 1 : 0)", "plot(bar_index == 0 ? 1 : 0)"},
		{"plot(volume ? 1 : 0)\nplot(not volume ? 1 : 0)\nplot(bar_index % 3 and close ? 1 : 0)", "plot(volume != 0 ? 1 : 0)\nplot(volume == 0 ? 1 : 0)\nplot(bar_index % 3 != 0 ? 1 : 0)"},
		{"bool b = bar_index % 3\nplot(b ? 1 : 0)", "plot(bar_index % 3 != 0 ? 1 : 0)"},
		{"x = 0\nif bar_index % 4\n    x := 5\nplot(x)", "plot(bar_index % 4 != 0 ? 5 : 0)"},
		{"x = 0.0\nx := nz(x[1]) + 1\nplot(x)", "plot(bar_index + 1)"},
		{"var x = 0\nx := x + 1\nplot(x)", "plot(bar_index + 1)"},
		{"int x = na\nfloat y = na\nx := 3\ny := x / 2\nplot(y)", "plot(1.5)"},
		{"f(x, y) => x + y\nplot(f(1, close))", "plot(1 + close)"},
		{"max = max(open, close)\nplot(max)", "plot(math.max(open, close))"},
		{"rsi = rsi(close, 14)\nplot(rsi)", "plot(ta.rsi(close, 14))"},
		{"l = label.new(bar_index, high, \"a\", color=color.green, textcolor=color.white, style=label.style_labeldown)\nlabel.delete(l[1])\nplot(close)", "l = label.new(bar_index, high, \"a\", color=color.green, textcolor=color.white, style=label.style_label_down)\nlabel.delete(l[1])\nplot(close)"},
		{"a = array.new_float(0)\narray.push(a, close)\nplot(array.get(a, 0))", "plot(close)"},
	} {
		runsAs(t, "4", c.old, c.now)
	}
}

func TestOldStrategies(t *testing.T) {
	const old, now = "strategy(\"t\", overlay=true, default_qty_type=strategy.fixed, default_qty_value=2)\nup = crossover(sma(close, 3), sma(close, 8))\ndn = crossunder(sma(close, 3), sma(close, 8))\n",
		"5|strategy(\"t\", overlay=true, default_qty_type=strategy.fixed, default_qty_value=2)\nup = ta.crossover(ta.sma(close, 3), ta.sma(close, 8))\ndn = ta.crossunder(ta.sma(close, 3), ta.sma(close, 8))\n"
	for _, c := range []struct{ old, now string }{
		{"strategy.entry(\"L\", strategy.long, when=up)\nstrategy.entry(\"S\", strategy.short, when=dn)", "if up\n    strategy.entry(\"L\", strategy.long)\nif dn\n    strategy.entry(\"S\", strategy.short)"},
		{"strategy.entry(\"L\", true, 3, when=up)\nstrategy.entry(\"S\", false, 1, when=dn)", "if up\n    strategy.entry(\"L\", strategy.long, 3)\nif dn\n    strategy.entry(\"S\", strategy.short, 1)"},
		{"strategy.entry(id=\"L\", long=true, when=up)\nstrategy.close(\"L\", dn)", "if up\n    strategy.entry(\"L\", strategy.long)\nif dn\n    strategy.close(\"L\")"},
		{"strategy.entry(\"L\", strategy.long, when=up)\nstrategy.close(\"L\", when=dn, comment=\"out\")", "if up\n    strategy.entry(\"L\", strategy.long)\nif dn\n    strategy.close(\"L\", comment=\"out\")"},
		{"strategy.entry(\"L\", strategy.long, when=up)\nstrategy.close_all(dn)", "if up\n    strategy.entry(\"L\", strategy.long)\nif dn\n    strategy.close_all()"},
		{"strategy.order(\"L\", strategy.long, 1, when=up)\nstrategy.order(\"S\", strategy.short, 1, when=dn)", "if up\n    strategy.order(\"L\", strategy.long, 1)\nif dn\n    strategy.order(\"S\", strategy.short, 1)"},
		{"strategy.entry(\"L\", strategy.long, limit=low, when=up)\nstrategy.cancel(\"L\", dn)", "if up\n    strategy.entry(\"L\", strategy.long, limit=low)\nif dn\n    strategy.cancel(\"L\")"},
		{"strategy.entry(\"L\", strategy.long, when=up)\nstrategy.exit(\"X\", \"L\", profit=20, loss=10, when=strategy.position_size > 0)", "if up\n    strategy.entry(\"L\", strategy.long)\nif strategy.position_size > 0\n    strategy.exit(\"X\", \"L\", profit=20, loss=10)"},
	} {
		runsAs(t, "4", old+c.old, now+c.now)
		runsAs(t, "3", old+c.old, now+c.now)
	}
}

// Versions 1 to 3: constants without a namespace.
func TestVersions1To3(t *testing.T) {
	for _, c := range []struct{ old, now string }{
		{"plot(close, color=#1a2b3c, style=linebr, linewidth=2)", "plot(close, color=#1a2b3c, style=plot.style_linebr, linewidth=2)"},
		{"plot(close, color=red)", "plot(close, color=#ff0000)"},
		{"plot(close, color=close > open ? green : red)", "plot(close, color=close > open ? #008000 : #ff0000)"},
		{"plot(close, color=color(blue, 60))", "plot(close, color=color.new(#0000ff, 60))"},
		{"plot(close, style=histogram)\nplot(close, style=columns)\nplot(close, style=circles)\nplot(close, style=cross)\nplot(close, style=area)\nplot(close, style=areabr)\nplot(close, style=stepline)\nplot(close, style=line)",
			"plot(close, style=plot.style_histogram)\nplot(close, style=plot.style_columns)\nplot(close, style=plot.style_circles)\nplot(close, style=plot.style_cross)\nplot(close, style=plot.style_area)\nplot(close, style=plot.style_areabr)\nplot(close, style=plot.style_stepline)\nplot(close, style=plot.style_line)"},
		{"hline(50, linestyle=dashed, color=#808080)\nhline(60, linestyle=dotted)\nhline(70, linestyle=solid)", "hline(50, linestyle=hline.style_dashed, color=#808080)\nhline(60, linestyle=hline.style_dotted)\nhline(70, linestyle=hline.style_solid)"},
		{"plot(input(14, \"L\", type=integer, minval=1))", "plot(input.int(14, \"L\", minval=1))"},
		{"plot(input(1.5, type=float, title=\"F\"))", "plot(input.float(1.5, \"F\"))"},
		{"plot(input(true, type=bool, title=\"F\") ? 1 : 0)", "plot(input.bool(true, \"F\") ? 1 : 0)"},
		{"plot(input(close, type=source, title=\"F\"))", "plot(input.source(close, \"F\"))"},
		{"r = input(\"D\", type=resolution, title=\"F\")\nplot(time(r))", "r = input.timeframe(\"D\", \"F\")\nplot(time(r))"},
		{"r = input(\"0930-1130\", type=session, title=\"F\")\nplot(time(period, r))", "r = input.session(\"0930-1130\", \"F\")\nplot(time(timeframe.period, r))"},
		{"r = input(\"NASDAQ:AAPL\", type=symbol, title=\"F\")\nplot(r == tickerid ? 1 : 0)", "r = input.symbol(\"NASDAQ:AAPL\", \"F\")\nplot(r == syminfo.tickerid ? 1 : 0)"},
		{"r = input(\"x\", type=string, title=\"F\")\nplot(r == ticker ? 1 : 0)", "r = input.string(\"x\", \"F\")\nplot(r == syminfo.ticker ? 1 : 0)"},
		{"plot(isintraday ? interval : isdaily or isweekly or ismonthly or isdwm ? 1 : 0)", "plot(timeframe.isintraday ? timeframe.multiplier : 0)"},
		{"plot(dayofweek == monday ? 1 : dayofweek == friday ? 5 : 0)", "plot(dayofweek == dayofweek.monday ? 1 : dayofweek == dayofweek.friday ? 5 : 0)"},
		{"plot(n)", "plot(bar_index)"},
		{"plot(ema(x=close, y=9))", "plot(ta.ema(close, 9))"},
		{"bgcolor(close > open ? #00ff00 : na, transp=70)", "bgcolor(close > open ? color.new(#00ff00, 70) : na)"},
		{"x = 0.0\nx := nz(x[1]) + close\nplot(x)", "plot(ta.cum(close))"},
		{"x = na\nx := close > open ? 1 : nz(x[1])\nplot(x)", "var x = 0\nif close > open\n    x := 1\nplot(x)"},
		{"plot(iff(close > open, 1, 0))", "plot(close > open ? 1 : 0)"},
		{"plotshape(close > open, style=shape.triangleup, location=location.belowbar, color=#00ff00, transp=0)", "plotshape(close > open, style=shape.triangleup, location=location.belowbar, color=#00ff00)"},
		{"plotchar(cross(close, open), char='x', location=location.absolute)", "plotchar(ta.cross(close, open), char='x', location=location.absolute)"},
	} {
		runsAs(t, "3", c.old, c.now)
		runsAs(t, "2", c.old, c.now)
		runsAs(t, "", c.old, c.now)
	}
	runsAs(t, "3", "plot(security(tickerid, \"D\", close))", "plot(request.security(syminfo.tickerid, \"D\", close))")
	for _, version := range []string{"", "1", "2"} {
		for _, c := range []struct{ old, now string }{
			// security looked ahead unless told not to
			{"plot(security(tickerid, \"D\", close))", "plot(request.security(syminfo.tickerid, \"D\", close, lookahead=barmerge.lookahead_on))"},
			{"plot(security(tickerid, \"D\", close[1]))", "plot(request.security(syminfo.tickerid, \"D\", close[1], lookahead=barmerge.lookahead_on))"},
			{"plot(security(tickerid, \"D\", close, lookahead=barmerge.lookahead_off))", "plot(request.security(syminfo.tickerid, \"D\", close))"},
			// a variable in its own definition is its value on the bar before
			{"x = nz(x[1]) + 1\nplot(x)", "plot(bar_index + 1)"},
			{"x = close > open ? 1 : close < open ? -1 : nz(x[1], 0)\nplot(x)", "x = 0\nx := close > open ? 1 : close < open ? -1 : nz(x[1], 0)\nplot(x)"},
			// and one can be used before it is defined
			{"d = nz(f[1])\ne = d + 1\nf = e + close\nplot(d)\nplot(f)", "var float f = 0\nd = nz(f)\ne = d + 1\nf := e + close\nplot(d)\nplot(f)"},
			{"up = close > dn[1] ? 1 : 0\ndn = sma(low, 3) + up\nplot(up)\nplot(dn)", "float dn = na\nup = close > dn[1] ? 1 : 0\ndn := ta.sma(low, 3) + up\nplot(up)\nplot(dn)"},
			// yes and no are 1 and 0
			{"plot((close > open) + 1)", "plot((close > open ? 1 : 0) + 1)"},
			{"plot(sum(close > open, 5))", "plot(math.sum(close > open ? 1 : 0, 5))"},
			{"study(\"t\", overlay=1)\nplot(close)", "indicator(\"t\", overlay=true)\nplot(close)"},
		} {
			runsAs(t, version, c.old, c.now)
		}
	}
}

// The same lines mean something else in version 5 and in version 6: what the
// last bar has, in each.
func TestVersion5To6(t *testing.T) {
	const counted = "g() =>\n    var int n = 0\n    n := n + 1\n    n\n"
	for _, c := range []struct {
		body     string
		five, at float64
	}{
		{"plot(5 / 2)", 2, 2.5},
		{"n = input.int(9)\nplot(n / 2)", 4.5, 4.5},
		{"plot(timeframe.period == \"1D\" ? 1 : 0)", 0, 1},
		{counted + "y = bar_index % 2 == 1 and g() > 0\nplot(g() * 0 + (y ? 1 : 0))", 1, 1},
		{"var int n = 0\nf() =>\n    var int k = 0\n    k += 1\n    k\nx = bar_index % 2 == 1 and f() == bar_index + 1\nplot(x ? 1 : 0)", 1, 0},
		{"n = 2\nk = 0\nfor i = 0 to n\n    k += 1\n    if n < 5\n        n += 1\nplot(k)", 3, 6},
	} {
		for i, want := range []float64{c.five, c.at} {
			s, err := Compile(fmt.Sprintf("//@version=%d\nindicator(\"t\")\n%s\n", 5+i, c.body))
			if err != nil {
				t.Errorf("version %d: %v\n%s", 5+i, err, c.body)
				continue
			}
			m := s.Run(nil, testBars(10), nil, 0, Env{Period: "D", IntervalMs: 86_400_000})
			if got := m.Plots[0][9]; got != want || m.Err != nil {
				t.Errorf("version %d gives %v, want %v (%v)\n%s", 5+i, got, want, m.Err, c.body)
			}
		}
	}
	// Bought with more than there is: allowed until version 6 asks for all of it.
	for v, want := range map[int]float64{5: 5, 6: 0} {
		_, m := run(t, fmt.Sprintf("//@version=%d\nstrategy(\"t\", initial_capital = 100)\nstrategy.entry(\"a\", strategy.long, 5)\nplot(strategy.position_size)\n", v), testBars(10))
		if got := m.Plots[0][9]; got != want {
			t.Errorf("version %d holds %v, want %v", v, got, want)
		}
	}
}

// Without its first line a script is of version 1. One with names that only
// later versions have may use both kinds, in the order of today.
func TestWithoutAVersion(t *testing.T) {
	for _, src := range []string{
		"study(\"t\")\nplot(close, color = red)\n",
		"strategy(\"t\")\nplot(max(close, 5), color = red)\n",
		"study(\"a ta.sma(\") // input.int(\nx = security(tickerid, \"D\", close)\nplot(close, color = red)\n",
	} {
		s, m := run(t, src, testBars(5))
		if v := uint32(m.PlotColors[0][4]); v != colors3["red"] || s.Version != 0 {
			t.Errorf("version %d, colour %x\n%s", s.Version, v, src)
		}
	}
	if _, m := run(t, "indicator(\"t\")\na = plot(open)\nb = plot(close)\nfill(a, b, color.red)\n", testBars(5)); uint32(m.FillColors[0][4]) != colors["red"] {
		t.Errorf("a fill of today is %x", uint32(m.FillColors[0][4]))
	}
	for _, src := range []string{
		"indicator(\"t\")\nplot(sma(close, 3), \"a\", color.red, 2, plot.style_line, true, 0, 2)\n",
		"indicator(\"t\")\nbool b = na\nplot(sma(close, na(b) ? 3 : 4), \"a\", color.red, 2, plot.style_line, true, 0, 2)\n",
		"study(\"t\")\nplot(ta.sma(close, 3), \"a\", red, 2, plot.style_line, true, 0, 2)\n",
	} {
		_, m := run(t, src, testBars(8))
		if v := uint32(m.PlotColors[0][4]); v != colors["red"] || m.PlotOffset[0] != 2 || m.Plots[0][2] != m.Plots[0][2] {
			t.Errorf("colour %x, offset %v\n%s", v, m.PlotOffset, src)
		}
	}
}
