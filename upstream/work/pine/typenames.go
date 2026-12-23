package pine

import "strings"

// The types of what the built-in variables and functions give, as far as
// they matter: a function of the script's own may ask for one, and a bool is
// written true or false.

var numTypes = map[string]string{}

func init() {
	for typ, names := range map[string]string{
		"int": `bar_index last_bar_index time time_close time_tradingday last_bar_time timenow year month dayofmonth dayofweek hour minute second weekofyear
			timeframe.multiplier syminfo.employees syminfo.shareholders syminfo.expiration_date strategy.opentrades strategy.closedtrades strategy.wintrades
			strategy.losstrades strategy.eventrades strategy.closedtrades.first_index chart.left_visible_bar_time chart.right_visible_bar_time
			syminfo.recommendations_buy syminfo.recommendations_buy_strong syminfo.recommendations_date syminfo.recommendations_hold
			syminfo.recommendations_sell syminfo.recommendations_sell_strong syminfo.recommendations_total syminfo.target_price_date syminfo.target_price_estimates
			dayofweek.sunday dayofweek.monday dayofweek.tuesday dayofweek.wednesday dayofweek.thursday dayofweek.friday dayofweek.saturday
			int math.floor math.ceil math.sign ta.barssince ta.highestbars ta.lowestbars timestamp timeframe.in_seconds
			strategy.closedtrades.entry_bar_index strategy.closedtrades.entry_time strategy.closedtrades.exit_bar_index strategy.closedtrades.exit_time
			strategy.opentrades.entry_bar_index strategy.opentrades.entry_time input.int input.time label.get_x line.get_x1 line.get_x2 box.get_left box.get_right`,
		"bool": `barstate.isfirst barstate.islast barstate.isnew barstate.isconfirmed barstate.isrealtime barstate.ishistory barstate.islastconfirmedhistory
			session.isfirstbar session.isfirstbar_regular session.islastbar session.islastbar_regular session.ismarket session.ispremarket session.ispostmarket
			timeframe.isintraday timeframe.isdaily timeframe.isweekly timeframe.ismonthly timeframe.isdwm timeframe.isminutes timeframe.isseconds timeframe.isticks
			chart.is_heikinashi chart.is_kagi chart.is_linebreak chart.is_pnf chart.is_range chart.is_renko chart.is_standard
			na bool ta.cross ta.crossover ta.crossunder ta.rising ta.falling timeframe.change input.bool`,
		"color": `chart.bg_color chart.fg_color color color.new color.rgb color.from_gradient input.color`,
		"float": `open high low close volume hl2 hlc3 ohlc4 hlcc4 ask bid float math.pi math.e math.phi math.rphi syminfo.mintick syminfo.pointvalue syminfo.mincontract
			input.float input.price input.source str.tonumber math.sqrt math.exp math.log math.log10 math.sin math.cos math.tan math.asin math.acos math.atan
			math.pow math.avg math.random math.round_to_mintick math.todegrees math.toradians request.currency_rate color.r color.g color.b color.t`,
	} {
		for _, n := range strings.Fields(names) {
			numTypes[n] = typ
		}
	}
}

// likeArgs are the functions that give a value of the type they are given.
var likeArgs = map[string]bool{"nz": true, "fixnan": true, "math.abs": true, "math.max": true, "math.min": true, "math.sum": true, "iff": true,
	"ta.valuewhen": true, "ta.max": true, "ta.min": true, "ta.change": true, "ta.cum": true, "ta.mode": true, "ta.range": true, "ta.highest": true, "ta.lowest": true}

// builtinTyped is v, the built-in variable name, with its type.
func builtinTyped(name string, v cx) cx {
	if v.k == kFloat && v.ref == (ref{}) {
		if v.num = numTypes[name]; v.num == "" && (strings.HasPrefix(name, "ta.") || strings.HasPrefix(name, "strategy.")) {
			v.num = "float"
		}
	}
	return v
}

// callType is the type of what the built-in function fn gives for args.
func callType(fn string, args []cx) string {
	switch {
	case fn == "input" && len(args) > 0:
		return args[0].num
	case fn == "math.round":
		if len(args) > 1 && given(args[1]) {
			return "float"
		}
		return "int"
	case likeArgs[fn]:
		skip := 0
		if fn == "iff" || fn == "ta.valuewhen" {
			skip = 1
		}
		var of cx
		for i, a := range args[min(skip, len(args)):] {
			if a.k != kFloat || isNaX(a) || i > 0 && (strings.HasPrefix(fn, "ta.") || fn == "math.sum") {
				continue
			}
			if of.f == nil {
				of = a
			} else {
				of.ref = join(of, a)
			}
		}
		if t := of.num; fn != "ta.change" || t != "bool" {
			return t
		}
		return "bool"
	}
	if t := numTypes[fn]; t != "" {
		return t
	}
	if strings.HasPrefix(fn, "ta.") || strings.HasPrefix(fn, "strategy.") {
		return "float"
	}
	return numTypes[strings.TrimPrefix(fn, "input.")]
}
