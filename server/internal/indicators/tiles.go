package indicators

import (
	"bytes"
	"math"
	"slices"
	"strconv"
	"strings"

	"candle/pine"
)

// TileObject is a tile.table() or a tile.chart(): what a script shows beside
// the chart, in the order the tiles are declared in.
type TileObject struct {
	Title       string     `json:"title"`
	Description string     `json:"description,omitempty"`
	Table       *TileTable `json:"table,omitempty"`
	Chart       *TileChart `json:"chart,omitempty"`
}

// TileTable is a table with one row of heads, or none.
type TileTable struct {
	Cols  int        `json:"cols"`
	Rows  int        `json:"rows"`
	Grid  bool       `json:"grid,omitempty"`
	Heads []TileHead `json:"heads,omitempty"`
	Cells []TileCell `json:"cells"` // those the script set
}

// TileHead is the head of a column; Hidden until it is asked for.
type TileHead struct {
	Title    string `json:"title"`
	Format   string `json:"format"` // price, volume, percent, date, time, datetime
	Sortable bool   `json:"sortable,omitempty"`
	Hidden   bool   `json:"hidden,omitempty"`
}

// TileCell has a text, a number or, with NA, a number that is none.
type TileCell struct {
	Col       int      `json:"col"`
	Row       int      `json:"row"`
	Text      string   `json:"text,omitempty"`
	Value     *float64 `json:"v,omitempty"`
	NA        bool     `json:"na,omitempty"`
	TextColor string   `json:"tc,omitempty"`
	Bg        string   `json:"bg,omitempty"`
	Tooltip   string   `json:"tooltip,omitempty"`
}

// TileChart has its own x values, plain numbers or, with XFormat, times in
// milliseconds.
type TileChart struct {
	XFormat   string      `json:"xFormat,omitempty"` // date, time, datetime
	YFormat   string      `json:"yFormat"`           // price, percent, volume
	Precision int         `json:"precision"`
	X         exactSeries `json:"x"`
	Plots     []TilePlot  `json:"plots"`
}

// TilePlot is one plot of a tile's chart. Y and Colors may be shorter than
// X: there is nothing after them.
type TilePlot struct {
	Title     string      `json:"title,omitempty"`
	Style     string      `json:"style"` // line, step, columns, area
	Color     string      `json:"color,omitempty"`
	Width     float64     `json:"width"`
	LineStyle string      `json:"lineStyle,omitempty"` // dashed, dotted
	Histbase  *float64    `json:"histbase,omitempty"`
	Y         FloatSeries `json:"y"`
	Colors    ColorSeries `json:"colors,omitempty"` // null where it is Color
}

// exactSeries are numbers with all their digits, as times need them.
type exactSeries []float64

func (s exactSeries) MarshalJSON() ([]byte, error) {
	b := bytes.NewBuffer(make([]byte, 0, len(s)*14+2))
	b.WriteByte('[')
	for i, v := range s {
		if i > 0 {
			b.WriteByte(',')
		}
		v = finite(v)
		format := byte('f')
		if a := math.Abs(v); a >= 1e21 || a > 0 && a < 1e-6 {
			format = 'e'
		}
		b.WriteString(strconv.FormatFloat(v, format, -1, 64))
	}
	b.WriteByte(']')
	return b.Bytes(), nil
}

func extractTiles(m *pine.Machine) []TileObject {
	var out []TileObject
	for _, t := range m.Tiles() {
		o := TileObject{Title: oneLine(t.Title), Description: oneLine(t.Description)}
		if t.Chart {
			o.Chart = tileChart(t)
		} else {
			o.Table = tileTable(t)
		}
		out = append(out, o)
	}
	return out
}

func tileTable(t pine.Tile) *TileTable {
	o := &TileTable{Cols: t.Cols, Grid: t.Grid, Cells: []TileCell{}}
	for _, h := range t.Heads {
		o.Heads = append(o.Heads, TileHead{Title: oneLine(h.Title), Format: h.Format, Sortable: h.Sortable, Hidden: h.Hidden})
	}
	if t.Cols > 0 {
		o.Rows = len(t.Cells) / t.Cols
	}
	for i, c := range t.Cells {
		if !c.Set {
			continue
		}
		cell := TileCell{
			Col: i % t.Cols, Row: i / t.Cols, Tooltip: c.Tooltip,
			TextColor: withAlpha(c.TextColor, 255, 255), Bg: withAlpha(c.Bg, 0, 128),
		}
		switch {
		case c.IsText:
			cell.Text = oneLine(c.Text)
		case !isFinite(c.Value):
			cell.NA = true
		default:
			v := c.Value
			cell.Value = &v
		}
		o.Cells = append(o.Cells, cell)
	}
	return o
}

func tileChart(t pine.Tile) *TileChart {
	keep := func(v float64) bool { return isFinite(v) && (t.XFormat == "" || math.Abs(v) <= maxDate) }
	o := &TileChart{XFormat: t.XFormat, YFormat: t.YFormat, Precision: t.Precision, X: placed(t.X, t.X, keep), Plots: []TilePlot{}}
	for _, p := range t.Plots {
		q := TilePlot{
			Title: oneLine(p.Title), Style: tileStyles[p.Style], Color: packFloatToCSS(p.Color, false), Width: penWidth(p.Width),
			Y: placed(p.Y, t.X, keep),
		}
		if p.LineStyle != pine.LineSolid {
			q.LineStyle = lineStyleName(p.LineStyle)
		}
		if q.Style == "" {
			q.Style = "line"
		}
		if isFinite(p.Histbase) {
			base := p.Histbase
			q.Histbase = &base
		}
		if slices.ContainsFunc(p.Colors, func(c float64) bool { return c == c }) {
			var css cssCache
			colors := placed(p.Colors, t.X, keep)
			q.Colors = make(ColorSeries, len(colors))
			for i, c := range colors {
				q.Colors[i] = css.of(c, true)
			}
		}
		o.Plots = append(o.Plots, q)
	}
	return o
}

// maxDate is the last millisecond that a date of a page can be.
const maxDate = 8.64e15

// placed is what of v, which may be shorter than x, stands at an x to keep.
func placed(v, x []float64, keep func(x float64) bool) []float64 {
	out := make([]float64, 0, len(v))
	for i := range min(len(v), len(x)) {
		if keep(x[i]) {
			out = append(out, v[i])
		}
	}
	return out
}

var tileStyles = map[int]string{pine.StyleLine: "line", pine.StyleStep: "step", pine.StyleColumns: "columns", pine.StyleArea: "area"}

// oneLine is s as a tile shows it: any row of blanks and line breaks is one
// blank.
func oneLine(s string) string { return strings.Join(strings.Fields(s), " ") }

// withAlpha is a packed color as CSS, no more transparent than least and no
// less than most.
func withAlpha(v float64, least, most uint8) string {
	r, g, b, a, ok := pine.Unpack(v)
	if !ok {
		return ""
	}
	return rgbaToCSS(r, g, b, min(max(a, least), most), false)
}

// sameTiles is whether a page that has a need not be sent b. Unlike
// reflect.DeepEqual it takes two gaps of a chart as the same.
func sameTiles(a, b TileObject) bool {
	if a.Title != b.Title || a.Description != b.Description || (a.Table == nil) != (b.Table == nil) || (a.Chart == nil) != (b.Chart == nil) {
		return false
	}
	if t, u := a.Table, b.Table; t != nil {
		return t.Cols == u.Cols && t.Rows == u.Rows && t.Grid == u.Grid && slices.Equal(t.Heads, u.Heads) &&
			slices.EqualFunc(t.Cells, u.Cells, func(c, d TileCell) bool {
				same := samePointed(c.Value, d.Value)
				c.Value, d.Value = nil, nil
				return same && c == d
			})
	}
	c, d := a.Chart, b.Chart
	return c == nil || c.XFormat == d.XFormat && c.YFormat == d.YFormat && c.Precision == d.Precision && slices.Equal(c.X, d.X) &&
		slices.EqualFunc(c.Plots, d.Plots, func(p, q TilePlot) bool {
			return p.Title == q.Title && p.Style == q.Style && p.Color == q.Color && p.Width == q.Width && p.LineStyle == q.LineStyle &&
				samePointed(p.Histbase, q.Histbase) && slices.Equal(p.Colors, q.Colors) &&
				slices.EqualFunc(p.Y, q.Y, func(v, w float64) bool { return v == w || v != v && w != w })
		})
}

func samePointed(a, b *float64) bool { return a == b || a != nil && b != nil && *a == *b }

func (t *TileObject) bound(r *room) {
	r.cut(&t.Title)
	r.cut(&t.Description)
	if t.Table != nil {
		for i := range t.Table.Heads {
			r.cut(&t.Table.Heads[i].Title)
		}
		for i := range t.Table.Cells {
			r.cut(&t.Table.Cells[i].Text)
			r.cut(&t.Table.Cells[i].Tooltip)
		}
	}
	if t.Chart != nil {
		for i := range t.Chart.Plots {
			r.cut(&t.Chart.Plots[i].Title)
		}
	}
}

// bytes is about what t takes beside its texts.
func (t *TileObject) bytes() int64 {
	n := int64(128)
	if t.Table != nil {
		n += int64(144*len(t.Table.Cells) + 48*len(t.Table.Heads))
	}
	if t.Chart != nil {
		n += int64(8 * len(t.Chart.X))
		for _, p := range t.Chart.Plots {
			n += int64(128 + 8*len(p.Y) + 16*len(p.Colors))
		}
	}
	return n
}
