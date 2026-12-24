package indicators

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// No number that a script makes keeps its answer from being written: JSON has
// no way to write the infinities and what is no number.
func TestInfiniteNumbersAnywhere(t *testing.T) {
	eng, _ := marketEngine(t, time.Date(2026, 1, 20, 10, 30, 0, 0, time.UTC))
	const indicator, strategy = "indicator(\"x\", overlay = true, max_lines_count = 50)", "strategy(\"x\", overlay = true)"
	for _, body := range []string{
		"plot(X, linewidth = X, histbase = X, offset = X, style = plot.style_columns)",
		"plot(close, show_last = X, color = X, trackprice = true)",
		"k = input.float(X)\nplot(close, linewidth = k, histbase = k, offset = int(k), style = plot.style_columns)", "k = input.float(X)\nhline(k)\nhline(5, linewidth = k)", "plotarrow(X)",
		"k = input.float(X)\nplotarrow(X, minheight = k, maxheight = k, offset = k)", "k = input.float(X)\nhline(k)\nn = input.int(1, minval = 0)\nplot(n)", "hline(X)", "plot(X)",
		"plotshape(close > open, size = size.small, offset = X, location = location.absolute)\nplotshape(X, location = location.absolute)",
		"plotchar(X, char = \"a\", location = location.absolute)",
		"plotarrow(X, minheight = X, maxheight = X, offset = X)\nplotarrow(close, minheight = X)",
		"plotcandle(X, X, X, X, wickcolor = X)\nplotbar(open, X, low, close)",
		"hline(X)\nhline(5, linewidth = X)\na = hline(X)\nb = hline(1)\nfill(a, b, color.red)",
		"a = plot(X)\nb = plot(open)\nfill(a, b, X, open, color.red, color.blue)\nfill(a, b, top_value = close, bottom_value = X, top_color = X, bottom_color = color.red)",
		"bgcolor(close > open ? X : na, offset = X)\nbarcolor(X, offset = X)",
		"line.new(X, X, bar_index, X, width = X)\nline.new(bar_index, close, bar_index + 1, open, width = X, color = X)\nline.new(time, close, X, X, xloc = xloc.bar_time)\nplot(1)",
		"a = line.new(1, 1, 2, 2)\nb = line.new(X, 1, X, 2)\na.set_width(X)\na.set_xy1(X, X)\nlinefill.new(a, b, X)\nplot(a.get_price(5))",
		"label.new(X, X, \"a\", size = X)\nlabel.new(bar_index, X, \"b\", yloc = yloc.abovebar, color = X)\nlabel.new(X, close, xloc = xloc.bar_time)\nplot(1)",
		"box.new(X, close, bar_index, open, border_width = X, text = \"a\", text_size = X)\nbox.new(bar_index - 2, X, bar_index, X)\nbox.new(1, 2, 3, 1, border_width = X)\nplot(1)",
		"p = array.from(chart.point.from_index(X, X), chart.point.from_index(5, close), chart.point.from_time(X, 5), chart.point.now(X))\npolyline.new(p, line_width = X, line_color = X)\nplot(1)",
		"t = table.new(position.top_left, 2, 2, frame_width = X, border_width = X, frame_color = X)\nt.cell(0, 0, \"a\", width = X, height = X, text_size = X)\nt.cell(1, 1, str.tostring(X))\nplot(1)",
		"n = input.float(1, minval = -X, maxval = X, step = X)\nk = input.int(1, minval = -X, maxval = X)\nplot(n + k)",
		"n = input.float(X)\nplot(n)", "n = input.float(1, options = [1, X])\nplot(n)", "n = input.price(X)\nm = input.time(X)\nplot(n + m)",
		"log.info(\"{0}\", X)\nalert(str.tostring(X))\nalertcondition(X > 0, \"a\", \"b {{plot_0}}\")\nplot(X)",
		"[p, v] = request.security(syminfo.tickerid, \"D\", [X, close * X])\nplot(p)\nplot(v)",
		"tc = tile.chart(\"a\", y_precision = 2)\nvar p = tc.plot(\"b\", color.red, X, histbase = X)\nif bar_index % 9 == 0\n    tc.push_x(bar_index % 2 == 0 ? X : bar_index)\n    p.set_y(tc.length() - 1, bar_index % 4 == 0 ? X : close, X)\nplot(1)",
		"tc = tile.chart(\"a\")\nvar p = tc.plot(\"b\", color.red, X, histbase = X)\ntc.push_x(bar_index)\np.set_y(tc.length() - 1, X, X)\nplot(1)",
		"tc = tile.chart(\"a\", x_format = tile.format.date)\nvar p = tc.plot(\"b\", X, 2, plot.style_columns)\ntc.push_x(X)\np.set_y(0, X)\nplot(1)",
		"tb = tile.table(\"a\")\ntb.cell(0, 0, X, text_color = X, bgcolor = X)\nplot(1)", "tb = tile.table(\"a\")\ntb.cell(0, 0, 1)\ntb.clear(X, X)\nplot(1)",
		"tb = tile.table(\"a\")\ntb.cell(0, 0, 1)\ntb.clear(0, 0, X, X)\nplot(1)", "tb = tile.table(\"a\")\ntb.cell(X, 0, 1)\nplot(1)",
		"t = table.new(position.top_left, X, X)\nplot(1)", "t = table.new(position.top_left, 2, 2)\nt.cell(X, 0, \"a\")\nplot(1)",
		"t = table.new(position.top_left, 2, 2)\nt.clear(X, X)\nplot(1)", "t = table.new(position.top_left, 2, 2)\nt.clear(0, 0, X, X)\nplot(1)", "t = table.new(position.top_left, 2, 2)\nt.merge_cells(0, 0, X, X)\nplot(1)",
		"plot(close[int(X)])", "a = array.from(1, X, 3)\nplot(a.get(int(X)))\nplot(a.sum())", "plot(ta.sma(X, 3))\nplot(ta.stdev(X, 3))\nplot(ta.ema(close, int(X)))",
		"f = request.footprint(10, 70, 300)\nplot(f.delta() * X)\nplot(f.poc().up_price() * X)",
		"f = request.footprint(X, X, X)\nplot(f.delta())",
		"f = request.footprint(1, 70, X)\nplot(na(f) ? 0 : f.total_volume())",
	} {
		for _, inf := range []string{"(1e308 * 10)", "(-1e308 * 10)", "(close * 1e308 * 10)", "float(na)", "1e300"} {
			infinite(t, eng, indicator, strings.ReplaceAll(body, "X", inf))
		}
	}
	for _, body := range []string{
		"strategy.entry(\"a\", strategy.long, qty = X)", "strategy.entry(\"a\", strategy.long, limit = X, stop = X)",
		"strategy.entry(\"a\", strategy.long)\nstrategy.exit(\"b\", \"a\", profit = X, loss = X, trail_points = X, trail_offset = X)",
		"strategy.entry(\"a\", strategy.short)\nstrategy.exit(\"b\", \"a\", limit = X, stop = X, qty_percent = X)\nplot(strategy.equity * X)",
		"strategy.risk.max_drawdown(X, strategy.percent_of_equity)\nstrategy.risk.max_position_size(X)\nstrategy.order(\"a\", strategy.long, X)",
	} {
		for _, inf := range []string{"(1e308 * 10)", "(close * 1e308 * 10)", "float(na)", "1e300"} {
			infinite(t, eng, strategy, strings.ReplaceAll(body, "X", inf))
		}
	}
	for _, args := range []string{"initial_capital", "default_qty_value", "commission_value", "slippage", "margin_long", "margin_short", "risk_free_rate", "pyramiding", "backtest_fill_limits_assumption", "precision", "max_bars_back", "calc_bars_count"} {
		for _, inf := range []string{"1e308 * 10", "-1e308 * 10", "1e300", "na"} {
			infinite(t, eng, "strategy(\"x\", default_qty_type = strategy.fixed, "+args+" = "+inf+")", "strategy.entry(\"a\", strategy.long)\nif bar_index % 5 == 0\n    strategy.close(\"a\")")
		}
	}
}

func infinite(t *testing.T, eng *Engine, head, body string) {
	t.Helper()
	src := "//@version=6\n" + head + "\n" + body + "\n"
	report, err := eng.Check(context.Background(), src)
	if err == nil {
		_, err = json.Marshal(report)
	}
	if err != nil {
		t.Errorf("the check: %v of\n%s", err, src)
	}
	res, serr, err := eng.Run(context.Background(), RunRequest{Symbol: "BTCUSDT", TF: "1h", Source: src, Limit: 50})
	if serr != nil && (strings.Contains(serr.Message, "internal error") || strings.Contains(serr.Message, "runtime error")) {
		t.Errorf("%s in\n%s", serr.Message, src)
	}
	if err != nil || serr != nil { // refused, which is an answer
		return
	}
	if _, err := json.Marshal(res); err != nil {
		t.Errorf("%v of\n%s", err, src)
	}
}
