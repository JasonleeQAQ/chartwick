package indicators

import (
	"encoding/json"
	"math"
	"slices"
	"strconv"

	"candle/pine"
)

// Extras are the parts of a result most scripts do not have.
type Extras struct {
	BgColors  []ColorRuns      `json:"bgcolors,omitempty"`
	BarColors []ColorRuns      `json:"barcolors,omitempty"`
	Candles   []CandleResult   `json:"candles,omitempty"`
	Tables    []TableObject    `json:"tables,omitempty"`
	LineFills []LineFillObject `json:"linefills,omitempty"`
	Polylines []PolylineObject `json:"polylines,omitempty"`
	Tiles     []TileObject     `json:"tiles,omitempty"`
	Strategy  *StrategyReport  `json:"strategy,omitempty"`
}

// ColorRuns is one bgcolor() or barcolor(): the bars it colors.
type ColorRuns struct {
	Index        int        `json:"index"`
	Order        int        `json:"order"`
	Title        string     `json:"title,omitempty"`
	ForceOverlay bool       `json:"forceOverlay,omitempty"`
	Runs         []ColorRun `json:"runs"`
}

// ColorRun is a color on the bars opening from T1 to T2, both included.
type ColorRun struct {
	T1    int64  `json:"t1"`
	T2    int64  `json:"t2"`
	Color string `json:"c"`
}

// CandleResult is a plotcandle() or plotbar(), aligned to RunResult.T.
type CandleResult struct {
	Index        int         `json:"index"`
	Title        string      `json:"title"`
	Style        string      `json:"style"` // candles, bars
	Offset       int         `json:"offset,omitempty"`
	Hidden       bool        `json:"hidden,omitempty"`
	ForceOverlay bool        `json:"forceOverlay,omitempty"`
	O            FloatSeries `json:"o"`
	H            FloatSeries `json:"h"`
	L            FloatSeries `json:"l"`
	C            FloatSeries `json:"c"`
	Color        string      `json:"color,omitempty"`
	Colors       ColorSeries `json:"colors,omitempty"`
	WickColor    string      `json:"wickColor,omitempty"`
	WickColors   ColorSeries `json:"wickColors,omitempty"`
	BorderColor  string      `json:"borderColor,omitempty"`
	BorderColors ColorSeries `json:"borderColors,omitempty"`
	Format       string      `json:"format,omitempty"` // its own, not the script's
	Precision    *int        `json:"precision,omitempty"`
	Order        int         `json:"order"`
	Shown
}

// TableObject is a table.new() grid at a corner or a side of the pane.
type TableObject struct {
	Position    string      `json:"position"` // top_left … bottom_right
	Cols        int         `json:"cols"`
	Rows        int         `json:"rows"`
	Bg          string      `json:"bg,omitempty"`
	Frame       string      `json:"frame,omitempty"`
	FrameWidth  float64     `json:"frameWidth,omitempty"`
	Border      string      `json:"border,omitempty"`
	BorderWidth float64     `json:"borderWidth,omitempty"`
	Overlay     bool        `json:"overlay,omitempty"`
	Cells       []TableCell `json:"cells"` // those the script set
	Merges      [][4]int    `json:"merges,omitempty"`
}

// TableCell is one cell; of merged cells the first one's holds for all.
type TableCell struct {
	Col       int     `json:"col"`
	Row       int     `json:"row"`
	Text      string  `json:"text,omitempty"`
	Width     float64 `json:"w,omitempty"` // percent of the pane, 0 to fit the text
	Height    float64 `json:"h,omitempty"`
	TextColor string  `json:"tc,omitempty"`
	Bg        string  `json:"bg,omitempty"`
	HAlign    string  `json:"hAlign"`
	VAlign    string  `json:"vAlign"`
	Size      string  `json:"size"`
	TextLook
}

// LineFillObject is the area between two lines, which are given whole: they
// may be hidden ones.
type LineFillObject struct {
	A       LineObject `json:"a"`
	B       LineObject `json:"b"`
	Color   string     `json:"color"`
	Overlay bool       `json:"overlay,omitempty"`
}

// PolylineObject is a path through points.
type PolylineObject struct {
	Points    []PolyPoint `json:"points"`
	Curved    bool        `json:"curved,omitempty"`
	Closed    bool        `json:"closed,omitempty"`
	LineColor string      `json:"lineColor,omitempty"`
	FillColor string      `json:"fillColor,omitempty"`
	LineStyle string      `json:"lineStyle"`
	LineWidth float64     `json:"lineWidth"`
	Overlay   bool        `json:"overlay,omitempty"`
}

// PolyPoint is a point at a bar, DX bars beyond it, and a price.
type PolyPoint struct {
	T  int64   `json:"t"`
	DX int     `json:"dx,omitempty"`
	P  float64 `json:"p"`
}

func extractExtras(s *pine.Script, m *pine.Machine, times []int64) Extras {
	at := barTimes(times)
	x := Extras{
		Candles: extractCandles(s, m, len(times)),
		Tables:  extractTables(m),
		Tiles:   extractTiles(m),
	}
	for j, bg := range s.Bgs {
		if j < len(m.BgColors) && m.Shows("bg:"+strconv.Itoa(j), pine.DisplayPane) {
			runs := colorRuns(m.BgColors[j], m.BgOff[j], m.ShowLast["bg:"+strconv.Itoa(j)], times)
			if len(runs) > 0 {
				x.BgColors = append(x.BgColors, ColorRuns{Index: j, Order: bg.Order, Title: bg.Title, ForceOverlay: bg.ForceOverlay, Runs: runs})
			}
		}
	}
	for j, bc := range s.Barcolors {
		if j < len(m.BarColors) && m.Shows("barcolor:"+strconv.Itoa(j), pine.DisplayPane) {
			runs := colorRuns(m.BarColors[j], m.BarColorOff[j], m.ShowLast["barcolor:"+strconv.Itoa(j)], times)
			if len(runs) > 0 {
				x.BarColors = append(x.BarColors, ColorRuns{Index: j, Title: bc.Title, Runs: runs})
			}
		}
	}
	for _, f := range m.LineFills() {
		a, okA := at.line(f.First)
		b, okB := at.line(f.Second)
		color := packFloatToCSS(f.Color, false)
		if okA && okB && color != "" {
			x.LineFills = append(x.LineFills, LineFillObject{A: a, B: b, Color: color, Overlay: f.First.Overlay})
		}
	}
	for _, pl := range m.Polylines() {
		o := PolylineObject{
			Curved: pl.Curved, Closed: pl.Closed,
			LineColor: packFloatToCSS(pl.LineColor, false), FillColor: packFloatToCSS(pl.FillColor, false),
			LineStyle: lineStyleName(pl.LineStyle), LineWidth: penWidth(pl.LineWidth), Overlay: pl.Overlay,
		}
		for _, p := range pl.Points {
			if !isFinite(p.Price) {
				continue
			}
			t, dx := at.of(p.Bar)
			o.Points = append(o.Points, PolyPoint{T: t, DX: dx, P: p.Price})
		}
		x.Polylines = append(x.Polylines, o)
	}
	return x
}

// colorRuns joins neighbouring bars of one color. off moves them to the
// right, showLast keeps the newest only where it is set.
func colorRuns(packed []float64, off, showLast int, times []int64) []ColorRun {
	n := len(times)
	first := 0
	if showLast > 0 && showLast < n {
		first = n - showLast
	}
	var runs []ColorRun
	var css cssCache
	last := -2
	for i := first; i < min(len(packed), n); i++ {
		at := i + off
		if at < 0 || at >= n {
			continue
		}
		c := css.of(packed[i], false)
		if c == "" {
			continue
		}
		if at == last+1 && runs[len(runs)-1].Color == c {
			runs[len(runs)-1].T2 = times[at]
		} else {
			runs = append(runs, ColorRun{T1: times[at], T2: times[at], Color: c})
		}
		last = at
	}
	return runs
}

func extractCandles(s *pine.Script, m *pine.Machine, n int) []CandleResult {
	var out []CandleResult
	for j, p := range s.Plots {
		if !p.OHLC() || j >= len(m.Plots) || j >= len(m.PlotCandles) || len(m.Plots[j]) != n {
			continue
		}
		key := "plot:" + strconv.Itoa(j)
		cs := m.PlotCandles[j]
		r := CandleResult{
			Index: j, Title: p.Title, Style: "candles", Order: p.Order, Shown: shownOf(m, key),
			Hidden:       p.Hidden || !m.Shows(key, pine.DisplayPane),
			ForceOverlay: p.ForceOverlay, Format: p.Format,
			O: slices.Clone(FloatSeries(cs.Open)), H: slices.Clone(FloatSeries(cs.High)),
			L: slices.Clone(FloatSeries(cs.Low)), C: slices.Clone(FloatSeries(m.Plots[j])),
		}
		if p.Precision >= 0 {
			r.Precision = &p.Precision
		}
		if p.Style == pine.StyleBars {
			r.Style = "bars"
		}
		if j < len(m.PlotOffset) {
			r.Offset = m.PlotOffset[j]
		}
		if sl := m.ShowLast[key]; sl > 0 && sl < n {
			for i := range n - sl {
				r.O[i], r.H[i], r.L[i], r.C[i] = math.NaN(), math.NaN(), math.NaN(), math.NaN()
			}
		}
		r.Color, r.Colors = compressColors(m.PlotColors[j], false)
		if r.Style == "candles" {
			r.WickColor, r.WickColors = compressColors(cs.Wick, false)
			r.BorderColor, r.BorderColors = compressColors(cs.Border, false)
		}
		out = append(out, r)
	}
	return out
}

func extractTables(m *pine.Machine) []TableObject {
	var out []TableObject
	for _, t := range m.Tables() {
		o := TableObject{
			Position: positionName(t.Position), Cols: t.Cols, Rows: t.Rows,
			Bg: packFloatToCSS(t.Bg, false), Frame: packFloatToCSS(t.Frame, false), FrameWidth: borderWidth(t.FrameWidth),
			Border: packFloatToCSS(t.Border, false), BorderWidth: borderWidth(t.BorderWidth),
			Overlay: t.Overlay, Cells: []TableCell{},
		}
		for i, c := range t.Cells {
			if !c.Set || t.Cols <= 0 {
				continue
			}
			o.Cells = append(o.Cells, TableCell{
				Col: i % t.Cols, Row: i / t.Cols, Text: c.Text,
				Width: finite(c.Width), Height: finite(c.Height),
				TextColor: packFloatToCSS(c.TextColor, false), Bg: packFloatToCSS(c.Bg, false),
				HAlign: alignName(c.HAlign), VAlign: vAlignName(c.VAlign), Size: sizeName(c.TextSize), TextLook: textLook(c.TextLook),
			})
		}
		for _, g := range t.Merges {
			o.Merges = append(o.Merges, [4]int{g.Col0, g.Row0, g.Col1, g.Row1})
		}
		out = append(out, o)
	}
	return out
}

// finite is v, or 0 where JSON has no way to write it.
func finite(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return v
}

// isFinite is whether JSON has a way to write v.
func isFinite(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }

// maxPen is wider than any line one could want.
const maxPen = 1000

// penWidth is the width w of a line: 1 where a script gives none that is one.
func penWidth(w float64) float64 {
	if !(w > 0) || math.IsInf(w, 0) {
		return 1
	}
	return min(w, maxPen)
}

// borderWidth is penWidth of a border, which can be left out with 0.
func borderWidth(w float64) float64 {
	if w <= 0 {
		return 0
	}
	return penWidth(w)
}

// num marshals NaN and the infinities as null.
type num float64

func (v num) MarshalJSON() ([]byte, error) {
	if f := float64(v); !math.IsNaN(f) && !math.IsInf(f, 0) {
		return json.Marshal(f)
	}
	return []byte("null"), nil
}
