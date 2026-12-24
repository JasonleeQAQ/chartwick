package pine

import (
	"math"
	"reflect"
	"strings"
	"testing"

	"candle/lang"
	"candle/market"
)

// Tiles as the manual's page on them describes them (visuals/tiles, read on
// 24 December 2026).

const tileTop = "//@version=6\nindicator(\"t\", overlay = true)\n"

func TestTileTable(t *testing.T) {
	s, m := run(t, tileTop+`name = tile.table.header_cell("Name", sortable = true)
price = tile.table.header_cell("Price")
seen = tile.table.header_cell("Seen", tile.format.datetime, display = display.none)
tile.table tt = tile.table("Values", "what there is", grid = true, headers = [name, price, seen, price])
put(tile.table where, int row, string says) =>
    where.cell(0, row, says)
if barstate.islast
    put(tt, 0, "a  b\nc")
    tt.cell(1, 0, close, text_color = color.red, tooltip = "last")
    tt.cell(2, 0, time)
    tile.table.cell(tile_id = tt, column = 0, row = 2, text = "third")
    tt.cell(1, 2, na)
    tt.cell(1, 2, float(na), bgcolor = color.new(color.red, 85))
    tt.cell(3, 1, "gone")
    tt.clear(3, 1)
plot(close)
`, closes(1, 2, 3.5))
	if len(s.Warnings) != 0 {
		t.Fatalf("warnings %v", s.Warnings)
	}
	d := s.Tiles[0]
	if d.Title != "Values" || d.Description != "what there is" || !d.Grid || d.Chart || len(s.Tiles) != 1 {
		t.Errorf("declared %+v", d)
	}
	if want := []TileHead{{"Name", TilePrice, true, false}, {"Price", TilePrice, false, false}, {"Seen", TileDatetime, false, true}, {"Price", TilePrice, false, false}}; !reflect.DeepEqual(d.Heads, want) {
		t.Errorf("heads %+v", d.Heads)
	}
	x := m.Tiles()[0]
	if x.Cols != 4 || len(x.Cells) != 12 {
		t.Fatalf("%d columns, %d cells", x.Cols, len(x.Cells))
	}
	if c := x.Cells[0]; !c.IsText || c.Text != "a  b\nc" {
		t.Errorf("text %+v", c)
	}
	if c := x.Cells[1]; c.IsText || c.Value != 3.5 || c.Tooltip != "last" || c.TextColor != float64(colors6["red"]) || c.Bg == c.Bg {
		t.Errorf("number %+v", c)
	}
	if c := x.Cells[2]; c.Value != float64(m.bars[2].T) {
		t.Errorf("time %+v", c)
	}
	if c := x.Cells[7]; c.Set {
		t.Errorf("cleared %+v", c)
	}
	if c := x.Cells[9]; !c.Set || c.IsText || c.Value == c.Value || opacity(c.Bg) == 0 {
		t.Errorf("na %+v", c)
	}
}

// Without heads a table is as large as what is in it, and it is there, empty,
// before anything is.
func TestTileTableGrows(t *testing.T) {
	_, m := run(t, tileTop+`tt = tile.table("Free")
other = tile.table("Empty")
if barstate.islast
    tt.cell(4, 6, "corner")
    tt.cell(5, 7, "off")
    tt.clear(5)
`, closes(1, 2))
	x := m.Tiles()
	if len(x) != 2 || x[0].Cols != 5 || len(x[0].Cells) != 35 || x[0].Cells[34].Text != "corner" || x[1].Cols != 0 || x[1].Title != "Empty" {
		t.Errorf("%+v", x)
	}
}

func TestTileClear(t *testing.T) {
	for call, left := range map[string]string{
		"clear()": "", "clear(2)": "00 10 30 01 11 31 02 12 32", "clear(na, 1)": "00 10 20 30 02 12 22 32", "clear(1, 2)": "00 10 20 30 01 11 21 31 02 22 32",
		"clear(0, 0, 2, 1)": "30 31 02 12 22 32", "clear(end_column = 1)": "", "clear(1, na, 3)": "00 01 02",
	} {
		_, m := run(t, tileTop+`tt = tile.table("x")
for r = 0 to 2
    for c = 0 to 3
        tt.cell(c, r, str.tostring(c) + str.tostring(r))
tt.`+call+"\n", closes(1))
		var got []string
		for _, c := range m.Tiles()[0].Cells {
			if c.Set {
				got = append(got, c.Text)
			}
		}
		if g := strings.Join(got, " "); g != left {
			t.Errorf("%s leaves %q, want %q", call, g, left)
		}
	}
}

func TestTileChart(t *testing.T) {
	s, m := run(t, tileTop+`tc = tile.chart("Values", x_format = tile.format.date, y_format = tile.format.percent, y_precision = 3)
var early = tc.plot("early", color.green, 2, plot.style_columns, histbase = 5)
tc.push_x(10 + bar_index * bar_index)
early.set_y(tc.length() - 1, close, close > 2 ? color.red : na)
late = tc.plot("late", plot_id = "p", linestyle = plot.linestyle_dashed)
if bar_index == 3
    late.set_y(1, 7)
    early.set_y(0, na)
    early.set_y(2, 9)
plot(tc.length())
`, closes(1, 2, 3, 4))
	d := s.Tiles[0]
	if !d.Chart || d.XFormat != TileDate || d.YFormat != TilePercent || d.Precision != 3 {
		t.Errorf("declared %+v", d)
	}
	checkPlot(t, m, 0, 1, 2, 3, 4)
	x := m.Tiles()[0]
	if !reflect.DeepEqual(x.X, []float64{10, 11, 14, 19}) || x.First != 0 || len(x.Plots) != 2 {
		t.Fatalf("%+v", x)
	}
	a, b := x.Plots[0], x.Plots[1]
	if a.Title != "early" || a.Color != float64(colors["green"]) || a.Width != 2 || a.Style != StyleColumns || a.Histbase != 5 ||
		a.Y[0] == a.Y[0] || a.Y[1] != 2 || a.Y[2] != 9 || a.Y[3] != 4 || a.Colors[2] == a.Colors[2] || a.Colors[3] != float64(colors6["red"]) {
		t.Errorf("%+v", a)
	}
	if b.Title != "late" || b.Color != float64(colors["blue"]) || b.Width != 1 || b.Style != StyleLine || b.LineStyle != LineDashed || b.Histbase == b.Histbase || len(b.Y) != 2 || b.Y[1] != 7 {
		t.Errorf("%+v", b)
	}
}

// The 2001st value drops the oldest 200; places are counted on.
func TestTileChartDropsTheOldest(t *testing.T) {
	src := tileTop + `tc = tile.chart("x")
var p = tc.plot("a")
var q = tc.plot("b")
tc.push_x(bar_index)
p.set_y(bar_index, bar_index, bar_index == 250 ? color.red : na)
if bar_index < 100
    q.set_y(bar_index, 1)
if bar_index == 2100
    p.set_y(%, -1)
plot(tc.length())
`
	_, m := run(t, strings.ReplaceAll(src, "%", "200"), closes(make([]float64, 2101)...))
	x := m.Tiles()[0]
	if x.First != 200 || len(x.X) != 1901 || x.X[0] != 200 || m.Plots[0][2100] != 2101 {
		t.Fatalf("first %d, %d values from %v, length %v", x.First, len(x.X), x.X[0], m.Plots[0][2100])
	}
	if p := x.Plots[0]; len(p.Y) != 1901 || p.Y[0] != -1 || p.Y[1900] != 2100 || p.Colors[50] != float64(colors6["red"]) || p.Colors[51] == p.Colors[51] {
		t.Errorf("%d values, %v … %v", len(p.Y), p.Y[0], p.Y[1900])
	}
	if q := x.Plots[1]; len(q.Y) != 0 {
		t.Errorf("%d values left", len(q.Y))
	}
	if m := runLimited(t, strings.TrimPrefix(strings.ReplaceAll(src, "%", "199"), tileTop), closes(make([]float64, 2101)...)); m.Err == nil {
		t.Error("a place that is gone was set")
	}
}

func TestTileChartClear(t *testing.T) {
	_, m := run(t, tileTop+`tc = tile.chart("x")
var keep = tc.plot("kept in var")
if bar_index == 2
    tc.clear()
    keep.set_y(5, 1)
    keep.reset()
tc.push_x(bar_index)
p = tc.plot("again", plot_id = "k")
p.set_y(tc.length() - 1, close)
plot(tc.length())
`, closes(1, 2, 3, 4))
	checkPlot(t, m, 0, 1, 2, 1, 2)
	x := m.Tiles()[0]
	if len(x.Plots) != 1 || x.Plots[0].Title != "again" || !reflect.DeepEqual(x.X, []float64{2, 3}) || !reflect.DeepEqual(x.Plots[0].Y, []float64{3, 4}) {
		t.Errorf("%+v", x)
	}
}

func TestTileErrors(t *testing.T) {
	defer lang.Set("")
	lang.Set("en")
	chart := "tc = tile.chart(\"c\")\np = tc.plot(plot_id = \"p\")\n"
	for _, c := range []struct{ body, says string }{
		{"a = tile.table(\"1\")\nb = tile.table(\"2\")\nc = tile.table(\"3\")\nd = tile.table(\"4\")", "6:"},
		{"if true\n    tile.table(\"1\")", "4:"},
		{"f() =>\n    tile.table(\"1\")\n    1\nf()", "4:"},
		{"tile.table(\"a\" + str.tostring(close))", "3:"},
		{"tile.table(input.string(\"a\"))", "3:"},
		{"tile.table(na)", "3:"},
		{"tile.table()", "3:"},
		{"tile.chart(\"c\")", "3:"},
		{"tile.chart(\"c\", x_format = tile.format.price)\n", "3:"},
		{"tile.chart(\"c\", y_format = tile.format.date)\n", "3:"},
		{"tile.chart(\"c\", y_format = format.percent)\n", "3:"},
		{"tile.chart(\"c\", y_precision = 17)\n", "3:"},
		{chart + "x = request.security(\"A\", \"D\", tc.length())\nplot(x)", "5:"},
		{"h = tile.table.header_cell(\"a\")\nh := tile.table.header_cell(\"b\")", "4:"},
		{"tile.table(\"a\", headers = tile.table.header_cell(\"b\"))", "3:"},
		{"tile.table(\"a\", headers = [1, 2])", "3:"},
		{"t = tile.table(\"a\")\nt.cell(0, 0)", "4:"},
		{"t = tile.table(\"a\")\nt.cell(0, 0, true)", "4:"},
		{"t = tile.table(\"a\")\nt.header_cell(\"a\")", "4:"},
		{"t = tile.table(\"a\")\nt.push_x(1)", "4:"},
		{"tc = tile.chart(\"c\")\nplot(tc.length())", "3:"},
		{"tc = tile.chart(\"c\")\ntc.plot(style = plot.style_circles)", "4:"},
		{"tile.table(\"a\", headers = [" + strings.TrimSuffix(strings.Repeat("tile.table.header_cell(\"h\"), ", 51), ", ") + "])", "3:"},
		{"tile.new(\"a\")", "3:"},
		{"tile.tabel(\"a\")", "3:"},
	} {
		_, err := Compile(tileTop + c.body + "\n")
		if err == nil {
			t.Errorf("compiled:\n%s", c.body)
			continue
		}
		e := Errors(err)[0]
		if e.Line != int(c.says[0]-'0') {
			t.Errorf("line %d, want %s: %s\n%s", e.Line, c.says, e.Msg, c.body)
		}
		if strings.Contains(e.Msg, "%!") || e.Msg == e.Zh && c.body != "" {
			t.Errorf("no English words: %q", e.Msg)
		}
	}
	for _, body := range []string{
		"t = tile.table(\"a\")\nt.cell(50, 0, 1)",
		"t = tile.table(\"a\")\nt.cell(0, 50, 1)",
		"t = tile.table(\"a\")\nt.cell(-1, 0, 1)",
		"t = tile.table(\"a\")\nt.cell(int(na), 0, 1)",
		"t = tile.table(\"a\", headers = [tile.table.header_cell(\"h\")])\nt.cell(1, 0, 1)",
		"t = tile.table(\"a\")\nt.clear(3, 0, 2, 0)",
		"t = tile.table(\"a\")\nt.clear(0, 3, 0, 2)",
		chart + "tc.push_x(1)\ntc.push_x(1)",
		chart + "tc.push_x(2)\ntc.push_x(1.5)",
		chart + "tc.push_x(na)",
		chart + "p.set_y(0, 1)",
		chart + "tc.push_x(1)\np.set_y(1, 1)",
		chart + "tc.push_x(1)\np.set_y(-1, 1)",
		chart + "tc.push_x(1)\np.set_y(int(na), 1)",
		chart + "for i = 1 to 10\n    tc.plot(str.tostring(i))",
		chart + "tc.plot(linewidth = int(close) - int(close))",
	} {
		m := runLimited(t, body+"\n", closes(1))
		if m.Err == nil {
			t.Errorf("ran:\n%s", body)
		} else if e := m.Err.(*RunError); e.Line == 0 || e.Msg == e.Zh || strings.Contains(e.Msg, "%!") {
			t.Errorf("line %d: %q %q", e.Line, e.Msg, e.Zh)
		}
	}
}

func TestTileColorsAreTold(t *testing.T) {
	s, _ := run(t, tileTop+`tt = tile.table("x")
tt.cell(0, 0, "a", text_color = color.new(color.red, 20))
tt.cell(0, 1, "a", bgcolor = color.red)
tt.cell(0, 2, "a", text_color = color.red, bgcolor = color.new(color.red, 50))
`, closes(1))
	if len(s.Warnings) != 2 || s.Warnings[0].Line != 4 || s.Warnings[1].Line != 5 || strings.Contains(s.Warnings[1].Msg, "%%") {
		t.Errorf("%v", s.Warnings)
	}
}

// The newest bar takes back what it did as its prices change, and a chart
// that goes on ends as one that is made anew.
func TestTilesGoBackWithTheBar(t *testing.T) {
	src := tileTop + `tc = tile.chart("c")
tt = tile.table("t")
var p = tc.plot("p")
var int n = 0
n += 1
tc.push_x(n)
p.set_y(tc.length() - 1, close)
if close > 3
    p.set_y(0, close, color.red)
    tt.cell(0, n, close)
    tc.plot("high")
if close < 0
    tc.clear()
    tt.clear()
tt.cell(1, 0, n)
`
	s, err := Compile(src)
	if err != nil {
		t.Fatal(err)
	}
	env := testEnv
	var m *Machine
	bars := closes(1, 2)
	step := func(v float64, more bool) {
		if more {
			bars = append(bars, market.Bar{T: bars[len(bars)-1].T + 3_600_000})
		}
		i := len(bars) - 1
		bars[i].O, bars[i].H, bars[i].L, bars[i].C = v, v, v, v
		m = s.Run(m, bars, nil, 0, env)
		fresh := s.Run(nil, bars, nil, 0, env)
		if m.Err != nil || fresh.Err != nil {
			t.Fatal(m.Err, fresh.Err)
		}
		if a, b := asText(m.Tiles()), asText(fresh.Tiles()); a != b {
			t.Fatalf("after %v at %d\n%s\nanew\n%s", v, i, a, b)
		}
	}
	for _, v := range []float64{2, 5, 2.5, -1, 1, 7} {
		step(v, false)
	}
	for _, v := range []float64{4, -1, 2} {
		step(v, true)
		step(v+3, false)
		step(-v, false)
		step(v, false)
	}
}

func asText(list []Tile) string {
	var b strings.Builder
	for _, x := range list {
		b.WriteString(x.Title + ":")
		for _, c := range x.Cells {
			b.WriteString(" " + c.Text + numText(c.Value))
		}
		for _, v := range x.X {
			b.WriteString(" " + numText(v))
		}
		for _, p := range x.Plots {
			b.WriteString(" | " + p.Title)
			for i, v := range p.Y {
				b.WriteString(" " + numText(v))
				if i < len(p.Colors) && p.Colors[i] == p.Colors[i] {
					b.WriteString("#" + numText(p.Colors[i]))
				}
			}
		}
		b.WriteString("\n")
	}
	return b.String()
}

// Every call of a tile function gives the same tile, also of a one-bar chart that is run again.
func TestOneTileACall(t *testing.T) {
	s, m := run(t, tileTop+"label.new(0, 1, \"a\")\na = tile.table(\"a\")\nb = tile.table(\"b\")\na.cell(0, 0, \"in a\")\nb.cell(0, 0, \"in b\")\n", closes(1))
	for range 3 {
		m = s.Run(m, closes(1), nil, 0, testEnv)
	}
	if x := m.Tiles(); x[0].Cells[0].Text != "in a" || x[1].Cells[0].Text != "in b" {
		t.Errorf("%+v", x)
	}
	if math.IsNaN(float64(m.Bytes())) || m.obj.tilesSize() < 2*maxTileCells*sizeOf[TileCell]() {
		t.Error("the cells are not counted")
	}
}
