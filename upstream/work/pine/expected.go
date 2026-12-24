package pine

import (
	"slices"
	"strings"
)

// What a script is told of a name nobody knows and of a call that does not
// fit: which name is like it, which parameters there are, which is missing.

// required are the parameters that have to be given, by function. Those that
// look at their arguments themselves are not here.
var required = map[string][]string{}

func init() {
	for params, fns := range map[string]string{
		"x":        "na float bool color string",
		"source":   "nz fixnan ta.cum ta.max ta.min",
		"number":   "int math.abs math.acos math.asin math.atan math.ceil math.cos math.exp math.floor math.log math.log10 math.round math.round_to_mintick math.sign math.sin math.sqrt math.tan math.todegrees math.toradians",
		"color":    "color.r color.g color.b color.t bgcolor barcolor",
		"message":  "alert log.info log.warning log.error runtime.error",
		"symbol":   "syminfo.prefix syminfo.ticker ticker.heikinashi ticker.standard ticker.renko ticker.linebreak ticker.kagi ticker.pointfigure",
		"tickerid": "ticker.modify",
		"defval":   "input input.int input.float input.bool input.string input.color input.source input.price input.time input.timeframe input.session input.symbol input.text_area input.enum",

		"timeframe":            "timeframe.change time time_close",
		"condition then _else": "iff",
		"base exponent":        "math.pow",
		"color transp":         "color.new",
		"red green blue":       "color.rgb",
		"value bottom_value top_value bottom_color top_color": "color.from_gradient",
		"prefix ticker":        "ticker.new",
		"from_tickerid symbol": "ticker.inherit",

		"x y":                             "label.new",
		"x1 y1 x2 y2":                     "line.new",
		"left top right bottom":           "box.new",
		"position columns rows":           "table.new",
		"points":                          "polyline.new",
		"line1 line2 color":               "linefill.new",
		"table_id column row":             "table.cell",
		"table_id start_column start_row": "table.clear",
		"table_id start_column start_row end_column end_row": "table.merge_cells",
	} {
		for _, fn := range strings.Fields(fns) {
			required[fn] = strings.Fields(params)
		}
	}
}

// needed are the parameters fn cannot do without, of those it takes in this
// call: all there are of what sets something about a drawing.
func needed(fn string, params []string, points bool) []string {
	if list, ok := required[fn]; ok && !points {
		return list
	}
	kind, name, _ := strings.Cut(fn, ".")
	switch {
	case points: // line.new(first_point, second_point, …)
		if kind == objLabel {
			return params[:1]
		}
		return params[:2]
	case objMethods[kind] != nil && name != "new":
		return params
	}
	return nil
}

// complete says which of the needed parameters of fn, at t, a does not have.
func complete(fn string, t token, params []string, a []cx, need []string) error {
	for _, p := range need {
		if i := slices.Index(params, p); i >= 0 && i < len(a) && !given(a[i]) {
			return lacks(t, fn, p)
		}
	}
	return nil
}

func lacks(t token, fn, param string) error {
	return errAt(t, "%s 少了参数 %s", fn, strings.Trim(param, "_?…"))
}

// oldOnly are parameters of versions before 6, which nobody is told of.
var oldOnly = []string{"when", "long", "transp", "type", "hline1", "hline2"}

// names are those of f's parameters.
func (f *funcS) names() []string {
	out := make([]string, len(f.params))
	for i, p := range f.params {
		out[i] = p.t.text
	}
	return out
}

// noParam is what is wrong with an argument named name, at t, that fn has
// no parameter for: the one that is like it, or those there are.
func noParam(t token, fn, name string, params []string) *Error {
	var list []string
	for _, p := range params {
		if p = strings.TrimRight(p, "?…"); builtinFuncs[fn] == nil || !slices.Contains(oldOnly, p) {
			list = append(list, p)
		}
	}
	like := alike(name, list)
	if like == "" && len(name) > 2 { // len for length
		if i := slices.IndexFunc(list, func(p string) bool { return strings.HasPrefix(p, name) || strings.HasPrefix(name, p) }); i >= 0 {
			like = list[i]
		}
	}
	switch {
	case like != "":
		return errAt(t, "%s 没有叫 %s 的参数，是不是 %s？", fn, name, like)
	case len(list) == 0:
		return errAt(t, "%s 没有参数", fn)
	case len(list) > 14:
		return errAt(t, "%s 没有叫 %s 的参数", fn, name)
	}
	return errAt(t, "%s 没有叫 %s 的参数，它有 %s", fn, name, strings.Join(list, ", "))
}

// tooMany is what is wrong with an argument, at t, past the last of params.
func tooMany(t token, fn string, params []string) *Error {
	switch n := len(params); n {
	case 0:
		return errAt(t, "%s 没有参数", fn)
	case 1:
		return errAt(t, "%s 只有一个参数", fn)
	default:
		return errAt(t, "%s 最多 %d 个参数", fn, n)
	}
}

// samples are constants that go into the parameters of enumParams.
var samples = map[string]string{"plot": "plot.style_line", "plotshape": "shape.circle", "hline": "hline.style_solid", "label": "label.style_label_down",
	"size": "size.small", "text_size": "size.small", "location": "location.abovebar", "extend": "extend.right", "xloc": "xloc.bar_time", "yloc": "yloc.abovebar",
	"textalign": "text.align_left", "text_halign": "text.align_left", "text_valign": "text.align_top", "position": "position.top_right"}

// noEnum is what is wrong with v for the parameter param of fn, which takes
// one of enums, when it is the text of none.
func noEnum(fn, param string, v cx) error {
	if !enumParams[param] || v.k != kStr || !v.konst || v.ks == "" || v.ks == naStr {
		return nil
	}
	if _, ok := enumCodes[v.ks]; ok {
		return nil
	}
	of, _, _ := strings.Cut(fn, ".")
	like := samples[param]
	if like == "" {
		like = orElse(samples[of], "line.style_solid")
	}
	return errAt(v.tok, "%s 的参数 %s 不能是 \"%s\"，要写常量，如 %s", fn, param, v.ks, like)
}

// alike is the one of names that name is most like, "" when none is. Names of
// a namespace are looked for in it: ta.sma for ta.smma.
func alike(name string, names []string) string {
	ns, tail := name[:strings.LastIndexByte(name, '.')+1], name[strings.LastIndexByte(name, '.')+1:]
	if !slices.ContainsFunc(names, func(n string) bool { return strings.HasPrefix(n, ns) }) {
		ns, tail = "", name
	}
	best, most := "", len(tail)/3+1
	for _, n := range names {
		rest, ok := strings.CutPrefix(n, ns)
		if !ok || n == name || rest == "" {
			continue
		}
		if d := typos(tail, rest, most); d < most {
			best, most = n, d
		}
	}
	return best
}

// typos is how many letters to put in, take out, change or swap with the
// next make b of a, or most when there are as many or more.
func typos(a, b string, most int) int {
	if len(a)-len(b) >= most || len(b)-len(a) >= most || len(a) > 60 {
		return most
	}
	a, b = strings.ToLower(a), strings.ToLower(b)
	before, last, now := make([]int, len(b)+1), make([]int, len(b)+1), make([]int, len(b)+1)
	for j := range last {
		last[j] = j
	}
	for i := 1; i <= len(a); i++ {
		now[0] = i
		for j := 1; j <= len(b); j++ {
			change := 1
			if a[i-1] == b[j-1] {
				change = 0
			}
			now[j] = min(last[j]+1, now[j-1]+1, last[j-1]+change)
			if i > 1 && j > 1 && a[i-1] == b[j-2] && a[i-2] == b[j-1] {
				now[j] = min(now[j], before[j-2]+1)
			}
		}
		before, last, now = last, now, before
	}
	return min(last[len(b)], most)
}

// noName is what is wrong with t, the name of no variable that can be used
// in sc.
func (c *compiler) noName(t token, sc *scope) *Error {
	var names []string
	for s := sc; s != nil; s = s.parent {
		for n, v := range s.vars {
			if !v.bad {
				names = append(names, n)
			}
		}
	}
	slices.Sort(names)
	if like := alike(t.text, append(names, Variables()...)); like != "" {
		return errAt(t, "不认识 %s，是不是 %s？", t.text, like)
	}
	return errAt(t, "不认识 %s", t.text)
}

// noFunc is what is wrong with t, the name of no function.
func (c *compiler) noFunc(t token, fn string) *Error {
	if strings.HasPrefix(fn, "tile.") {
		return errAt(t, "Chartwick 还没有磁贴（tile.*）；表格可以用 table.new 画在图上")
	}
	var names []string
	for n := range c.mod.funcs {
		names = append(names, n)
	}
	slices.Sort(names)
	for _, n := range Names() {
		if f, ok := strings.CutSuffix(n, "("); ok {
			names = append(names, f)
		}
	}
	like := alike(fn, names)
	for _, ns := range []string{"ta.", "math.", "str.", "request."} { // sma of version 4
		if slices.Contains(names, ns+fn) {
			like = ns + fn
		}
	}
	if now := oldFuncs[fn]; now != "" {
		like = now
	}
	if like != "" {
		return errAt(t, "Chartwick 不认识函数 %s，是不是 %s？", fn, like)
	}
	return errAt(t, "Chartwick 不认识函数 %s", fn)
}
