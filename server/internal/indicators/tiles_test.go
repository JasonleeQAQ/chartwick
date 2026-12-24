package indicators

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

const tilesScript = `//@version=6
indicator("Tiles", overlay = true)
who = tile.table.header_cell("Who", sortable = true)
when = tile.table.header_cell("When", tile.format.datetime, display = display.none)
tt = tile.table("The  \n table", "in words", true, [who, when])
tc = tile.chart("The chart", x_format = tile.format.date, y_format = tile.format.percent, y_precision = 1)
var p = tc.plot("made", color.new(color.red, 40), 2, plot.style_columns, 1.5)
var q = tc.plot("gaps", style = plot.style_stepline, linestyle = plot.linestyle_dotted)
if bar_index % 10 == 0
    tc.push_x(time)
    p.set_y(tc.length() - 1, close, close > open ? color.green : na)
    if bar_index % 20 == 0
        q.set_y(tc.length() - 1, close / 3)
if barstate.islast
    tt.cell(0, 0, " a\n  b ", text_color = color.new(color.red, 60), bgcolor = color.blue, tooltip = "two\nlines")
    tt.cell(1, 0, time)
    tt.cell(1, 1, float(na), bgcolor = color.new(color.blue, 90))
plot(close)
`

func TestTiles(t *testing.T) {
	bars := makeOscillatingBars(200, time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli(), 3_600_000)
	res, _ := mustRun(t, newTestEngine(t, bars, DefaultRunTimeout), bars, RunRequest{Source: tilesScript, Limit: 500})
	if len(res.Tiles) != 2 {
		t.Fatalf("%d tiles", len(res.Tiles))
	}
	b, err := json.Marshal(res.Tiles[0])
	if err != nil {
		t.Fatal(err)
	}
	last, _ := json.Marshal(float64(bars[199].T))
	want := `{"title":"The table","description":"in words","table":{"cols":2,"rows":2,"grid":true,` +
		`"heads":[{"title":"Who","format":"price","sortable":true},{"title":"When","format":"datetime","hidden":true}],` +
		`"cells":[{"col":0,"row":0,"text":"a b","tc":"#f23645","bg":"rgba(33,150,243,0.502)","tooltip":"two\nlines"},` +
		`{"col":1,"row":0,"v":` + string(last) + `},{"col":1,"row":1,"na":true,"bg":"rgba(33,150,243,0.098)"}]}}`
	if string(b) != want {
		t.Errorf("table\n%s\nwant\n%s", b, want)
	}
	c := res.Tiles[1].Chart
	if c == nil || c.XFormat != "date" || c.YFormat != "percent" || c.Precision != 1 || len(c.X) != 20 || c.X[19] != float64(bars[190].T) || len(c.Plots) != 2 {
		t.Fatalf("chart %+v", c)
	}
	p, q := c.Plots[0], c.Plots[1]
	if p.Style != "columns" || p.Histbase == nil || *p.Histbase != 1.5 || p.Width != 2 || p.Color != "rgba(242,54,69,0.6)" || len(p.Y) != 20 || len(p.Colors) != 20 || p.LineStyle != "" {
		t.Errorf("columns %+v", p)
	}
	if q.Style != "step" || q.LineStyle != "dotted" || q.Histbase != nil || q.Colors != nil || len(q.Y) != 19 || q.Y[1] == q.Y[1] {
		t.Errorf("steps %+v", q)
	}
	b, err = json.Marshal(res.Tiles[1])
	if err != nil || strings.Contains(string(b), "NaN") || !strings.Contains(string(b), `"x":[1780272000000,`) {
		t.Errorf("%v %s", err, b)
	}
	if n := res.Tiles[1].bytes(); n < 8*(20+20+19)+16*20 {
		t.Errorf("%d bytes", n)
	}
}

// A tile with gaps is not sent again for them.
func TestTilesAreSentWhenTheyChange(t *testing.T) {
	bars := makeOscillatingBars(206, time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli(), 3_600_000)
	eng := newTestEngine(t, bars, DefaultRunTimeout)
	src := strings.Replace(tilesScript, "tt.cell(1, 0, time)", "tt.cell(1, 0, math.floor(bar_index / 3))", 1)
	sent := 0
	for n := 200; n <= 206; n++ {
		res, prev := mustRun(t, eng, bars[:n], RunRequest{Source: src, Limit: 500})
		lu := BuildLiveUpdate("k", prev, res)
		if prev == nil {
			continue
		}
		same := strings.Contains(strings.Join(lu.Same, " "), "tiles")
		if !lu.Delta || same == (len(lu.Tiles) > 0) {
			t.Fatalf("at %d: delta %v same %v tiles %d", n, lu.Delta, lu.Same, len(lu.Tiles))
		}
		if !same {
			sent++
		}
	}
	if sent != 3 { // 200/3, 201/3, 204/3, and a point at 200
		t.Errorf("sent %d times", sent)
	}
}

// The texts of tiles are bounded with those of the rest.
func TestTilesTextsAreBounded(t *testing.T) {
	bars := makeOscillatingBars(5, time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli(), 3_600_000)
	src := "//@version=6\nindicator(\"t\")\ntt = tile.table(\"t\")\ns = str.repeat(\"long text \", 3000)\n" +
		"for r = 0 to 49\n    for c = 0 to 49\n        tt.cell(c, r, s, tooltip = s)\nplot(close)\n"
	res, _ := mustRun(t, newTestEngine(t, bars, DefaultRunTimeout), bars, RunRequest{Source: src, Limit: 500})
	b, err := json.Marshal(res)
	if err != nil || len(b) > maxShownTexts+(1<<20) || len(res.Tiles[0].Table.Cells) != 2500 {
		t.Errorf("%v, %d bytes", err, len(b))
	}
}

// A place that is no date is left out, with what stands at it; what is after it stays where it is.
func TestTilesOfNoDate(t *testing.T) {
	src := `//@version=6
indicator("Dates")
tc = tile.chart("The chart", x_format = tile.format.date)
var p = tc.plot("made", color.red, 1e308 * 10)
if bar_index < 5
    tc.push_x(bar_index == 0 ? -1e300 : bar_index == 4 ? 1e300 : bar_index * 86400000)
    p.set_y(bar_index, bar_index, bar_index == 2 ? color.green : na)
plot(close)
`
	bars := makeOscillatingBars(20, time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli(), 3_600_000)
	res, _ := mustRun(t, newTestEngine(t, bars, DefaultRunTimeout), bars, RunRequest{Source: src, Limit: 500})
	b, err := json.Marshal(res.Tiles[0].Chart)
	want := `{"xFormat":"date","yFormat":"price","precision":2,"x":[86400000,172800000,259200000],"plots":[{"title":"made","style":"line","color":"#f23645","width":1,"y":[1,2,3],"colors":[null,"#4caf50",null]}]}`
	if err != nil || string(b) != want {
		t.Errorf("%s, %v, want\n%s", b, err, want)
	}
}
