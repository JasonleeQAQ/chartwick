package indicators

import (
	"math"
	"strconv"

	"candle/market"
	"candle/pine"

	"chartwick/internal/provider"
)

// resultMeta is what a result says of itself beside what the script made.
type resultMeta struct {
	id, title, short string
	series           provider.Series
	inputs           []InputSpec
}

func buildEmptyResult(meta resultMeta, s *pine.Script) *RunResult {
	pane := "separate"
	if s.Overlay {
		pane = "overlay"
	}
	return &RunResult{
		ID:        meta.id,
		Title:     meta.title,
		Short:     meta.short,
		Pane:      pane,
		Precision: s.Precision,
		Format:    s.Format,
		Symbol:    meta.series.Symbol,
		TF:        meta.series.TF,
		Session:   meta.series.Session,
		T:         []int64{},
		Inputs:    meta.inputs,
		Plots:     []PlotResult{},
		Warnings:  warningsOf(s),
		Look: Look{
			ExplicitOrder: s.ExplicitOrder, AboveChart: s.AboveChart, Scale: s.Scale,
			VisibleRange: s.VisibleRange, IsStrategy: s.IsStrategy, ScriptTF: s.Timeframe,
		},
	}
}

func warningsOf(s *pine.Script) []Diagnostic {
	if len(s.Warnings) == 0 {
		return nil
	}
	return diagnostics(s.Warnings)
}

// shownOf reads the display argument of what key names, "plot:3".
func shownOf(m *pine.Machine, key string) Shown {
	return Shown{
		NoScale: !m.Shows(key, pine.DisplayPriceScale), NoStatus: !m.Shows(key, pine.DisplayStatusLine), NoData: !m.Shows(key, pine.DisplayDataWindow),
	}
}

// extractRunResult copies what m drew; m goes on changing its own.
func extractRunResult(meta resultMeta, s *pine.Script, m *pine.Machine, bars []market.Bar, computeMs float64) *RunResult {
	times := make([]int64, len(bars))
	for i, b := range bars {
		times[i] = b.T / 1000
	}
	r := buildEmptyResult(meta, s)
	r.T = times
	r.Plots = extractPlots(s, m, len(bars))
	r.Hlines = extractHlines(s, m)
	r.Fills = extractFills(s, m, len(bars))
	r.Shapes = extractShapes(s, m, times)
	at := barTimes(times)
	r.Lines, r.Labels, r.Boxes = at.lines(m), at.labels(m), at.boxes(m)
	r.Extras = extractExtras(s, m, times)
	r.Logs = extractLogs(m, times)
	r.AlertConditions, r.Alerts = extractAlerts(s, m, len(bars), times)
	r.HasAlertCalls = s.HasAlertCall
	r.AlertEvents = extractAlertEvents(m, len(bars))
	for _, i := range m.InactiveInputs {
		if i < len(r.Inputs) {
			r.Inputs[i].Inactive = true
		}
	}
	r.ComputeMs = math.Round(computeMs*100) / 100
	return r
}

func extractPlots(s *pine.Script, m *pine.Machine, n int) []PlotResult {
	plots := make([]PlotResult, 0, len(s.Plots))
	for j, p := range s.Plots {
		if p.OHLC() {
			continue
		}
		vals := make(FloatSeries, n)
		if j < len(m.Plots) && len(m.Plots[j]) == n {
			copy(vals, m.Plots[j])
		} else {
			for i := range vals {
				vals[i] = math.NaN()
			}
		}
		if sl, ok := m.ShowLast["plot:"+strconv.Itoa(j)]; ok && sl > 0 && sl < n {
			for i := range n - sl {
				vals[i] = math.NaN()
			}
		}

		width := p.Width
		if j < len(m.PlotWidth) && m.PlotWidth[j] > 0 {
			width = m.PlotWidth[j]
		}
		offset := 0
		if j < len(m.PlotOffset) {
			offset = m.PlotOffset[j]
		}
		hidden := p.Hidden || !m.Shows("plot:"+strconv.Itoa(j), pine.DisplayPane)

		key := "plot:" + strconv.Itoa(j)
		pr := PlotResult{
			Index:        j,
			Title:        p.Title,
			Style:        plotStyleName(int(m.Look(key, "style", float64(p.Style)))),
			Color:        uint32ToCSS(p.Color, false),
			Width:        penWidth(width),
			Histbase:     finite(m.Look(key, "histbase", p.Histbase)),
			Offset:       offset,
			Hidden:       hidden,
			ForceOverlay: p.ForceOverlay,
			Values:       vals,
			TrackPrice:   m.Chose(key, "trackprice", p.TrackPrice),
			Join:         m.Chose(key, "join", p.Join),
			Format:       p.Format,
			Order:        p.Order,
			Shown:        shownOf(m, key),
		}
		if style := int(m.Look(key, "linestyle", float64(p.LineStyle))); style != pine.LineSolid {
			pr.LineStyle = lineStyleName(style)
		}
		if p.Precision >= 0 {
			pr.Precision = &p.Precision
		}

		if j < len(m.PlotColors) && len(m.PlotColors[j]) == n {
			uniform, cols := compressColors(m.PlotColors[j], false)
			if cols != nil {
				pr.Colors = cols
			} else if uniform != "" {
				pr.Color = uniform
			}
		}
		plots = append(plots, pr)
	}
	return plots
}

func extractHlines(s *pine.Script, m *pine.Machine) []HlineResult {
	var hlines []HlineResult
	for j, h := range s.Hlines {
		if !m.Shows("hline:"+strconv.Itoa(j), pine.DisplayPane) {
			continue
		}
		if j >= len(m.HlinePrice) || !isFinite(m.HlinePrice[j]) {
			continue
		}
		col := uint32ToCSS(h.Color, false)
		if j < len(m.HlineColor) {
			if c := packFloatToCSS(m.HlineColor[j], false); c != "" {
				col = c
			}
		}
		key := "hline:" + strconv.Itoa(j)
		hlines = append(hlines, HlineResult{
			Index: j,
			Title: h.Title,
			Price: m.HlinePrice[j],
			Color: col,
			Style: lineStyleName(int(m.Look(key, "linestyle", float64(h.Style)))),
			Width: penWidth(m.Look(key, "linewidth", h.Width)),
			Order: h.Order,
		})
	}
	return hlines
}

func extractFills(s *pine.Script, m *pine.Machine, n int) []FillResult {
	var fills []FillResult
	for j, f := range s.Fills {
		if f.Hidden || !m.Shows("fill:"+strconv.Itoa(j), pine.DisplayPane) {
			continue
		}
		fr := FillResult{
			Index:    j,
			Order:    f.Order,
			Title:    f.Title,
			A:        f.A,
			B:        f.B,
			Levels:   f.Levels,
			Gradient: f.Gradient,
		}
		if f.Gradient {
			if j < len(m.FillTopVal) && len(m.FillTopVal[j]) == n {
				fr.TopValues = append(FloatSeries(nil), m.FillTopVal[j]...)
			}
			if j < len(m.FillBotVal) && len(m.FillBotVal[j]) == n {
				fr.BottomValues = append(FloatSeries(nil), m.FillBotVal[j]...)
			}
			if j < len(m.FillTopCol) && len(m.FillTopCol[j]) == n {
				// Keep alpha=0 as rgba(...,0) for gradient stops!
				u, cols := compressColors(m.FillTopCol[j], true)
				if cols != nil {
					fr.TopColors = cols
				} else {
					fr.TopColor = u
				}
			}
			if j < len(m.FillBotCol) && len(m.FillBotCol[j]) == n {
				u, cols := compressColors(m.FillBotCol[j], true)
				if cols != nil {
					fr.BottomColors = cols
				} else {
					fr.BottomColor = u
				}
			}
			if fr.TopColor == "" && len(fr.TopColors) == 0 && fr.BottomColor == "" && len(fr.BottomColors) == 0 {
				continue
			}
		} else {
			if j < len(m.FillColors) && len(m.FillColors[j]) == n {
				u, cols := compressColors(m.FillColors[j], false)
				if cols != nil {
					fr.Colors = cols
				} else if u != "" {
					fr.Color = u
				} else {
					continue // completely transparent everywhere
				}
			} else {
				continue
			}
		}
		fills = append(fills, fr)
	}
	return fills
}

// extractShapes is the marks of plotshape, plotchar and plotarrow.
func extractShapes(s *pine.Script, m *pine.Machine, times []int64) []ShapeResult {
	n := len(times)
	var shapes []ShapeResult
	for j, sh := range s.Shapes {
		if !m.Shows("shape:"+strconv.Itoa(j), pine.DisplayPane) {
			continue
		}
		if j >= len(m.ShapeVals) || len(m.ShapeVals[j]) != n {
			continue
		}
		key := "shape:" + strconv.Itoa(j)
		location := int(m.Look(key, "location", float64(sh.Location)))
		off := 0
		if j < len(m.ShapeOff) {
			off = m.ShapeOff[j]
		}
		startBar := 0
		if sl, ok := m.ShowLast["shape:"+strconv.Itoa(j)]; ok && sl > 0 && sl < n {
			startBar = n - sl
		}
		defCol := uint32ToCSS(sh.Color, false)
		defTextCol := uint32ToCSS(sh.TextColor, false)
		var pts []ShapePoint
		for i := startBar; i < n; i++ {
			v := m.ShapeVals[j][i]
			if !pine.Truth(v) {
				continue
			}
			bi := i + off
			if bi < 0 || bi >= n {
				continue
			}
			pt := ShapePoint{T: times[bi]}
			if location == pine.LocAbsolute || sh.Arrow {
				if math.IsInf(v, 0) { // is at no price, and as an arrow would leave no height to the others
					continue
				}
				pt.V = v
			}
			if j < len(m.ShapeCols) && i < len(m.ShapeCols[j]) {
				c := packFloatToCSS(m.ShapeCols[j][i], false)
				if c != "" && c != defCol {
					pt.Color = c
				}
			}
			if j < len(m.ShapeTextCols) && i < len(m.ShapeTextCols[j]) {
				tc := packFloatToCSS(m.ShapeTextCols[j][i], false)
				if tc != "" && tc != defTextCol {
					pt.TextColor = tc
				}
			}
			pts = append(pts, pt)
		}
		if len(pts) == 0 {
			continue
		}
		shapes = append(shapes, ShapeResult{
			Index:        j,
			Order:        sh.Order,
			MinHeight:    int(m.Look(key, "minheight", float64(sh.MinHeight))),
			MaxHeight:    int(m.Look(key, "maxheight", float64(sh.MaxHeight))),
			Shown:        shownOf(m, key),
			Title:        sh.Title,
			Style:        shapeStyleName(int(m.Look(key, "style", float64(sh.Style)))),
			Char:         sh.Char,
			Location:     locationName(location),
			Size:         sizeName(sh.Size),
			Color:        defCol,
			Text:         sh.Text,
			TextColor:    defTextCol,
			Arrow:        sh.Arrow,
			ForceOverlay: sh.ForceOverlay,
			Points:       pts,
		})
	}
	return shapes
}
