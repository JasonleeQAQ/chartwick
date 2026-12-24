package pine

import (
	"math"
	"slices"
	"strings"
)

// Tiles are tables and charts a script fills beside the chart: they know
// neither its bars nor its prices. Which there are, with their titles and
// formats, is fixed as the script compiles, in Script.Tiles; what a run put
// into them is Machine.Tiles. A variable holding one holds its id, as with
// the drawings (obj.go).

const (
	objTileTable = "tile.table"
	objTileChart = "tile.chart"
	objTilePlot  = "tile.chart.plot"
	objTileHead  = "tile.table.header_cell"
)

const (
	maxTiles     = 3
	maxTileCells = 50 // columns, rows and heads
	maxTilePlots = 10
	maxTileX     = 2000 // the x values of a chart; one more, and the oldest tileXGone go
	tileXGone    = 200
)

// The formats of a tile's numbers, tile.format.*. As text they are of their
// own, so that format.percent in their place is told.
const (
	TilePrice    = "price"
	TileVolume   = "volume"
	TilePercent  = "percent"
	TileDate     = "date"
	TileTime     = "time"
	TileDatetime = "datetime"

	tileFormat = "tile.format."
)

// TileDecl is what is fixed of a tile.
type TileDecl struct {
	Title, Description string
	Chart              bool
	// Of a table: lines between its columns too, and its heads, nil without a row of them.
	Grid  bool
	Heads []TileHead
	// Of a chart: "" for x values that are plain numbers, and the decimals of y.
	XFormat, YFormat string
	Precision        int

	at      token
	plotted bool // a plot is made on it, for all that can be told
}

// TileHead is the head of a column, and how its numbers are written.
type TileHead struct {
	Title, Format    string
	Sortable, Hidden bool
}

// TileCell is one cell: a text, or a number.
type TileCell struct {
	Set, IsText   bool
	Text          string
	Value         float64
	TextColor, Bg float64 // packed colors, NaN for none
	Tooltip       string
}

// TilePlot is a plot of a chart, its values by place on the x axis.
type TilePlot struct {
	Title     string
	Color     float64
	Width     float64
	Style     int // StyleLine, StyleStep, StyleColumns or StyleArea
	Histbase  float64
	LineStyle int
	Y         []float64
	Colors    []float64 // NaN where it is Color; nil when it is everywhere
}

// Tile is one as a run left it.
type Tile struct {
	*TileDecl
	Cells []TileCell // of a table, row by row, each of Cols
	Cols  int
	X     []float64 // of a chart; X[0] is at the place First
	First int
	Plots []TilePlot
}

type tileTable struct {
	decl  int
	width int // the columns there is room for in each row
	cells []TileCell
}

type tileChart struct {
	decl  int
	x     []float64
	first int
	plots []int // by age
}

type tilePlot struct {
	TilePlot
	chart int
	key   string // plot_id, naStr for none
}

func cloneTileTable(t tileTable) tileTable {
	t.cells = slices.Clone(t.cells)
	return t
}

func cloneTileChart(t tileChart) tileChart {
	t.x, t.plots = slices.Clone(t.x), slices.Clone(t.plots)
	return t
}

func cloneTilePlot(p tilePlot) tilePlot {
	p.Y, p.Colors = slices.Clone(p.Y), slices.Clone(p.Colors)
	return p
}

// tileParams are the functions, by the kind they are of and their name; one
// named "" makes the kind itself. The first parameter of the others is the
// tile or the plot.
var tileParams = map[string]map[string][]string{
	objTileTable: {
		"":            {"title", "description", "grid", "headers"},
		"header_cell": {"title", "format", "sortable", "display"},
		"cell":        {"tile_id", "column", "row", "text", "text_color", "bgcolor", "tooltip"},
		"clear":       {"tile_id", "start_column", "start_row", "end_column", "end_row"},
	},
	objTileChart: {
		"":       {"title", "description", "x_format", "y_format", "y_precision"},
		"push_x": {"id", "x"},
		"length": {"id"},
		"clear":  {"id"},
		"plot":   {"id", "title", "color", "linewidth", "style", "histbase", "linestyle", "plot_id"},
	},
	objTilePlot: {
		"set_y": {"id", "position", "y", "color"},
		"reset": {"id"},
	},
}

var tileNeeds = map[string][]string{
	"tile.table": {"title"}, "tile.table.header_cell": {"title"}, "tile.table.cell": {"tile_id", "column", "row", "text"}, "tile.table.clear": {"tile_id"},
	"tile.chart": {"title"}, "tile.chart.push_x": {"id", "x"}, "tile.chart.length": {"id"}, "tile.chart.clear": {"id"}, "tile.chart.plot": {"id"},
	"tile.chart.plot.set_y": {"id", "position", "y"}, "tile.chart.plot.reset": {"id"},
}

// tileFuncs are the functions by their whole names.
func tileFuncs() map[string][]string {
	out := map[string][]string{}
	for kind, list := range tileParams {
		for name, params := range list {
			out[strings.TrimSuffix(kind+"."+name, ".")] = params
		}
	}
	return out
}

func init() {
	for _, f := range []string{TilePrice, TileVolume, TilePercent, TileDate, TileTime, TileDatetime} {
		builtinVars[tileFormat+f] = func(*compiler) cx { return strX(tileFormat + f) }
	}
}

func isTile(kind string) bool { return tileParams[kind] != nil }

// tileFunc splits the name of a function of a tile into its kind and its
// name there; ok is false for none.
func tileFunc(fn string) (kind, name string, ok bool) {
	if fn == objTilePlot { // the function, of a chart, not the kind
		return objTileChart, "plot", true
	}
	if isTile(fn) {
		return fn, "", true
	}
	if i := strings.LastIndexByte(fn, '.'); i > 0 && isTile(fn[:i]) && fn[i+1:] != "" {
		_, ok = tileParams[fn[:i]][fn[i+1:]]
		return fn[:i], fn[i+1:], ok
	}
	return "", "", false
}

// tileCall compiles the function name of the kind given, or the method name
// of recv.
func (c *compiler) tileCall(kind, name string, recv *cx, x *callX, sc *scope) (cx, error) {
	fn := strings.TrimSuffix(kind+"."+name, ".")
	params, ok := tileParams[kind][name]
	if !ok || recv != nil && (name == "" || name == "header_cell") {
		return cx{}, c.noFunc(x.t, fn)
	}
	if c.from != nil {
		return cx{}, errAt(c.asks, "%s 不能用在 request.*() 要算的表达式里：先取数据，再放进磁贴", fn)
	}
	c.s.objects = true
	if name == "" || name == "header_cell" {
		if c.local > 0 || c.depth > 0 {
			return cx{}, errAt(x.t, "%s 只能写在最外层，不能放在 if、for 或函数里", fn)
		}
		return c.tileDecl(kind, name, fn, params, x, sc)
	}
	raw, err := c.rawArgs(x, sc)
	if err != nil {
		return cx{}, err
	}
	if recv != nil {
		raw = append([]argv{{v: *recv}}, raw...)
	}
	a, err := bindArgs(fn, x.t, raw, params)
	if err == nil {
		err = complete(fn, x.t, params, a, tileNeeds[fn])
	}
	if err != nil {
		return cx{}, err
	}
	for i, p := range params {
		if a[i].k == kTuple || a[i].k == kVoid || a[i].k == kPlot || a[i].k == kHline || a[i].k == kTileHead {
			return cx{}, errAt(a[i].tok, "%s 的参数 %s 不能是这个", fn, p)
		}
		a[i] = c.check(fn, p, a[i])
	}
	o := objArgs{params, a}
	switch {
	case kind == objTileTable && name == "cell":
		return c.tileCell(o)
	case kind == objTileTable:
		return tileClear(o), nil
	case kind == objTilePlot:
		return tilePlotCall(name, o), nil
	case name == "plot":
		if by := a[0].tile; by > 0 {
			c.s.Tiles[by-1].plotted = true
		} else { // of which chart shows only as it runs
			c.tilesPlotted = true
		}
		return c.tilePlot(o)
	}
	return tileChartCall(name, o), nil
}

// tileDecl compiles what makes a tile, or the head of a column.
func (c *compiler) tileDecl(kind, name, fn string, params []string, x *callX, sc *scope) (cx, error) {
	var heads []TileHead
	if at := argPlace(x, params, "headers"); at >= 0 && kind == objTileTable && name == "" { // a tuple, read as it is written
		var err error
		if heads, err = c.tileHeads(x.args[at].x, sc); err != nil {
			return cx{}, err
		}
		y := *x
		y.args = slices.Clone(x.args)
		y.args[at].x = &naLit{t: x.args[at].x.at()}
		x = &y
	}
	raw, err := c.rawArgs(x, sc)
	if err != nil {
		return cx{}, err
	}
	a, err := bindArgs(fn, x.t, raw, params)
	if err == nil {
		err = complete(fn, x.t, params, a, tileNeeds[fn])
	}
	if err != nil {
		return cx{}, err
	}
	o, f := objArgs{params, a}, fixedArgs{x: x}
	if t := o.get("title"); absent(t) || t.konst && t.k == kStr && t.ks == naStr {
		return cx{}, errAt(t.tok, "%s 的参数 title 不能是 na", fn)
	}
	title := f.text("title", o.get("title"), "")
	if name == "header_cell" {
		h := TileHead{Title: title, Format: c.tileFormat(&f, o, "format", TilePrice, TilePrice, TileVolume, TilePercent, TileDate, TileTime, TileDatetime),
			Sortable: f.flag("sortable", o.get("sortable"), false)}
		switch d := f.num("display", o.get("display"), displayAll); d {
		case 0:
			h.Hidden = true
		case displayAll:
		default:
			f.wrong(errAt(o.get("display").tok, "%s 的参数 display 只能是 display.all 或 display.none", fn))
		}
		if f.err != nil {
			return cx{}, f.err
		}
		c.tileHeadsMade = append(c.tileHeadsMade, h)
		return cx{k: kTileHead, id: len(c.tileHeadsMade) - 1, f: func(*Machine) float64 { return nan }}, nil
	}
	d := TileDecl{Title: title, Description: f.text("description", o.get("description"), ""), Chart: kind == objTileChart, Heads: heads, at: x.t}
	if d.Chart {
		d.XFormat = c.tileFormat(&f, o, "x_format", "", TileDate, TileTime, TileDatetime)
		d.YFormat = c.tileFormat(&f, o, "y_format", TilePrice, TilePrice, TilePercent, TileVolume)
		n := f.num("y_precision", o.get("y_precision"), 2)
		if n < 0 || n > 16 || n != math.Trunc(n) {
			f.wrong(errAt(o.get("y_precision").tok, "%s 的参数 y_precision 要是 0 到 16 的整数", fn))
		}
		d.Precision = int(n)
	} else {
		d.Grid = f.flag("grid", o.get("grid"), false)
	}
	if f.err != nil {
		return cx{}, f.err
	}
	if len(c.s.Tiles) == maxTiles {
		return cx{}, errAt(x.t, "一个脚本最多 %d 个磁贴", maxTiles)
	}
	c.s.Tiles = append(c.s.Tiles, d)
	by := len(c.s.Tiles) - 1
	v := objX(kind, func(m *Machine) float64 { return float64(m.tile(by)) })
	v.tile = by + 1
	return v, nil
}

// argPlace is where in x's arguments the parameter named is given, -1 for nowhere.
func argPlace(x *callX, params []string, name string) int {
	for i, a := range x.args {
		if a.name == name || a.name == "" && i < len(params) && params[i] == name {
			return i
		}
	}
	return -1
}

// tileHeads reads [h1, h2, …].
func (c *compiler) tileHeads(x expr, sc *scope) ([]TileHead, error) {
	list, ok := x.(*tupleX)
	if !ok {
		if _, na := x.(*naLit); na {
			return nil, nil
		}
		return nil, errAt(x.at(), "headers 要直接写成 [h1, h2]，每个都是 tile.table.header_cell() 给出的")
	}
	if len(list.xs) > maxTileCells {
		return nil, errAt(x.at(), "一个磁贴表格最多 %d 列", maxTileCells)
	}
	out := make([]TileHead, 0, len(list.xs))
	for _, e := range list.xs {
		v, err := c.expr(e, sc)
		if err != nil {
			return nil, err
		}
		if v.k != kTileHead {
			return nil, errAt(e.at(), "headers 要直接写成 [h1, h2]，每个都是 tile.table.header_cell() 给出的")
		}
		out = append(out, c.tileHeadsMade[v.id])
	}
	return out, nil
}

// tileFormat reads one of tile.format.*, those in words.
func (c *compiler) tileFormat(f *fixedArgs, o objArgs, param, def string, words ...string) string {
	v := o.get(param)
	if absent(v) {
		return def
	}
	w := f.text(param, v, def)
	if f.err != nil {
		return def
	}
	name, ok := strings.CutPrefix(w, tileFormat)
	if !ok || !slices.Contains(words, name) {
		f.wrong(errAt(v.tok, "%s 的参数 %s 不能是 \"%s\"，可以是 %s", f.x.fn, param, w, tileFormat+strings.Join(words, ", "+tileFormat)))
		return def
	}
	return name
}

// tilesDone says which chart has no plot.
func (c *compiler) tilesDone() {
	for i := range c.s.Tiles {
		if d := &c.s.Tiles[i]; d.Chart && !d.plotted && !c.tilesPlotted {
			c.report(errAt(d.at, "这个 tile.chart 没有绘图：至少要用它调用一次 tile.chart.plot()"))
		}
	}
}
