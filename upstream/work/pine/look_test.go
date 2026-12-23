package pine

import (
	"fmt"
	"math"
	"slices"
	"testing"
)

func runLook(t *testing.T, src string, env Env) (*Script, *Machine) {
	t.Helper()
	s, err := Compile(src)
	if err != nil {
		t.Fatal(err)
	}
	m := s.Run(nil, testBars(50), nil, 0, env)
	if m.Err != nil {
		t.Fatal(m.Err)
	}
	return s, m
}

func TestTextLook(t *testing.T) {
	_, m := runLook(t, `//@version=6
indicator("x", overlay = true)
if barstate.islast
    l = label.new(bar_index, close, "a\nb", textalign = text.align_left, tooltip = "tip", text_font_family = font.family_monospace, text_formatting = text.format_bold)
    k = label.new(bar_index, close, "k")
    k.set_tooltip("later")
    k.set_textalign(text.align_right)
    label.set_text_font_family(k, font.family_monospace)
    label.set_text_formatting(k, text.format_bold + text.format_italic)
    b = box.new(1, 2, 3, 1, text = "long", text_wrap = text.wrap_auto, text_font_family = font.family_monospace)
    c = box.new(1, 2, 3, 1)
    c.set_text_wrap(text.wrap_auto)
    c.set_text_formatting(text.format_italic)
    t = table.new(position.top_right, 2, 1)
    t.cell(0, 0, "a", tooltip = "cell", text_formatting = text.format_bold)
    t.cell(1, 0, "b")
    t.cell_set_tooltip(1, 0, "set")
    t.cell_set_text_font_family(1, 0, font.family_monospace)
`, Env{})
	labels := m.Labels()
	if len(labels) != 2 {
		t.Fatalf("%d labels", len(labels))
	}
	if l := labels[0]; l.TextLook != (TextLook{"tip", true, FormatBold}) || l.TextAlign != AlignLeft {
		t.Errorf("label: %+v", l)
	}
	if l := labels[1]; l.TextLook != (TextLook{"later", true, FormatBold | FormatItalic}) || l.TextAlign != AlignRight {
		t.Errorf("label set later: %+v", l)
	}
	boxes := m.Boxes()
	if b := boxes[0]; !b.Wrap || !b.Mono {
		t.Errorf("box: %+v", b)
	}
	if b := boxes[1]; !b.Wrap || b.Format != FormatItalic {
		t.Errorf("box set later: %+v", b)
	}
	cells := m.Tables()[0].Cells
	if len(cells) != 2 || cells[0].Tooltip != "cell" || cells[0].Format != FormatBold || cells[1].Tooltip != "set" || !cells[1].Mono {
		t.Errorf("cells: %+v", cells)
	}
}

func TestPlotLook(t *testing.T) {
	s, _ := runLook(t, `//@version=6
indicator("x", timeframe = "D", timeframe_gaps = false, explicit_plot_zorder = true)
bgcolor(color.red)
a = plot(close, trackprice = true, precision = 3, format = format.price)
h = hline(1)
b = plot(open, style = plot.style_stepline_diamond)
c = plot(high, style = plot.style_circles, join = true)
fill(a, b, color.red)
plotarrow(close - open, minheight = 7, maxheight = 30)
plotshape(true, precision = 0)
`, Env{})
	if !s.HasTimeframe || s.Timeframe != "D" || s.TimeframeGaps || !s.ExplicitOrder || s.VisibleRange {
		t.Errorf("script: %v %q %v %v", s.HasTimeframe, s.Timeframe, s.TimeframeGaps, s.ExplicitOrder)
	}
	if p := s.Plots[0]; !p.TrackPrice || p.Precision != 3 || p.Format != "price" || p.Order != 1 {
		t.Errorf("plot: %+v", p)
	}
	if p := s.Plots[1]; p.Style != StyleStepDiamond || p.Precision != -1 {
		t.Errorf("plot: %+v", p)
	}
	if !s.Plots[2].Join {
		t.Error("not joined")
	}
	order := []int{s.Bgs[0].Order, s.Plots[0].Order, s.Hlines[0].Order, s.Plots[1].Order, s.Plots[2].Order, s.Fills[0].Order, s.Shapes[0].Order, s.Shapes[1].Order}
	if !slices.Equal(order, []int{0, 1, 2, 3, 4, 5, 6, 7}) {
		t.Errorf("order: %v", order)
	}
	if a := s.Shapes[0]; a.MinHeight != 7 || a.MaxHeight != 30 || s.Shapes[1].Precision != 0 {
		t.Errorf("shapes: %+v", s.Shapes)
	}
}

func TestInputSeries(t *testing.T) {
	src := `//@version=6
indicator("x")
s = input.source(close, "Source")
n = input.int(2)
plot(s)
plot(ta.sma(s, 3))
plot(s[1])
plot(request.security(syminfo.tickerid, timeframe.period, s))
`
	s, err := Compile(src)
	if err != nil {
		t.Fatal(err)
	}
	bars := testBars(50)
	vals := make([]float64, 50)
	for i := range vals {
		vals[i] = float64(i * i)
	}
	vals[0] = nan
	env := Env{Period: "60", IntervalMs: 3600000, InputSeries: map[int][]float64{0: vals}}
	m := s.Run(nil, bars, nil, 0, env)
	if m.Err != nil {
		t.Fatal(m.Err)
	}
	if m.Plots[0][10] != 100 || m.Plots[1][10] != (100+81+64)/3.0 || m.Plots[2][10] != 81 {
		t.Errorf("values %v %v %v", m.Plots[0][10], m.Plots[1][10], m.Plots[2][10])
	}
	// The newest value moves with the newest bar; an earlier one starts again.
	next := slices.Clone(vals)
	next[49] = 7
	env.InputSeries = map[int][]float64{0: next}
	m = s.Run(m, bars, nil, 49, env)
	if m.Plots[0][49] != 7 || m.Plots[0][48] != 48*48 {
		t.Errorf("newest: %v %v", m.Plots[0][48], m.Plots[0][49])
	}
	next = slices.Clone(next)
	next[20] = -1
	env.InputSeries = map[int][]float64{0: next}
	m = s.Run(m, bars, nil, 49, env)
	if m.Plots[0][20] != -1 {
		t.Errorf("an earlier value changed: %v", m.Plots[0][20])
	}
	// Too few values: na, no panic.
	env.InputSeries = map[int][]float64{0: vals[:5]}
	if m = s.Run(nil, bars, nil, 0, env); m.Err != nil || !math.IsNaN(m.Plots[0][10]) {
		t.Errorf("short series: %v %v", m.Err, m.Plots[0][10])
	}
}

func TestVisibleRangeReruns(t *testing.T) {
	src := "//@version=6\nindicator(\"x\")\nplot(time >= chart.left_visible_bar_time ? 1 : 0)\n"
	s, err := Compile(src)
	if err != nil {
		t.Fatal(err)
	}
	if !s.VisibleRange {
		t.Fatal("not known to read the visible range")
	}
	bars := testBars(50)
	at := func(i int) Env {
		return Env{Period: "60", IntervalMs: 3600000, VisibleFrom: bars[i].T, VisibleTo: bars[49].T}
	}
	m := s.Run(nil, bars, nil, 0, at(10))
	m = s.Run(m, bars, nil, 49, at(20))
	if m.Plots[0][15] != 0 || m.Plots[0][20] != 1 {
		t.Errorf("not run again for a new range: %v %v", m.Plots[0][15], m.Plots[0][20])
	}
}

func TestSignatures(t *testing.T) {
	names := Names()
	for _, s := range Signatures() {
		if !slices.Contains(names, s.Name+"(") && !slices.Contains(names, s.Name) && s.Name != "timestamp" {
			t.Errorf("%s has a signature but is not a name", s.Name)
		}
	}
	var got Signature
	for _, s := range Signatures() {
		if s.Name == "array.push" {
			got = s
		}
	}
	if got.Method != "array" || !slices.Equal(got.Params, []string{"id", "value"}) {
		t.Errorf("array.push: %+v", got)
	}
}

func TestPeriodText(t *testing.T) {
	daily := testEnv
	daily.Period, daily.IntervalMs = "D", 86_400_000
	for version, want := range map[int]float64{5: 1, 6: 2} {
		s, err := Compile(fmt.Sprintf("//@version=%d\nindicator(\"x\")\nplot(timeframe.period == \"D\" ? 1 : timeframe.period == \"1D\" ? 2 : 3)", version))
		if err != nil {
			t.Fatal(err)
		}
		checkPlot(t, s.Run(nil, closes(1), nil, 0, daily), 0, want)
	}
}
