package pine

// The names versions 1 to 4 have for what later ones call otherwise.

// oldVars are variables and constants by their old names, those of version
// 4 and before; bare colors and styles are of version 3 and before.
var oldVars = map[string]string{
	"n": "bar_index", "tickerid": "syminfo.tickerid", "ticker": "syminfo.ticker", "period": "timeframe.period", "interval": "timeframe.multiplier",
	"isintraday": "timeframe.isintraday", "isdaily": "timeframe.isdaily", "isweekly": "timeframe.isweekly", "ismonthly": "timeframe.ismonthly", "isdwm": "timeframe.isdwm",
	"line": "plot.style_line", "linebr": "plot.style_linebr", "stepline": "plot.style_stepline", "histogram": "plot.style_histogram", "columns": "plot.style_columns",
	"circles": "plot.style_circles", "cross": "plot.style_cross", "area": "plot.style_area", "areabr": "plot.style_areabr",
	"solid": "hline.style_solid", "dashed": "hline.style_dashed", "dotted": "hline.style_dotted",
	"integer": "input.integer", "float": "input.float", "bool": "input.bool", "source": "input.source", "string": "input.string", "symbol": "input.symbol", "resolution": "input.resolution", "session": "input.session",
	"sunday": "dayofweek.sunday", "monday": "dayofweek.monday", "tuesday": "dayofweek.tuesday", "wednesday": "dayofweek.wednesday", "thursday": "dayofweek.thursday", "friday": "dayofweek.friday", "saturday": "dayofweek.saturday",
}

// oldFuncs are functions by their names in version 4 and before, but those
// that only got a namespace: sma is ta.sma.
var oldFuncs = map[string]string{
	"study": "indicator", "security": "request.security", "financial": "request.financial", "dividends": "request.dividends", "splits": "request.splits",
	"earnings": "request.earnings", "quandl": "request.quandl", "heikinashi": "ticker.heikinashi", "renko": "ticker.renko", "linebreak": "ticker.linebreak",
	"kagi": "ticker.kagi", "pointfigure": "ticker.pointfigure", "tickerid": "ticker.new",
	"max": "math.max", "min": "math.min", // ta has a max and a min too, of all bars so far
}

// oldName is what the variable name is called now, "" when it had no other
// name in the version being compiled.
func (c *compiler) oldName(name string) string {
	if c.mod.version >= 5 {
		return ""
	}
	if _, ok := builtinVars["ta."+name]; ok {
		return "ta." + name
	}
	switch name {
	case "label.style_labelup":
		return "label.style_label_up"
	case "label.style_labeldown":
		return "label.style_label_down"
	}
	if c.mod.version >= 4 {
		return ""
	}
	if _, ok := colors[name]; ok {
		return "color." + name
	}
	return oldVars[name]
}

// offsetFn is offset(source, n) of version 4: source[n].
var offsetFn = &bfn{params: []string{"source", "offset"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
	if err := need(x, a, []string{"source", "offset"}, "source", "offset"); err != nil {
		return cx{}, err
	}
	rec, b := c.record(a[0])
	return numX(func(m *Machine) float64 {
		rec(m)
		return past(m, b, length(a[1].f(m)))
	}), nil
}}

// ownPast makes the variables of a script of version 1 or 2 that stand for
// their own past, x = nz(x[1]) + 1, or are used above their definition,
// such as version 3 has them: x = na before the first use, and
// x := nz(x[1]) + 1.
func (mod *module) ownPast(body []stmt) []stmt {
	at := map[string]int{} // the statement that defines a name
	for i, st := range body {
		if d, ok := st.(*declS); ok && d.mode == "" && builtinVars[d.name] == nil && oldVars[d.name] == "" {
			if _, twice := at[d.name]; !twice {
				at[d.name] = i
			}
		}
	}
	first := map[int][]*declS{} // those to be defined before a statement
	early := map[string]bool{}
	for i, st := range body {
		if _, ok := st.(*funcS); ok { // has names of its own
			continue
		}
		visit(st, func(node any) { // a function's name, sma in sma = sma(close, 5), is none
			n, ok := node.(*nameRef)
			if !ok || early[n.t.text] {
				return
			}
			if j, ok := at[n.t.text]; ok && i <= j {
				early[n.t.text] = true
				first[i] = append(first[i], body[j].(*declS))
			}
		})
	}
	var out []stmt
	for i, st := range body {
		for _, d := range first[i] {
			mod.reassigned(d.name)
			mod.assigned[d.name] = true
			out = append(out, &declS{t: d.t, typ: d.typ, name: d.name, x: &naLit{d.t}})
		}
		if d, ok := st.(*declS); ok && early[d.name] && at[d.name] == i {
			st = &assignS{t: d.t, name: d.name, op: ":=", x: d.x}
		}
		out = append(out, st)
	}
	return out
}
