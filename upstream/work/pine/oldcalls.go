package pine

import (
	"slices"
	"strings"
)

// Calls as versions 1 to 5 write them: a function by its old name, its
// parameters in the old order and by their old names, and what it did when
// told nothing.

// oldOrder are parameters by place where version 5 has them in another
// order, by the function's old name.
var oldOrder = map[string][]string{}

func init() {
	order := "id long qty limit stop oca_name oca_type comment when alert_message"
	for fn, list := range map[string]string{
		"study":           "title shorttitle overlay format precision scale max_bars_back max_lines_count max_labels_count resolution resolution_gaps max_boxes_count",
		"input":           "defval title type minval maxval confirm step options tooltip inline group",
		"plot":            "series title color linewidth style trackprice transp histbase offset join editable show_last display",
		"plotshape":       "series title style location color transp offset text textcolor editable size show_last display",
		"plotchar":        "series title char location color transp offset text textcolor editable size show_last display",
		"plotarrow":       "series title colorup colordown transp offset minheight maxheight editable show_last display",
		"bgcolor":         "color transp offset editable show_last title",
		"fill":            "hline1 hline2 color transp title editable show_last fillgaps",
		"strategy.entry":  order,
		"strategy.order":  order,
		"strategy.exit":   "id from_entry qty qty_percent profit limit loss stop trail_price trail_points trail_offset oca_name comment when alert_message",
		"strategy.close":  "id when comment qty qty_percent alert_message",
		"strategy.cancel": "id when",

		"strategy.close_all":  "when comment alert_message",
		"strategy.cancel_all": "when",
	} {
		oldOrder[fn] = strings.Fields(list)
	}
}

// oldParams are the names of version 5 and later for parameters that had
// another in version 4 or before. There x and y were the first and the
// second of many.
var oldParams = map[string]string{"resolution": "timeframe", "resolution_gaps": "timeframe_gaps", "series": "source",
	"source_a": "source1", "source_b": "source2", "left": "leftbars", "right": "rightbars"}

// transpUnset names the transparency that fills and backgrounds of version
// 4 and before had when none was given, and their color had none.
const transpUnset = "transp unset"

// modern is x as version 6 writes it.
func (c *compiler) modern(x *callX, sc *scope) *callX {
	v := c.mod.version
	if v >= 6 || c.mod.prelude || c.mod.mixed && x.fn != "study" && oldOrder[x.fn] != nil {
		return x
	}
	as := *x
	as.args = slices.Clone(x.args)
	list := oldOrder[x.fn]
	if v == 5 { // it takes when in the place of version 4, or the next one's
		at := slices.Index(list, "when")
		if x.fn != "strategy.close" && x.fn != "strategy.close_all" || len(x.args) <= at || x.args[at].name != "" {
			return x
		}
		if w, err := c.expr(x.args[at].x, sc); err != nil || w.k == kStr {
			return x
		}
	}
	for i := range as.args {
		if as.args[i].name != "" || i >= len(list) {
			break
		}
		as.args[i].name = list[i]
	}
	if v == 5 {
		return &as
	}
	if x.fn == "plot" && len(x.args) > 5 && as.args[5].name == "trackprice" { // told by what it is, a yes or a number
		if _, ok := x.args[5].x.(*numLit); ok {
			as.args[5].name = "transp"
			if len(x.args) > 6 && as.args[6].name == "transp" {
				as.args[6].name = "trackprice"
			}
		}
	}
	switch {
	case x.fn == "color" && v < 4 && len(x.args) == 2:
		as.fn = "color.new"
	case oldFuncs[x.fn] != "":
		as.fn = oldFuncs[x.fn]
	default:
		for _, ns := range []string{"ta.", "math.", "str."} {
			if builtinFuncs[ns+x.fn] != nil || len(preludeFuncs().funcs[ns+x.fn]) > 0 {
				as.fn = ns + x.fn
				break
			}
		}
	}
	if params := paramsOf(as.fn); len(params) > 0 {
		for i, a := range as.args {
			if a.name == "" || slices.Contains(params, a.name) {
				continue
			}
			now := oldParams[a.name]
			switch {
			case a.name == "x":
				now = params[0]
			case a.name == "y" && len(params) > 1:
				now = params[1]
			}
			if now != "" {
				as.args[i].name = now
			}
		}
	}
	has := func(name string) bool {
		return slices.ContainsFunc(as.args, func(a argX) bool { return a.name == name })
	}
	ninety := func() expr { return &numLit{token{kind: tkNum, text: "90", num: 90, start: x.t.start, end: x.t.end}} }
	switch {
	case (x.fn == "fill" || x.fn == "bgcolor") && !has("transp"):
		as.args = append(as.args, argX{transpUnset, ninety(), x.t})
	case x.fn == "security" && v < 3 && !c.mod.mixed && !has("lookahead"):
		as.args = append(as.args, argX{"lookahead", &boolLit{x.t, true}, x.t})
	}
	return &as
}

// rsiOfTwo is rsi(up, down) of version 4 and before, up and down two series
// of the script's own, where later ones only take a length: 100 - 100 / (1 + up / down).
func (c *compiler) rsiOfTwo(x *callX, sc *scope) (out cx, ok bool, err error) {
	if x.fn != "rsi" || c.mod.version >= 5 || c.mod.prelude || len(x.args) != 2 {
		return cx{}, false, nil
	}
	y, err := c.expr(x.args[1].x, sc)
	if err != nil || y.k != kFloat || y.simple || y.konst || y.num == "int" {
		return cx{}, false, err
	}
	num := func(v float64) expr { return &numLit{token{kind: tkNum, num: v, start: x.t.start, end: x.t.end}} }
	do := func(op string, l, r expr) expr { return &binaryX{x.t, op, l, r} }
	out, err = c.expr(do("-", num(100), do("/", num(100), do("+", num(1), do("/", x.args[0].x, x.args[1].x)))), sc)
	return out, true, err
}

// paramsOf are the parameters of a function of the language, nil for one
// that is a form of its own.
func paramsOf(fn string) []string {
	if b := builtinFuncs[fn]; b != nil {
		return b.params
	}
	if p := requestParams[fn]; p != nil {
		return p
	}
	var out []string
	for _, f := range preludeFuncs().funcs[fn] { // the one with most
		if len(f.params) > len(out) {
			out = out[:0]
			for _, p := range f.params {
				out = append(out, p.t.text)
			}
		}
	}
	return out
}
