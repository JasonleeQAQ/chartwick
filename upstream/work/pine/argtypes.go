package pine

import (
	"cmp"
	"slices"
	"strings"

	"candle/lang"
)

// What the arguments of built-in functions have to be. An argument is refused
// where its type is certain and cannot be meant: a text for a number, an array
// for a colour. A bool passes as a number and a number as a bool, which is
// more than the language allows.

type argKind byte

// otherNames are second names of parameters: what the documentation calls
// them in some functions, and the engine in all.
var otherNames = map[string]string{"id1": "id", "angle": "number", "radians": "number", "degrees": "number", "x": "number", "max": "maximum"}

const (
	argAny    argKind = iota
	argNumber         // or a bool
	argText
	argColor
	argSize // a number or a text
	argObject
)

// paramKinds are those of the parameters that mean the same in every function.
var paramKinds = kindsOf(map[argKind]string{
	argNumber: `active adxSmoothing anchor atrPeriod backtest_fill_limits_assumption bars_back base begin_pos biased blue border_width bottom bottom_value
		calc_bars_count calc_on_every_history_tick calc_on_every_tick calc_on_order_fills closed column column1 column2 columns commission_value condition confirm contracts count curved day
		default_qty_value developing diLength disable_alert display editable end_column end_pos end_row exponent factor fastlen fill_orders_on_standard_ohlc
		fill_price fillgaps floor force_overlay frame_width freq from_column from_row gaps green handle_na height histbase hour ignore_invalid_currency
		ignore_invalid_symbol ignore_invalid_timeframe imbalance_percent immediately inc index index_from index_to initial_capital join left leftbars
		length limit line_width linewidth long_length lookahead loss low high open close margin_long margin_short max maxheight maximum min minheight minute month
		mult nth num number number0 number1 number_of_lines occurrence offset order percentage power precision price process_orders_on_close profit pyramiding
		qty qty_percent red repeat request_wicks reversal right rightbars risk_free_rate row row1 row2 rows second seconds seed series short_length
		show_last sigma siglen slippage slowlen source source1 source2 start start_column start_row stdev_mult stop text_formatting ticks_per_row time
		timeframe_bars_back to_column to_row top top_value trackprice trade_num trail_offset trail_points trail_price transp useTrueRange
		use_bar_magnifier va_percent when width x x1 x2 y y1 y2 year`,
	argText: `alert_loss alert_message alert_profit alert_trailing char comment comment_loss comment_profit comment_trailing country_code financial_id
		formatString from from_entry from_tickerid group inline message oca_name period prefix regex separator shorttitle str string symbol
		target text text_font_family ticker tickerid timeframe timezone title to tooltip`,
	argColor: `bgcolor border_color bordercolor bottom_color color colordown colorup fill_color frame_color line_color text_color textcolor top_color wickcolor`,
	argSize:  `extend linestyle location oca_type position session size style text_halign text_size text_valign text_wrap textalign xloc yloc`,
})

// argKinds are those of a function that differ, by "function.parameter".
var argKinds = kindsOf(map[argKind]string{
	argAny: `bool.x color.x fixnan.source input.source.defval iff.condition max_bars_back.num na.x nz.source request.seed.source str.tostring.x string.x
		ta.barssince.condition ta.change.source ta.valuewhen.condition ta.valuewhen.source ticker.modify.session ticker.new.session time.session time.timezone
		time_close.session time_close.timezone fill.color`,
	argNumber: `color.from_gradient.value input.float.defval input.int.defval input.price.defval input.time.defval strategy.convert_to_account.value
		strategy.convert_to_symbol.value tile.chart.plot.set_y.position tile.chart.plot.style tile.chart.plot.linestyle`,
	argText: `input.session.defval input.symbol.defval input.text_area.defval input.timeframe.defval str.contains.source str.endswith.source str.lower.source
		str.match.source str.pos.source str.repeat.source str.replace.replacement str.replace.source str.replace_all.replacement str.replace_all.source
		str.startswith.source str.substring.source str.trim.source str.upper.source strategy.cancel.id strategy.close.id strategy.entry.id strategy.exit.id
		strategy.order.id tile.chart.plot.plot_id ticker.kagi.style ticker.pointfigure.source ticker.pointfigure.style ticker.renko.source ticker.renko.style`,
	argColor: `input.color.defval tile.chart.plot.color tile.chart.plot.set_y.color`,
	argSize:  `strategy.risk.allow_entry_in.value tile.table.cell.text`,
})

func kindsOf(names map[argKind]string) map[string]argKind {
	out := map[string]argKind{}
	for k, list := range names {
		for _, n := range strings.Fields(list) {
			out[n] = k
		}
	}
	return out
}

// kindOf is what fn takes for param; of is the kind of drawing where it takes one.
func kindOf(fn, param string) (k argKind, of string) {
	if k, ok := argKinds[fn+"."+param]; ok {
		return k, ""
	}
	switch param {
	case "tile_id":
		return argObject, objTileTable
	case "id":
		if kind, name, ok := tileFunc(fn); ok && name != "" {
			return argObject, kind
		}
		if i := strings.IndexByte(fn, '.'); i > 0 && objMethods[fn[:i]] != nil {
			return argObject, fn[:i]
		}
		return argAny, ""
	case "table_id":
		return argObject, objTable
	case "line1", "line2":
		return argObject, objLine
	case "point", "first_point", "second_point", "top_left", "bottom_right":
		return argObject, objPoint
	}
	return paramKinds[param], ""
}

// is whether v can be of kind k.
func (v cx) is(k argKind, of string) bool {
	if k == argAny || !given(v) || isNaX(v) || v.k != kFloat && v.k != kStr || v.mixed {
		return true
	}
	if v.k == kStr {
		return k == argText || k == argSize
	}
	num := cmp.Or(v.num, v.lit)
	if k == argObject {
		return !v.held() && num == "" && (v.obj == "" || v.obj == of)
	}
	if v.held() || v.obj != "" {
		return false
	}
	switch k {
	case argNumber, argSize:
		return num != "color"
	case argText:
		return num == "" || num == "string"
	case argColor:
		return num == "" || num == "color"
	}
	return true
}

// check is v as fn has it for param. Where it is of a kind that cannot be
// meant the script is warned and does what it can with it: the call may
// never be reached. Text that is read as a number then stops it.
func (c *compiler) check(fn, param string, v cx) cx {
	param = strings.TrimSuffix(param, "…")
	k, of := kindOf(fn, param)
	if v.is(k, of) {
		return v
	}
	var e *Error
	switch k {
	case argNumber:
		e = errAt(v.tok, "%s 的参数 %s 要是数值", fn, param)
	case argText:
		e = errAt(v.tok, "%s 的参数 %s 要是文字", fn, param)
	case argColor:
		e = errAt(v.tok, "%s 的参数 %s 要是颜色", fn, param)
	case argObject:
		e = errAt(v.tok, "%s 的参数 %s 要是 %s", fn, param, of)
	default:
		e = errAt(v.tok, "%s 的参数 %s 要是数值或文字", fn, param)
	}
	at := v.tok.start
	if at >= preludeBase {
		at = c.preludeAt.start
		e.Start, e.End = at, c.preludeAt.end
	}
	if !slices.ContainsFunc(c.s.Warnings, func(w *Error) bool { return w.Start == e.Start && w.Msg == e.Msg }) {
		c.warned(e)
	}
	if v.f == nil {
		v.f = func(m *Machine) float64 {
			m.at = int32(at)
			panic(m.fault(lang.Words{Shown: e.Msg, Zh: e.Zh}))
		}
	}
	return v
}
