package pine

import (
	"math"
	"slices"
)

// What the functions of the tiles do as a script runs.

// tile is the id of the tile declared as number by, which every run of the
// call gives again.
func (m *Machine) tile(by int) int {
	o := &m.obj
	if o.tiles == nil {
		o.tiles = make([]int, len(m.s.Tiles))
	}
	id := o.tiles[by]
	d := &m.s.Tiles[by]
	if d.Chart {
		if t := o.tileCharts.byID[id]; t == nil || t.decl != by {
			id = m.newID()
			o.tileCharts.add(id, tileChart{decl: by}, 0)
		}
	} else if t := o.tileTables.byID[id]; t == nil || t.decl != by {
		id = m.newID()
		width := maxTileCells
		if d.Heads != nil {
			width = len(d.Heads)
		}
		o.tileTables.add(id, tileTable{decl: by, width: width}, 0)
	}
	o.tiles[by] = id
	return id
}

// tileCell compiles tile.table.cell.
func (c *compiler) tileCell(o objArgs) (cx, error) {
	id, col, row, text := o.num("tile_id", nan), o.num("column", nan), o.num("row", nan), o.get("text")
	if t := typeOf(text); text.k != kStr && (text.k != kFloat || text.held() || text.obj != "" || t == "bool" || t == "color") {
		return cx{}, errAt(text.tok, "tile.table.cell 的参数 text 要是文字或数值")
	}
	tc, bg := o.get("text_color"), o.get("bgcolor")
	if tc.konst && opacity(tc.kv) < 255 {
		c.warn(tc.tok, "磁贴的文字颜色不能透明，会按不透明显示")
	}
	if bg.konst && opacity(bg.kv) > tileBgMost {
		c.warn(bg.tok, "磁贴单元格的背景至少一半透明，会按一半透明显示")
	}
	textColor, back := o.num("text_color", nan), o.num("bgcolor", nan)
	tip := func(*Machine) string { return "" }
	if t := o.get("tooltip"); given(t) && t.k == kStr {
		tip = t.text()
	}
	isText := text.k == kStr
	says, value := func(*Machine) string { return "" }, func(*Machine) float64 { return nan }
	if isText {
		says = text.text()
	} else {
		value = text.f
	}
	return voidX(func(m *Machine) {
		n := TileCell{Set: true, IsText: isText, Text: says(m), Value: value(m), TextColor: textColor(m), Bg: back(m), Tooltip: tip(m)}
		at, c0, r0 := id(m), col(m), row(m)
		t := m.obj.tileTables.edit(at)
		if t == nil {
			return
		}
		if !(c0 >= 0 && r0 >= 0 && c0 < float64(t.width) && r0 < maxTileCells) {
			m.runErr("磁贴表格有 %d 列、%d 行的位置，没有第 %v 列第 %v 行的格子（从 0 数起）", t.width, maxTileCells, c0, r0)
		}
		for len(t.cells) < (int(r0)+1)*t.width {
			t.cells = append(t.cells, make([]TileCell, t.width)...)
		}
		t.cells[int(r0)*t.width+int(c0)] = n
	}), nil
}

// opacity is the alpha of the packed color v, 0 for none.
func opacity(v float64) int {
	_, _, _, a, ok := Unpack(v)
	if !ok {
		return 0
	}
	return int(a)
}

// tileBgMost is the alpha of a cell's background at the most, half of all.
const tileBgMost = 128

// tileClear compiles tile.table.clear: all without a place, a column, a row,
// a cell or a block.
func tileClear(o objArgs) cx {
	id := o.num("tile_id", nan)
	c0, r0, c1, r1 := o.num("start_column", nan), o.num("start_row", nan), o.num("end_column", nan), o.num("end_row", nan)
	return voidX(func(m *Machine) {
		at := id(m)
		span := func(from, to float64, most int) (int, int) {
			switch {
			case from != from:
				return 0, most - 1
			case to != to:
				to = from
			case from > to:
				m.runErr("tile.table.clear 的起点 %v 不能大于终点 %v", from, to)
			}
			return int(min(max(from, 0), float64(most))), int(max(min(to, float64(most-1)), -1))
		}
		a, b, c, d := c0(m), c1(m), r0(m), r1(m)
		t := m.obj.tileTables.edit(at)
		if t == nil {
			return
		}
		left, right := span(a, b, t.width)
		top, bottom := span(c, d, maxTileCells)
		m.work(len(t.cells))
		for r := top; r <= bottom && r < len(t.cells)/t.width; r++ {
			for k := left; k <= right; k++ {
				t.cells[r*t.width+k] = TileCell{}
			}
		}
	})
}

// tileChartCall compiles the functions of a chart but plot.
func tileChartCall(name string, o objArgs) cx {
	id := o.num("id", nan)
	charts := func(m *Machine) *kept[tileChart] { return &m.obj.tileCharts }
	switch name {
	case "push_x":
		x := o.num("x", nan)
		return voidX(func(m *Machine) {
			at, v := id(m), x(m)
			t := charts(m).edit(at)
			if t == nil {
				return
			}
			if math.IsNaN(v) || math.IsInf(v, 0) {
				m.runErr("tile.chart.push_x 的 x 不能是 na")
			}
			if n := len(t.x); n > 0 && v <= t.x[n-1] {
				m.runErr("tile.chart.push_x 的 x 要比前一个大：前一个是 %v，这个是 %v", numText(t.x[n-1]), numText(v))
			}
			if t.x = append(t.x, v); len(t.x) <= maxTileX {
				return
			}
			t.x, t.first = slices.Delete(t.x, 0, tileXGone), t.first+tileXGone
			for _, p := range t.plots {
				if p := m.obj.tilePlots.edit(float64(p)); p != nil {
					p.Y = slices.Delete(p.Y, 0, min(tileXGone, len(p.Y)))
					p.Colors = slices.Delete(p.Colors, 0, min(tileXGone, len(p.Colors)))
				}
			}
		})
	case "clear":
		return voidX(func(m *Machine) {
			if t := charts(m).edit(id(m)); t != nil {
				for _, p := range t.plots {
					m.obj.tilePlots.del(float64(p))
				}
				t.x, t.first, t.plots = nil, 0, nil
			}
		})
	}
	out := numX(func(m *Machine) float64 {
		if t := charts(m).find(id(m)); t != nil {
			return float64(t.first + len(t.x))
		}
		return nan
	})
	out.num = "int"
	return out
}

// tilePlot compiles tile.chart.plot.
func (c *compiler) tilePlot(o objArgs) (cx, error) {
	for _, p := range []string{"title", "plot_id"} {
		if v := o.get(p); given(v) && v.k != kStr && !isNaX(v) {
			return cx{}, errAt(v.tok, "%s 的参数 %s 要是文字", objTilePlot, p)
		}
	}
	for _, p := range []string{"style", "linestyle"} {
		v := o.get(p)
		if absent(v) {
			continue
		}
		if like := map[string]string{"style": "plot.style_line", "linestyle": "plot.linestyle_solid"}[p]; v.k != kFloat {
			return cx{}, errAt(v.tok, "%s 的参数 %s 要写常量，如 %s", objTilePlot, p, like)
		}
		if p == "style" && v.konst && !slices.Contains(tileStyles, int(v.kv)) {
			return cx{}, errAt(v.tok, "%s 的 style 只能是 plot.style_line、plot.style_stepline、plot.style_columns 或 plot.style_area", objTilePlot)
		}
	}
	if w := o.get("linewidth"); w.konst && w.kv <= 0 {
		return cx{}, errAt(w.tok, "%s 的参数 %s 要大于 0", objTilePlot, "linewidth")
	}
	none := func(*Machine) string { return naStr }
	id, title, key := o.num("id", nan), none, none
	if v := o.get("title"); given(v) && v.k == kStr {
		title = v.s
	}
	if v := o.get("plot_id"); given(v) && v.k == kStr {
		key = v.s
	}
	col, width, style := o.num("color", float64(colors["blue"])), o.num("linewidth", 1), o.get("style").number(StyleLine)
	base, line := o.num("histbase", nan), o.num("linestyle", LineSolid)
	return objX(objTilePlot, func(m *Machine) float64 {
		at, name, by := id(m), title(m), key(m)
		p := TilePlot{Title: shown(name), Color: col(m), Width: width(m), Style: int(style(m)), Histbase: base(m), LineStyle: int(line(m))}
		t := m.obj.tileCharts.find(at)
		if t == nil {
			return nan
		}
		if !(p.Width > 0) {
			m.runErr("%s 的参数 %s 要大于 0", objTilePlot, "linewidth")
		}
		if !slices.Contains(tileStyles, p.Style) {
			m.runErr("%s 的 style 只能是 plot.style_line、plot.style_stepline、plot.style_columns 或 plot.style_area", objTilePlot)
		}
		if by != naStr {
			for _, k := range t.plots {
				if was := m.obj.tilePlots.byID[k]; was != nil && was.key == by {
					if was.same(p) {
						return float64(k)
					}
					was = m.obj.tilePlots.edit(float64(k))
					p.Y, p.Colors = was.Y, was.Colors
					was.TilePlot = p
					return float64(k)
				}
			}
		}
		if len(t.plots) == maxTilePlots {
			m.runErr("一个 tile.chart 最多 %d 条绘图；用 var 声明，或给 plot_id，就不会每根 K 线都新建", maxTilePlots)
		}
		k := m.newID()
		m.obj.tilePlots.add(k, tilePlot{TilePlot: p, chart: int(at), key: by}, 0)
		t = m.obj.tileCharts.edit(at)
		t.plots = append(t.plots, k)
		return float64(k)
	}), nil
}

var tileStyles = []int{StyleLine, StyleStep, StyleColumns, StyleArea}

// same is whether p has the look of q, whatever its values.
func (p *tilePlot) same(q TilePlot) bool {
	like := func(a, b float64) bool { return a == b || a != a && b != b }
	return p.Title == q.Title && like(p.Color, q.Color) && p.Width == q.Width && p.Style == q.Style && like(p.Histbase, q.Histbase) && p.LineStyle == q.LineStyle
}

// number reads v, a number or na, def where it is not given.
func (v cx) number(def float64) func(*Machine) float64 {
	if absent(v) || v.k != kFloat || v.f == nil {
		return func(*Machine) float64 { return def }
	}
	return v.f
}

// tilePlotCall compiles the functions of a plot. One of a chart that was
// cleared since does nothing.
func tilePlotCall(name string, o objArgs) cx {
	id := o.num("id", nan)
	if name == "reset" {
		return voidX(func(m *Machine) {
			if p := m.obj.tilePlots.edit(id(m)); p != nil {
				p.Y, p.Colors = nil, nil
			}
		})
	}
	pos, y, col := o.num("position", nan), o.num("y", nan), o.num("color", nan)
	return voidX(func(m *Machine) {
		k, at, v, tint := id(m), pos(m), y(m), col(m)
		p := m.obj.tilePlots.find(k)
		if p == nil {
			return
		}
		t := m.obj.tileCharts.byID[p.chart]
		if t == nil {
			return
		}
		if !(at >= float64(t.first) && at < float64(t.first+len(t.x))) {
			if len(t.x) == 0 {
				m.runErr("tile.chart.plot.set_y 没有位置 %v：图上还没有 x 值", at)
			}
			m.runErr("tile.chart.plot.set_y 没有位置 %v，现在有的是 %d 到 %d", at, t.first, t.first+len(t.x)-1)
		}
		p = m.obj.tilePlots.edit(k)
		i := int(at) - t.first
		p.Y = padded(p.Y, i+1)
		p.Y[i] = v
		if p.Colors != nil || tint == tint {
			p.Colors = padded(p.Colors, i+1)
			p.Colors[i] = tint
		}
	})
}

// padded is v with at least n values, those that are new na.
func padded(v []float64, n int) []float64 {
	for len(v) < n {
		v = append(v, nan)
	}
	return v
}

// Tiles are the tiles the script has, in the order they are declared in, as
// the run left them.
func (m *Machine) Tiles() []Tile {
	if len(m.s.Tiles) == 0 {
		return nil
	}
	out := make([]Tile, len(m.s.Tiles))
	o := &m.obj
	for by := range out {
		out[by].TileDecl = &m.s.Tiles[by]
		out[by].Cols = len(m.s.Tiles[by].Heads)
		if len(o.tiles) == 0 {
			continue
		}
		if t := o.tileTables.byID[o.tiles[by]]; t != nil && t.decl == by {
			out[by].fill(t)
		}
		if t := o.tileCharts.byID[o.tiles[by]]; t != nil && t.decl == by {
			out[by].X, out[by].First = t.x, t.first
			for _, k := range t.plots {
				if p := o.tilePlots.byID[k]; p != nil {
					out[by].Plots = append(out[by].Plots, p.TilePlot)
				}
			}
		}
	}
	return out
}

// fill takes over the cells of t, without the rows below the last one that
// is set, and without heads the columns right of it.
func (t *Tile) fill(of *tileTable) {
	rows, cols := 0, t.Cols
	for i, c := range of.cells {
		if c.Set {
			rows, cols = i/of.width+1, max(cols, i%of.width+1)
		}
	}
	t.Cols = cols
	for r := range rows {
		t.Cells = append(t.Cells, of.cells[r*of.width:r*of.width+cols]...)
	}
}

func (o *objects) tilesSize() int64 {
	return room(o.tiles) + o.tileTables.size(func(t *tileTable) int64 {
		n := room(t.cells)
		for i := range t.cells {
			n += int64(len(t.cells[i].Text) + len(t.cells[i].Tooltip))
		}
		return n
	}) + o.tileCharts.size(func(t *tileChart) int64 { return room(t.x) + room(t.plots) }) +
		o.tilePlots.size(func(p *tilePlot) int64 { return room(p.Y) + room(p.Colors) + int64(len(p.Title)+len(p.key)) })
}
