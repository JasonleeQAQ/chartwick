package pine

import (
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"candle/lang"
)

// The declarations: indicator, the inputs, and what a script draws.

func konstStr(a cx, def string) (string, bool) {
	if !given(a) {
		return def, true
	}
	if a.k == kStr && a.konst {
		return shown(a.ks), true
	}
	return "", false
}

func konstNum(a cx, def float64) (float64, bool) {
	if !given(a) {
		return def, true
	}
	if a.k == kFloat && a.konst {
		return a.kv, true
	}
	return 0, false
}

// drawArgs reads the display and show_last arguments of the item key
// ("plot:0"): hidden when display is fixed and leaves out the pane, and
// atStart, which the item calls on the first bar to put key in m.Display
// with where the inputs show it (display = show ? display.all :
// display.none), and in m.ShowLast with the newest bars it is drawn on.
func drawArgs(key string, disp, last cx) (hidden bool, atStart func(m *Machine)) {
	mask := func(*Machine) int { return displayAll }
	if v, ok := konstNum(disp, displayAll); ok {
		hidden = int(v)&DisplayPane == 0
		mask = func(*Machine) int { return int(v) }
	} else if disp.k == kFloat && disp.f != nil {
		mask = func(m *Machine) int { return int(disp.f(m)) }
	}
	bars := func(*Machine) float64 { return nan }
	if given(last) && last.k == kFloat && last.f != nil {
		bars = last.f
	}
	return hidden, func(m *Machine) {
		d := mask(m)
		setKey(&m.Display, key, d, d&displayAll != displayAll)
		n := bars(m)
		setKey(&m.ShowLast, key, int(n), n >= 1)
	}
}

// setKey puts key in keys with v, or takes it out when not on.
func setKey[V any](keys *map[string]V, key string, v V, on bool) {
	switch {
	case !on:
		delete(*keys, key)
	case *keys == nil:
		*keys = map[string]V{key: v}
	default:
		(*keys)[key] = v
	}
}

var indicatorParams = []string{"title", "shorttitle", "overlay", "format", "precision", "scale", "max_bars_back", "timeframe", "timeframe_gaps", "explicit_plot_zorder",
	"max_lines_count", "max_labels_count", "max_boxes_count", "calc_bars_count", "max_polylines_count", "dynamic_requests", "behind_chart"}

func compileIndicator(c *compiler, a []cx, x *callX) (cx, error) {
	s := c.s
	if s.declared {
		return cx{}, errAt(x.t, "indicator 只能写一次")
	}
	o := objArgs{indicatorParams, a}
	title, ok := konstStr(a[0], "")
	if !ok || title == "" {
		return cx{}, errAt(x.t, "indicator 的第一个参数要是指标名字，如 indicator(\"我的指标\")")
	}
	short, _ := konstStr(a[1], "")
	overlay, ok := konstNum(a[2], 0)
	if !ok {
		return cx{}, errAt(a[2].tok, "overlay 要写 true 或 false")
	}
	s.look(o)
	s.Timeframe, s.HasTimeframe = konstStr(o.get("timeframe"), "")
	s.HasTimeframe = s.HasTimeframe && given(o.get("timeframe"))
	if v, ok := konstNum(o.get("timeframe_gaps"), 1); ok {
		s.TimeframeGaps = truth(v)
	}
	s.Title, s.Short, s.Overlay, s.declared = title, short, truth(overlay), true
	return cx{k: kVoid}, nil
}

// look reads the arguments indicator and strategy have alike.
func (s *Script) look(o objArgs) {
	if f, ok := konstStr(o.get("format"), "inherit"); ok {
		s.Format = f
		if f == "mintick" {
			s.Format = "price"
		}
	}
	if p, ok := konstNum(o.get("precision"), -1); ok && p >= 0 {
		s.Precision = min(int(p), 10)
	}
	for p, most := range map[string]*int{"max_labels_count": &s.MaxLabels, "max_lines_count": &s.MaxLines, "max_boxes_count": &s.MaxBoxes, "max_polylines_count": &s.MaxPolylines} {
		limit := maxObjects
		if p == "max_polylines_count" {
			limit = maxPolylines
		}
		if n, ok := konstNum(o.get(p), defaultObjects); ok && !math.IsNaN(n) {
			*most = min(max(int(n), 1), limit)
		}
	}
	s.Scale, _ = konstStr(o.get("scale"), "")
	if v, ok := konstNum(o.get("behind_chart"), 1); ok {
		s.AboveChart = !truth(v)
	}
	if v, ok := konstNum(o.get("explicit_plot_zorder"), 0); ok {
		s.ExplicitOrder = truth(v)
	}
}

func compileLibrary(c *compiler, a []cx, x *callX) (cx, error) {
	s := c.s
	if s.declared {
		return cx{}, errAt(x.t, "indicator 只能写一次")
	}
	title, ok := konstStr(a[0], "")
	if !ok || title == "" {
		return cx{}, errAt(x.t, "library 的第一个参数要是库的名字，如 library(\"我的库\")")
	}
	overlay, _ := konstNum(a[1], 0)
	s.Title, s.Overlay, s.IsLibrary, s.declared = title, truth(overlay), true, true
	return cx{k: kVoid}, nil
}

// inputFn is input.int, input.float and the others; kind "" is input(),
// which takes its kind from its default.
func inputFn(kind string) *bfn {
	params := []string{"defval", "title", "minval", "maxval", "step", "tooltip", "inline", "group", "confirm", "display", "active", "options", "type"}
	switch kind {
	case "":
		params = []string{"defval", "title", "tooltip", "inline", "group", "display", "active", "type", "minval", "maxval", "step", "options", "confirm"}
	case "bool", "color", "source", "price", "time", "symbol", "text_area":
		params = []string{"defval", "title", "tooltip", "inline", "group", "confirm", "display", "active"}
	case "string", "timeframe", "session", "enum":
		params = []string{"defval", "title", "options", "tooltip", "inline", "group", "confirm", "display", "active"}
	}
	return &bfn{params: params, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		return c.input(kind, objArgs{params, a}, x)
	}}
}

// inputParams are the parameters of input.int and input.float when their
// options come before the limits, the other of their two forms.
var inputParams = []string{"defval", "title", "options", "tooltip", "inline", "group", "confirm", "display", "active"}

func (c *compiler) input(kind string, o objArgs, x *callX) (cx, error) {
	get := o.get
	def := get("defval")
	if !given(def) {
		return cx{}, errAt(x.t, "%s 少了默认值", x.fn)
	}
	k := kind
	if t := get("type"); given(t) && t.k == kStr { // version 4's input(…, type = input.integer)
		k = map[string]string{"integer": "int", "float": "float", "bool": "bool", "source": "source", "string": "string", "color": "color",
			"resolution": "timeframe", "session": "session", "symbol": "symbol", "time": "time"}[t.ks]
	}
	if k == "" {
		switch {
		case def.source != "":
			k = "source"
		case def.isEnum():
			k = "enum"
		case def.konst && (def.lit == "bool" || def.lit == "color"): // input(true), input(#089981), input(GREEN)
			k = def.lit
		case def.k == kStr:
			k = "string"
		case def.k == kFloat && def.konst && def.kv == math.Trunc(def.kv) && def.num != "float" && !strings.Contains(def.tok.text, "."):
			k = "int"
		default:
			k = "float"
		}
	}
	in := Input{Kind: k, Type: k, Min: nan, Max: nan, Step: nan}
	title, ok := konstStr(get("title"), c.hint)
	if !ok {
		return cx{}, errAt(get("title").tok, "输入的标题要是固定的文字")
	}
	in.Group, _ = konstStr(get("group"), "")
	in.Inline, _ = konstStr(get("inline"), "")
	if title == "" && in.Inline == "" { // one on a line of others goes by theirs
		title = lang.F("参数 %d", len(c.s.Inputs)+1)
	}
	in.Title = title
	in.Tooltip, _ = konstStr(get("tooltip"), "")
	if d, ok := konstNum(get("display"), displayAll); ok {
		in.Quiet = int(d)&DisplayStatusLine == 0
	}
	if v, ok := konstNum(get("confirm"), 0); ok {
		in.Confirm = truth(v)
	}
	for _, f := range []struct {
		n string
		v *float64
	}{{"minval", &in.Min}, {"maxval", &in.Max}, {"step", &in.Step}} {
		if v := get(f.n); given(v) {
			if !v.konst || v.k != kFloat {
				return cx{}, errAt(v.tok, "%s 要是固定的数", f.n)
			}
			*f.v = v.kv
		}
	}
	add := func() int {
		j := c.addInput(in, x.t)
		if v := get("active"); given(v) && v.k == kFloat && c.from == nil { // greyed out where another setting says
			in := &c.s.Inputs[j]
			if v.konst {
				in.Inactive = !truth(v.kv)
			} else {
				c.s.actives = append(c.s.actives, activeInput{j, v.f})
			}
		}
		return j
	}
	pickOf := func(opts []string, i int) cx {
		in.Kind, in.Options, in.Def = k, opts, float64(max(i, 0))
		j := add()
		return cx{k: kStr, simple: true, s: func(m *Machine) string { return opts[m.option(j, len(opts))] }}
	}
	switch k {
	case "source":
		src := def.source
		if src == "" {
			if def.f == nil || def.k != kFloat || def.konst {
				return cx{}, errAt(def.tok, "源的默认值要是 close、open、hl2 这类")
			}
			return def, nil // a series of the script's own: nothing to pick from
		}
		in.Def = float64(max(indexOf(Sources, src), 0))
		j := add()
		v := numX(func(m *Machine) float64 { return m.inputSource(j, m.i) })
		v.hist = func(m *Machine, k int) float64 {
			if k > m.i {
				return nan
			}
			return m.inputSource(j, m.i-k)
		}
		v.hasInputSrc, v.inputSrc = true, j
		return v, nil
	case "enum":
		e := c.enums[def.obj]
		if e == nil || !def.konst {
			return cx{}, errAt(def.tok, "input.enum 的默认值要是枚举的一个成员")
		}
		members := make([]int, len(e.fields))
		for i := range members {
			members[i] = i
		}
		if given(get("options")) {
			vs, err := c.optionList(x)
			if err != nil {
				return cx{}, err
			}
			members = members[:0]
			for _, v := range vs {
				if v.obj != def.obj || !v.konst {
					return cx{}, errAt(v.tok, "options 里要是同一个枚举的成员")
				}
				members = append(members, int(v.kv))
			}
		}
		in.Kind = "string"
		for i, f := range members {
			in.Options = append(in.Options, e.title(float64(f)))
			if float64(f) == def.kv {
				in.Def = float64(i)
			}
		}
		j := add()
		v := numX(func(m *Machine) float64 { return float64(members[m.option(j, len(members))]) })
		v.simple, v.ref = true, def.ref
		return v, nil
	case "timeframe", "string", "session", "symbol", "text_area":
		if !def.konst || def.k != kStr {
			return cx{}, errAt(def.tok, "文字输入的默认值要是固定的文字")
		}
		if given(get("options")) {
			opts, err := c.options(x)
			if err != nil {
				return cx{}, err
			}
			return pickOf(opts, indexOf(opts, def.ks)), nil
		}
		if k == "timeframe" {
			opts := []string{"", "1", "3", "5", "15", "30", "45", "60", "120", "180", "240", "360", "720", "D", "2D", "3D", "W", "M"}
			if indexOf(opts, def.ks) < 0 {
				opts = append(opts, def.ks)
			}
			return pickOf(opts, indexOf(opts, def.ks)), nil
		}
		in.Kind, in.Fixed = "string", shown(def.ks)
		j, text := add(), in.Fixed
		return cx{k: kStr, simple: true, s: func(m *Machine) string {
			if t, ok := m.root().env.InputText[j]; ok {
				return t
			}
			return text
		}}, nil
	case "price":
		in.Kind = "float"
	case "time":
		in.Kind = "int"
	}
	if !def.konst || def.k != kFloat {
		if k == "time" && def.k == kFloat { // timestamp() of the exchange's own time
			return def, nil
		}
		return cx{}, errAt(def.tok, "输入的默认值要是固定的数")
	}
	in.Def = def.kv
	if given(get("options")) {
		vs, err := c.optionList(x)
		if err != nil {
			return cx{}, err
		}
		for _, v := range vs {
			if !v.konst || v.k != kFloat {
				return cx{}, errAt(v.tok, "options 里要是固定的数")
			}
			in.NumOptions = append(in.NumOptions, v.kv)
		}
	}
	j := add()
	v := inReg(c.inputReg(j))
	v.simple = true
	v.num = map[string]string{"int": "int", "time": "int", "bool": "bool", "color": "color"}[k]
	if v.num == "" {
		v.num = "float"
	}
	return v, nil
}

// option is the place input j has among its n options.
func (m *Machine) option(j, n int) int { return min(max(int(m.inputs[j]), 0), n-1) }

// activeInput is an input greyed out in the settings where when does not hold.
type activeInput struct {
	input int
	when  func(m *Machine) float64
}

func sourceIdx(v float64) int { return min(max(int(v), 0), len(Sources)-1) }

func indexOf(xs []string, s string) int {
	for i, x := range xs {
		if x == s {
			return i
		}
	}
	return -1
}

// addInput adds in, asked for at the place t, and gives its place. One in
// a request's expression is of the script around, which may have it already.
func (c *compiler) addInput(in Input, t token) int {
	for ; c.from != nil; c = c.from {
		if j, ok := c.from.inputAt[t.start]; ok {
			return j
		}
	}
	c.s.Inputs = append(c.s.Inputs, in)
	if c.inputAt == nil {
		c.inputAt = map[int]int{}
	}
	c.inputAt[t.start] = len(c.s.Inputs) - 1
	return len(c.s.Inputs) - 1
}

// optionList reads options = [a, b], which the parser left as a tuple: each
// a literal, or a global holding one, as PRESENT = 'Present'.
func (c *compiler) optionList(x *callX) ([]cx, error) {
	for _, a := range x.args {
		tu, ok := a.x.(*tupleX)
		if !ok {
			continue
		}
		var out []cx
		for _, e := range tu.xs {
			v, err := c.expr(e, c.glob(c.mod))
			if err != nil {
				return nil, err
			}
			v.tok = e.at()
			out = append(out, v)
		}
		if len(out) > 0 {
			return out, nil
		}
	}
	return nil, errAt(x.t, "options 要写成 options = [\"A\", \"B\"]")
}

func (c *compiler) options(x *callX) ([]string, error) {
	vs, err := c.optionList(x)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, v := range vs {
		if v.k != kStr || !v.konst {
			return nil, errAt(v.tok, "options 里要是固定的文字")
		}
		out = append(out, v.ks)
	}
	return out, nil
}

const defaultPlotColor = 0x2962ffff

// foldTransp puts version 4's transp, 0 opaque to 100 clear, in the colors
// of params: bgcolor(color.red, transp = 90). With unset only in those that
// are opaque.
func foldTransp(params []string, out []cx, tr cx, unset bool) {
	if !given(tr) || tr.k != kFloat {
		return
	}
	for j, p := range params {
		if p != "color" && p != "colorup" && p != "colordown" || !given(out[j]) || out[j].k != kFloat {
			continue
		}
		col := out[j]
		set := func(m *Machine) float64 {
			c, t := col.f(m), tr.f(m)
			r, g, b, a, ok := Unpack(c)
			if !ok || math.IsNaN(t) || unset && a != 255 {
				return c
			}
			return Pack(r, g, b, alphaOf(t))
		}
		if col.konst && tr.konst {
			out[j] = konstX(set(nil))
		} else {
			out[j] = numX(set)
		}
	}
}

// colorArg is a call's color argument: its value now and whether that
// changes from bar to bar.
func colorArg(a cx, def uint32) (cx, uint32, bool) {
	if !given(a) {
		return konstX(float64(def)), def, false
	}
	if a.konst {
		if math.IsNaN(a.kv) {
			return a, 0, false
		}
		return a, uint32(a.kv), false
	}
	return a, 0, true
}

func compilePlot(c *compiler, a []cx, x *callX) (cx, error) {
	if err := need(x, a, []string{"series"}, "series"); err != nil {
		return cx{}, err
	}
	title, ok := konstStr(a[1], "")
	if !ok {
		return cx{}, errAt(a[1].tok, "plot 的 title 要是固定的文字")
	}
	if title == "" {
		title = "Plot"
		if c.hint != "" {
			title = c.hint
		}
	}
	col, first, dynamic := colorArg(a[2], defaultPlotColor)
	style, ok := konstNum(a[4], StyleLine)
	if !ok {
		return cx{}, errAt(a[4].tok, "plot 的 style 要是固定的，如 plot.style_line")
	}
	width, ok := konstNum(a[3], 1)
	if !ok && !a[3].simple {
		return cx{}, errAt(a[3].tok, "linewidth 要是固定的数")
	}
	hb, ok := konstNum(a[6], 0)
	if !ok {
		return cx{}, errAt(a[6].tok, "histbase 要是固定的数")
	}
	hidden, shown := drawArgs(fmt.Sprintf("plot:%d", len(c.s.Plots)), a[11], a[10])
	p := Plot{Title: title, Color: first, Dynamic: dynamic, Style: int(style), Width: width, Histbase: hb, Hidden: hidden, ForceOverlay: c.forced(a[14])}
	if ls, ok := konstNum(a[15], LineSolid); ok {
		p.LineStyle = int(ls)
	}
	p.Order = c.s.placed()
	p.Format, p.Precision = lookOf(a[12], a[13])
	if v, ok := konstNum(a[5], 0); ok {
		p.TrackPrice = truth(v)
	}
	if v, ok := konstNum(a[8], 0); ok {
		p.Join = truth(v)
	}
	s := c.s
	s.uniformPlots = append(s.uniformPlots, false)
	s.plotColors = append(s.plotColors, col.kv)
	c.s.Plots = append(c.s.Plots, p)
	j := len(c.s.Plots) - 1
	series, lw, off := a[0], a[3], or(a[7], 0)
	if !off.simple {
		return cx{}, errAt(a[7].tok, "offset 要是固定的数")
	}
	val, paint := c.operand(series), c.operand(col)
	return cx{k: kPlot, id: j, f: func(m *Machine) float64 {
		m.Plots[j][m.i] = val.get(m)
		if !s.uniformPlots[j] {
			m.PlotColors[j][m.i] = paint.get(m)
		}
		if m.i == 0 {
			shown(m)
			m.PlotOffset[j] = int(math.Round(off.f(m)))
			if given(lw) {
				m.PlotWidth[j] = lw.f(m)
			}
		}
		return nan
	}}, nil
}

const defaultHlineColor = 0x787b86ff

// forced reads a force_overlay argument, true marking the script as drawing
// over the candles.
func (c *compiler) forced(a cx) bool {
	if v, ok := konstNum(a, 0); ok && truth(v) {
		c.s.ForceOverlay = true
		return true
	}
	return false
}

func compileHline(c *compiler, a []cx, x *callX) (cx, error) {
	if err := need(x, a, []string{"price"}, "price"); err != nil {
		return cx{}, err
	}
	price := a[0]
	if !price.simple {
		return cx{}, errAt(price.tok, "hline 的价格要是固定的数（可以是输入）")
	}
	title, _ := konstStr(a[1], "Hline")
	color, col, dynamic := colorArg(a[2], defaultHlineColor)
	if dynamic {
		col = defaultHlineColor
		if !color.simple || color.f == nil {
			color = konstX(float64(col))
		}
	}
	st, ok := konstNum(a[3], LineDashed)
	if !ok {
		return cx{}, errAt(a[3].tok, "linestyle 要是固定的，如 hline.style_dashed")
	}
	w, _ := konstNum(a[4], 1)
	_, shown := drawArgs(fmt.Sprintf("hline:%d", len(c.s.Hlines)), a[6], cx{k: kMissing})
	c.s.Hlines = append(c.s.Hlines, Hline{Title: title, Color: col, Style: int(st), Width: w, Order: c.s.placed()})
	j := len(c.s.Hlines) - 1
	return cx{k: kHline, id: j, f: func(m *Machine) float64 {
		if m.i == 0 {
			shown(m)
			m.HlinePrice[j] = price.f(m)
			m.HlineColor[j] = color.f(m)
		}
		return nan
	}}, nil
}

func (c *compiler) compileFill(x *callX, sc *scope) (cx, error) {
	raw, err := c.rawArgs(x, sc)
	if err != nil {
		return cx{}, err
	}
	gradient := len(raw) >= 4 && raw[3].name == "" && raw[3].v.k == kFloat
	for i, a := range raw {
		switch a.name {
		case "plot1":
			raw[i].name = "hline1"
		case "plot2":
			raw[i].name = "hline2"
		case "top_value", "bottom_value", "top_color", "bottom_color":
			gradient = true
		}
	}
	params := []string{"hline1", "hline2", "color", "title", "editable", "show_last", "fillgaps", "display"}
	if gradient {
		params = []string{"hline1", "hline2", "top_value", "bottom_value", "top_color", "bottom_color", "title", "display", "editable", "fillgaps", "show_last"}
	}
	a, err := bindArgs(x.fn, x.t, raw, params)
	if err != nil {
		return cx{}, err
	}
	p1, p2 := a[0], a[1]
	if !given(p1) || !given(p2) {
		return cx{}, errAt(x.t, "fill 要两个 plot 或两个 hline")
	}
	if p1.k != p2.k || p1.k != kPlot && p1.k != kHline {
		return cx{}, errAt(x.t, "fill 的前两个参数要都是 plot() 的结果，或都是 hline() 的结果")
	}
	for i, p := range params {
		switch p {
		case "color", "top_value", "bottom_value", "top_color", "bottom_color":
			if given(a[i]) && a[i].k != kFloat {
				return cx{}, errAt(a[i].tok, "%s 的参数 %s 要是数值", x.fn, p)
			}
		}
	}
	o := objArgs{params, a}
	title, _ := konstStr(o.get("title"), "Fill")
	j := len(c.s.Fills)
	hidden, shown := drawArgs(fmt.Sprintf("fill:%d", j), o.get("display"), o.get("show_last"))
	c.s.Fills = append(c.s.Fills, Fill{Title: title, A: p1.id, B: p2.id, Levels: p1.k == kHline,
		Gradient: gradient, Hidden: hidden, Order: c.s.placed()})
	if gradient {
		tv, bv := c.operand(or(a[2], nan)), c.operand(or(a[3], nan))
		tc, bc := c.operand(or(a[4], nan)), c.operand(or(a[5], nan))
		return voidX(func(m *Machine) {
			if m.i == 0 {
				shown(m)
			}
			m.FillTopVal[j][m.i] = tv.get(m)
			m.FillBotVal[j][m.i] = bv.get(m)
			m.FillTopCol[j][m.i] = tc.get(m)
			m.FillBotCol[j][m.i] = bc.get(m)
		}), nil
	}
	paint := c.operand(or(a[2], 0x2962ff1a))
	return voidX(func(m *Machine) {
		if m.i == 0 {
			shown(m)
		}
		m.FillColors[j][m.i] = paint.get(m)
	}), nil
}

func compileBg(c *compiler, a []cx, x *callX) (cx, error) {
	if !given(a[0]) {
		return cx{}, errAt(x.t, "bgcolor 少了颜色")
	}
	title, _ := konstStr(a[4], "Background")
	_, shown := drawArgs(fmt.Sprintf("bg:%d", len(c.s.Bgs)), a[5], a[3])
	c.s.Bgs = append(c.s.Bgs, Bg{Title: title, ForceOverlay: c.forced(a[7]), Order: c.s.placed()})
	j := len(c.s.Bgs) - 1
	paint, off := c.operand(a[0]), or(a[1], 0)
	return cx{k: kVoid, f: func(m *Machine) float64 {
		if m.i == 0 {
			shown(m)
			m.BgOff[j] = int(math.Round(off.f(m)))
		}
		m.BgColors[j][m.i] = paint.get(m)
		return nan
	}}, nil
}

func compileBarcolor(c *compiler, a []cx, x *callX) (cx, error) {
	if !given(a[0]) {
		return cx{}, errAt(x.t, "barcolor 少了颜色")
	}
	title, _ := konstStr(a[4], "")
	_, shown := drawArgs(fmt.Sprintf("barcolor:%d", len(c.s.Barcolors)), a[5], a[3])
	c.s.Barcolors = append(c.s.Barcolors, Barcolor{Title: title})
	j := len(c.s.Barcolors) - 1
	paint, off := c.operand(a[0]), or(a[1], 0)
	return cx{k: kVoid, f: func(m *Machine) float64 {
		if m.i == 0 {
			shown(m)
			m.BarColorOff[j] = int(math.Round(off.f(m)))
		}
		m.BarColors[j][m.i] = paint.get(m)
		return nan
	}}, nil
}

func shapeFn(char bool) func(c *compiler, a []cx, x *callX) (cx, error) {
	return func(c *compiler, a []cx, x *callX) (cx, error) {
		if err := need(x, a, []string{"series"}, "series"); err != nil {
			return cx{}, err
		}
		title, _ := konstStr(a[1], "Shape")
		sh := Shape{Title: title, Style: ShapeXCross, Location: LocAboveBar, TextColor: defaultPlotColor}
		if char {
			sh.Style, sh.Char = ShapeChar, "★"
			if ch, ok := konstStr(a[2], "★"); ok && ch != "" {
				sh.Char = ch
			}
		} else if st, ok := konstNum(a[2], ShapeXCross); ok {
			sh.Style = int(st)
		} else {
			return cx{}, errAt(a[2].tok, "style 要是固定的，如 shape.triangleup")
		}
		if loc, ok := konstNum(a[3], LocAboveBar); ok {
			sh.Location = int(loc)
		} else {
			return cx{}, errAt(a[3].tok, "location 要是固定的，如 location.abovebar")
		}
		sh.Text, _ = konstStr(a[6], "")
		textCol := cx{k: kMissing}
		if tc, ok := konstNum(a[7], defaultPlotColor); ok && !math.IsNaN(tc) {
			sh.TextColor = uint32(tc)
		} else if !ok && a[7].k == kFloat { // input.color(color.white), or a color by the bar
			textCol = a[7]
		}
		if sz, ok := konstNum(a[9], 0); ok {
			sh.Size = int(sz)
		}
		col, fixed, dynamic := colorArg(a[4], defaultPlotColor)
		if !dynamic {
			sh.Color = fixed
		}
		sh.ForceOverlay = c.forced(a[14])
		sh.Format, sh.Precision = lookOf(a[12], a[13])
		return c.addShape(sh, a[0], col, or(a[5], 0), a[11], a[10], textCol), nil
	}
}

func compileArrow(c *compiler, a []cx, x *callX) (cx, error) {
	if err := need(x, a, []string{"series"}, "series"); err != nil {
		return cx{}, err
	}
	title, _ := konstStr(a[1], "Arrow")
	up, _, _ := colorArg(a[2], 0x4caf50ff)
	down, _, _ := colorArg(a[3], 0xff5252ff)
	series := a[0]
	col := numX(func(m *Machine) float64 {
		if series.f(m) >= 0 {
			return up.f(m)
		}
		return down.f(m)
	})
	low, _ := konstNum(a[5], 5)
	high, _ := konstNum(a[6], 100)
	arrow := Shape{Title: title, Arrow: true, Style: ShapeArrowUp, ForceOverlay: c.forced(a[12]), MinHeight: int(low), MaxHeight: int(high)}
	arrow.Format, arrow.Precision = lookOf(a[10], a[11])
	return c.addShape(arrow, series, col, or(a[4], 0), a[9], a[8], cx{k: kMissing}), nil
}

func compileAlertCond(c *compiler, a []cx, x *callX) (cx, error) {
	if err := need(x, a, []string{"condition"}, "condition"); err != nil {
		return cx{}, err
	}
	title, _ := konstStr(a[1], "")
	if title == "" {
		title = lang.F("警报条件 %d", len(c.s.Alerts)+1)
	}
	msg, _ := konstStr(a[2], "")
	c.s.Alerts = append(c.s.Alerts, AlertCond{Title: title, Message: msg})
	j := len(c.s.Alerts) - 1
	holds := c.when(a[0])
	return cx{k: kVoid, f: func(m *Machine) float64 {
		m.AlertVals[j][m.i] = boolF(holds(m))
		return nan
	}}, nil
}

func compileAlertCall(c *compiler, a []cx, _ *callX) (cx, error) {
	c.s.HasAlertCall = true
	msg := strX("")
	if given(a[0]) && a[0].k == kStr {
		msg = a[0]
	}
	freq := or(a[1], 1)
	return cx{k: kVoid, f: func(m *Machine) float64 {
		often := 1
		if v := freq.f(m); v >= 0 && v < 2.5 {
			often = int(math.Round(v))
		}
		closeOnly := often == 2
		text := shown(msg.s(m))
		m.noteAlert(text, often)
		if n := len(m.AlertCalls); n > 0 && m.AlertCalls[n-1].Bar == m.i {
			m.AlertCalls[n-1] = AlertCall{Bar: m.i, Message: text, CloseOnly: closeOnly}
		} else {
			m.AlertCalls = append(m.AlertCalls, AlertCall{Bar: m.i, Message: text, CloseOnly: closeOnly})
		}
		return nan
	}}, nil
}

// addShape adds sh, drawn where series holds in col; textCol, when given,
// is its text's color on each bar in place of sh.TextColor.
func (c *compiler) addShape(sh Shape, series, col, off, disp, last, textCol cx) cx {
	_, shown := drawArgs(fmt.Sprintf("shape:%d", len(c.s.Shapes)), disp, last)
	sh.Order = c.s.placed()
	c.s.Shapes = append(c.s.Shapes, sh)
	j := len(c.s.Shapes) - 1
	val, paint := c.operand(series), c.operand(col)
	return cx{k: kVoid, f: func(m *Machine) float64 {
		m.ShapeVals[j][m.i] = val.get(m)
		m.ShapeCols[j][m.i] = paint.get(m)
		if given(textCol) {
			m.ShapeTextCols[j][m.i] = textCol.f(m)
		}
		if m.i == 0 {
			shown(m)
			m.ShapeOff[j] = int(math.Round(off.f(m)))
		}
		return nan
	}}
}

// The built-in variables and constants.

const (
	displayAll = 31
	// Where an item shows, of its display.
	DisplayDataWindow = 2
	DisplayPane       = 4
	DisplayPriceScale = 8
	DisplayStatusLine = 16
)

var colors = map[string]uint32{
	"aqua": 0x00bcd4ff, "black": 0x363a45ff, "blue": 0x2196f3ff, "fuchsia": 0xe040fbff, "gray": 0x787b86ff,
	"green": 0x4caf50ff, "lime": 0x00e676ff, "maroon": 0x880e4fff, "navy": 0x311b92ff, "olive": 0x808000ff,
	"orange": 0xff9800ff, "purple": 0x9c27b0ff, "red": 0xff5252ff, "silver": 0xb2b5beff, "teal": 0x00897bff,
	"white": 0xffffffff, "yellow": 0xffeb3bff,
}

// Versions 1 to 3 had the plain colors of the web, version 6 has three of
// its own.
var (
	colors3 = map[string]uint32{
		"aqua": 0x00ffffff, "black": 0x000000ff, "blue": 0x0000ffff, "fuchsia": 0xff00ffff, "gray": 0x808080ff,
		"green": 0x008000ff, "lime": 0x00ff00ff, "maroon": 0x800000ff, "navy": 0x000080ff, "olive": 0x808000ff,
		"orange": 0xff7f00ff, "purple": 0x800080ff, "red": 0xff0000ff, "silver": 0xc0c0c0ff, "teal": 0x008080ff,
		"white": 0xffffffff, "yellow": 0xffff00ff,
	}
	colors6 = map[string]uint32{"red": 0xf23645ff, "teal": 0x089981ff, "yellow": 0xfdd835ff}
)

var builtinVars = map[string]func(c *compiler) cx{}

func init() {
	for _, k := range []string{"open", "high", "low", "close", "volume", "hl2", "hlc3", "ohlc4", "hlcc4"} {
		builtinVars[k] = func(c *compiler) cx { return c.barX(k) }
	}
	consts := map[string]float64{
		"math.pi": math.Pi, "math.e": math.E, "math.phi": 1.618033988749895, "math.rphi": 0.6180339887498948,
		"plot.style_line": StyleLine, "plot.style_linebr": StyleLineBr, "plot.style_stepline": StyleStep,
		"plot.style_stepline_diamond": StyleStepDiamond, "plot.style_steplinebr": StyleStepBr, "plot.style_histogram": StyleHistogram,
		"plot.style_columns": StyleColumns, "plot.style_circles": StyleCircles, "plot.style_cross": StyleCross,
		"plot.style_area": StyleArea, "plot.style_areabr": StyleAreaBr,
		"hline.style_solid": LineSolid, "hline.style_dashed": LineDashed, "hline.style_dotted": LineDotted,
		"display.none": 0, "display.all": displayAll, "display.data_window": 2, "display.pane": DisplayPane,
		"display.price_scale": DisplayPriceScale, "display.status_line": DisplayStatusLine,
		"dayofweek.sunday": 1, "dayofweek.monday": 2, "dayofweek.tuesday": 3, "dayofweek.wednesday": 4,
		"dayofweek.thursday": 5, "dayofweek.friday": 6, "dayofweek.saturday": 7,
		"barmerge.gaps_on": 1, "barmerge.gaps_off": 0, "barmerge.lookahead_on": 1, "barmerge.lookahead_off": 0,
		"alert.freq_all": 0, "alert.freq_once_per_bar": 1, "alert.freq_once_per_bar_close": 2,
	}
	for k, v := range consts {
		builtinVars[k] = func(*compiler) cx { return konstX(v) }
	}
	for name, col := range colors {
		builtinVars["color."+name] = func(c *compiler) cx {
			v := konstX(float64(col))
			if now, ok := colors6[name]; ok && c.mod.version >= 6 {
				v = konstX(float64(now))
			} else if c.mod.version < 4 && !c.mod.mixed {
				v = konstX(float64(colors3[name]))
			}
			v.lit = "color"
			return v
		}
	}
	for k, v := range map[string]string{"format.inherit": "inherit", "format.price": "price", "format.volume": "volume",
		"format.percent": "percent", "format.mintick": "mintick",
		"input.integer": "integer", "input.float": "float", "input.bool": "bool", "input.source": "source",
		"input.string": "string", "input.color": "color", "input.resolution": "resolution", "input.session": "session"} {
		builtinVars[k] = func(*compiler) cx { return strX(v) }
	}
	// bar_index and the times have their history of their own: bar_index[5]
	// in an if is the bar's, though the if did not run on it.
	for name, of := range map[string]func(m *Machine, i int) float64{
		"bar_index":  func(_ *Machine, i int) float64 { return float64(i) },
		"time":       func(m *Machine, i int) float64 { return float64(m.bars[i].T) },
		"time_close": func(m *Machine, i int) float64 { return float64(m.barClose(m.bars[i].T)) },
	} {
		builtinVars[name] = func(c *compiler) cx {
			v := numX(func(m *Machine) float64 { return of(m, m.i) })
			if name != "time_close" {
				v = inReg(c.barReg(name))
			}
			v.hist = func(m *Machine, k int) float64 {
				if k > m.i {
					return nan
				}
				return of(m, m.i-k)
			}
			return v
		}
	}
	series := map[string]func(m *Machine) float64{
		"chart.bg_color":   func(m *Machine) float64 { return m.env.ChartBG },
		"chart.fg_color":   func(m *Machine) float64 { return m.env.ChartFG },
		"last_bar_index":   func(m *Machine) float64 { return float64(m.n - 1) },
		"last_bar_time":    func(m *Machine) float64 { return float64(m.bars[m.n-1].T) },
		"timenow":          (*Machine).now,
		"barstate.isfirst": func(m *Machine) float64 { return boolF(m.i == 0) },
		"barstate.islast":  func(m *Machine) float64 { return boolF(m.i == m.n-1) },
		"barstate.isnew":   func(m *Machine) float64 { return boolF(m.i != m.again) },
		"barstate.isconfirmed": func(m *Machine) float64 {
			return boolF(m.i < m.n-1 || m.env.LastClosed)
		},
		"timeframe.multiplier": func(m *Machine) float64 { return float64(tfMultiplier(m.env)) },
		"timeframe.isintraday": func(m *Machine) float64 { return boolF(m.env.IntervalMs < 86_400_000) },
		"timeframe.isdaily":    func(m *Machine) float64 { return boolF(m.env.IntervalMs == 86_400_000) },
		"timeframe.isweekly":   func(m *Machine) float64 { return boolF(m.env.IntervalMs == 7*86_400_000) },
		"timeframe.ismonthly":  func(m *Machine) float64 { return boolF(m.env.IntervalMs > 7*86_400_000) },
		"timeframe.isdwm":      func(m *Machine) float64 { return boolF(m.env.IntervalMs >= 86_400_000) },
		"timeframe.isminutes":  func(m *Machine) float64 { return boolF(m.env.IntervalMs < 86_400_000 && m.env.IntervalMs >= 60_000) },
		"timeframe.isseconds":  func(m *Machine) float64 { return boolF(m.env.IntervalMs < 60_000) },
		"timeframe.isticks":    func(m *Machine) float64 { return 0 },
		"ta.tr":                func(m *Machine) float64 { return trueRange(m, false) },
	}
	for k, f := range series {
		builtinVars[k] = func(*compiler) cx { return numX(f) }
	}
	for k, f := range map[string]func(m *Machine) bool{
		"barstate.isrealtime": func(m *Machine) bool { return m.isLive(m.i) },
		"barstate.ishistory":  func(m *Machine) bool { return !m.isLive(m.i) },
		"barstate.islastconfirmedhistory": func(m *Machine) bool {
			return !m.isLive(m.i) && (m.i == m.n-1 || m.isLive(m.i+1))
		},
	} {
		builtinVars[k] = func(c *compiler) cx {
			c.s.AsksLive = true
			return numX(func(m *Machine) float64 { return boolF(f(m)) })
		}
	}
	for name, part := range timeParts {
		builtinVars[name] = func(*compiler) cx {
			return numX(func(m *Machine) float64 { return part(time.UnixMilli(m.bars[m.i].T).In(m.env.Loc)) })
		}
	}
	for k, name := range []string{"year", "month", "dayofmonth", "hour", "minute", "second"} { // often asked for together
		builtinVars[name] = func(*compiler) cx { return numX(func(m *Machine) float64 { return m.date()[k] }) }
	}
	strs := map[string]func(m *Machine) string{
		"timeframe.period": func(m *Machine) string { return m.env.Period }, "timeframe.main_period": func(m *Machine) string { return m.root().env.Period },
	}
	for k, f := range strs {
		builtinVars[k] = func(c *compiler) cx {
			if c.mod.version < 6 {
				return cx{k: kStr, s: f}
			}
			return cx{k: kStr, s: func(m *Machine) string { // version 6 says "1D" where the ones before say "D"
				p := f(m)
				if p == "D" || p == "W" || p == "M" {
					return "1" + p
				}
				return p
			}}
		}
	}
	builtinVars["ta.obv"] = func(c *compiler) cx {
		rec, b := c.record(c.barX("close"))
		return c.cum(numX(func(m *Machine) float64 {
			ch := rec(m) - past(m, b, 1)
			s := 0.0
			if ch > 0 {
				s = 1
			} else if ch < 0 {
				s = -1
			} else if math.IsNaN(ch) {
				return nan
			}
			return s * m.bars[m.i].V
		}))
	}
	builtinVars["ta.accdist"] = func(c *compiler) cx {
		return c.cum(numX(func(m *Machine) float64 {
			b := m.bars[m.i]
			if b.C == b.H && b.C == b.L || b.H == b.L {
				return 0
			}
			return (2*b.C - b.L - b.H) / (b.H - b.L) * b.V
		}))
	}
	builtinVars["ta.vwap"] = func(c *compiler) cx { return c.vwap(c.barX("hlc3"), cx{k: kMissing}, cx{k: kMissing}) }
	builtinVars["ta.nvi"] = func(c *compiler) cx { return c.volumeIndex(-1) }
	builtinVars["ta.pvi"] = func(c *compiler) cx { return c.volumeIndex(1) }
}

func (c *compiler) volumeIndex(sign float64) cx {
	o := c.previousSlot()
	return numX(func(m *Machine) float64 {
		v := 1.0
		if m.i > 0 {
			v = m.history(o, 1)
			b, p := m.bars[m.i], m.bars[m.i-1]
			if (b.V-p.V)*sign > 0 && p.C != 0 {
				v += (b.C - p.C) / p.C * v
			}
		}
		m.regs[o] = v
		return v
	})
}

func tfMultiplier(e Env) int64 {
	switch ms := e.IntervalMs; {
	case ms <= 0:
		return 1
	case ms < 86_400_000:
		return max(ms/60_000, 1)
	case ms < 7*86_400_000:
		return ms / 86_400_000
	case ms < 28*86_400_000:
		return ms / (7 * 86_400_000)
	}
	return 1
}

// The functions written in Pine, as TradingView's reference has them.
const prelude = `
ta.bb(series, length, mult) =>
    basis = ta.sma(series, length)
    dev = mult * ta.stdev(series, length)
    [basis, basis + dev, basis - dev]
ta.bbw(series, length, mult) =>
    basis = ta.sma(series, length)
    dev = mult * ta.stdev(series, length)
    ((basis + dev) - (basis - dev)) / basis * 100
ta.kc(series, length, mult, useTrueRange = true) =>
    basis = ta.ema(series, length)
    span = useTrueRange ? ta.tr(true) : high - low
    rangeEma = ta.ema(span, length)
    [basis, basis + rangeEma * mult, basis - rangeEma * mult]
ta.kcw(series, length, mult, useTrueRange = true) =>
    basis = ta.ema(series, length)
    span = useTrueRange ? ta.tr(true) : high - low
    rangeEma = ta.ema(span, length)
    (rangeEma * mult * 2) / basis
ta.mfi(series, length) =>
    ch = ta.change(series)
    upper = math.sum(volume * (ch <= 0.0 ? 0.0 : series), length)
    lower = math.sum(volume * (ch >= 0.0 ? 0.0 : series), length)
    lower == 0 and upper > 0 ? 100.0 : 100.0 - (100.0 / (1.0 + upper / lower))
ta.wpr(length) =>
    hi = ta.highest(length)
    lo = ta.lowest(length)
    100 * (close - hi) / (hi - lo)
ta.cmo(series, length) =>
    mom = ta.change(series)
    sm1 = math.sum(mom >= 0 ? mom : 0.0, length)
    sm2 = math.sum(mom >= 0 ? 0.0 : -mom, length)
    100 * (sm1 - sm2) / (sm1 + sm2)
ta.tsi(source, short_length, long_length) =>
    pc = ta.change(source)
    ds = ta.ema(ta.ema(pc, long_length), short_length)
    dsa = ta.ema(ta.ema(math.abs(pc), long_length), short_length)
    ds / dsa
ta.dmi(diLength, adxSmoothing) =>
    up = ta.change(high)
    down = -ta.change(low)
    plusDM = na(up) ? na : (up > down and up > 0 ? up : 0)
    minusDM = na(down) ? na : (down > up and down > 0 ? down : 0)
    trur = ta.rma(ta.tr, diLength)
    plus = fixnan(100 * ta.rma(plusDM, diLength) / trur)
    minus = fixnan(100 * ta.rma(minusDM, diLength) / trur)
    sum = plus + minus
    adx = 100 * ta.rma(math.abs(plus - minus) / (sum == 0 ? 1 : sum), adxSmoothing)
    [plus, minus, adx]
ta.supertrend(factor, atrPeriod) =>
    src = hl2
    atr = ta.atr(atrPeriod)
    upperBand = src + factor * atr
    lowerBand = src - factor * atr
    prevLowerBand = nz(lowerBand[1])
    prevUpperBand = nz(upperBand[1])
    lowerBand := lowerBand > prevLowerBand or close[1] < prevLowerBand ? lowerBand : prevLowerBand
    upperBand := upperBand < prevUpperBand or close[1] > prevUpperBand ? upperBand : prevUpperBand
    int direction = na
    float superTrend = na
    prevSuperTrend = superTrend[1]
    if na(atr[1])
        direction := 1
    else if prevSuperTrend == prevUpperBand
        direction := close > upperBand ? -1 : 1
    else
        direction := close < lowerBand ? 1 : -1
    superTrend := direction == -1 ? lowerBand : upperBand
    [superTrend, direction]
ta.sar(start, inc, maximum) =>
    var float result = na
    var float maxMin = na
    var float acceleration = na
    var bool isBelow = false
    bool isFirstTrendBar = false
    if bar_index == 1
        if close > close[1]
            isBelow := true
            maxMin := high
            result := low[1]
        else
            isBelow := false
            maxMin := low
            result := high[1]
        isFirstTrendBar := true
        acceleration := start
    result := result + acceleration * (maxMin - result)
    if isBelow
        if result > low
            isFirstTrendBar := true
            isBelow := false
            result := math.max(high, maxMin)
            maxMin := low
            acceleration := start
    else
        if result < high
            isFirstTrendBar := true
            isBelow := true
            result := math.min(low, maxMin)
            maxMin := high
            acceleration := start
    if not isFirstTrendBar
        if isBelow
            if high > maxMin
                maxMin := high
                acceleration := math.min(acceleration + inc, maximum)
        else
            if low < maxMin
                maxMin := low
                acceleration := math.min(acceleration + inc, maximum)
    if isBelow
        result := math.min(result, low[1])
        if bar_index > 1
            result := math.min(result, low[2])
    else
        result := math.max(result, high[1])
        if bar_index > 1
            result := math.max(result, high[2])
    result
`

var preludeFuncs = sync.OnceValue(func() *module {
	mod := newModule("", prelude, preludeBase)
	mod.prelude, mod.version = true, 5
	body, errs := parse(prelude, preludeBase)
	if len(errs) > 0 {
		panic("pine prelude: " + errs[0].Error())
	}
	for _, st := range body {
		f := st.(*funcS)
		f.mod = mod
		mod.funcs[f.name] = append(mod.funcs[f.name], f)
	}
	mod.reassigned("")
	return mod
})

// Names are the functions and variables scripts can use, for completions:
// a function's name ends with "(".
func Names() []string {
	var out []string
	for n := range builtinFuncs {
		out = append(out, n+"(")
	}
	for n := range preludeFuncs().funcs {
		out = append(out, n+"(")
	}
	for n := range builtinVars {
		out = append(out, n)
	}
	for n := range requestParams {
		out = append(out, n+"(")
	}
	for n := range arrOps {
		out = append(out, "array."+n+"(")
	}
	for n := range orderOps {
		out = append(out, "array."+n+"(")
	}
	for n := range matOps {
		out = append(out, "matrix."+n+"(")
	}
	for n := range dictOps {
		out = append(out, "map."+n+"(")
	}
	for kind, methods := range objMethods {
		for n := range methods {
			out = append(out, kind+"."+n+"(")
		}
	}
	out = append(out, "array.new", "array.from(", "matrix.new", "map.new", "fill(", "strategy(", "indicator(", "library(",
		"array.join(", "matrix.mult(", "matrix.sum(", "matrix.diff(", "max_bars_back(")
	sort.Strings(out)
	return slices.Compact(out)
}
