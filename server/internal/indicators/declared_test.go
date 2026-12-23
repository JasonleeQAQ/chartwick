package indicators

import (
	"context"
	"fmt"
	"testing"
	"time"
)

// calc_bars_count runs a script on the newest bars only, and a line drawn as
// an input says is drawn so.
func TestWhatIsDeclaredReachesTheRun(t *testing.T) {
	start := time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli()
	bars := makeOscillatingBars(80, start, 3_600_000)
	eng := newTestEngine(t, bars, DefaultRunTimeout)
	src := `//@version=6
indicator("t", calc_bars_count = 30)
dots = input.bool(true, "Dots")
plot(bar_index, style = dots ? plot.style_circles : plot.style_line, trackprice = dots)
hline(1, linewidth = dots ? 3 : 1, linestyle = dots ? hline.style_dotted : hline.style_solid)
plotcandle(open, high, low, close, format = format.volume, precision = 3)
plotbar(open, high, low, close)
plotshape(close > 0, location = dots ? location.top : location.bottom, style = dots ? shape.circle : shape.cross)
`
	for _, dots := range []bool{true, false} {
		r, serr, err := eng.RunOnBars(context.Background(), "BITSTAMP:BTCUSD", "1h", "1h", bars, RunRequest{Source: src, Inputs: map[string]any{"Dots": dots}})
		if serr != nil || err != nil {
			t.Fatal(serr, err)
		}
		if len(r.T) != 30 || r.T[29] != bars[79].T/1000 || r.Plots[0].Values[29] != 29 {
			t.Errorf("%d bars, the last value %v", len(r.T), r.Plots[0].Values)
		}
		p, h, s := r.Plots[0], r.Hlines[0], r.Shapes[0]
		got := []any{p.Style, p.TrackPrice, h.Width, h.Style, s.Location, s.Style}
		want := []any{"circles", true, 3.0, "dotted", "top", "circle"}
		if !dots {
			want = []any{"line", false, 1.0, "solid", "bottom", "cross"}
		}
		if c := r.Candles; len(c) != 2 || c[0].Format != "volume" || c[0].Precision == nil || *c[0].Precision != 3 || c[1].Format != "" || c[1].Precision != nil {
			t.Errorf("candles %+v", c)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Errorf("dots %v: %v, want %v", dots, got, want)
				break
			}
		}
	}
}

// The property is put over the script's own.
func TestEveryHistoryTickProperty(t *testing.T) {
	bars := makeOscillatingBars(40, time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli(), 3_600_000)
	eng := newTestEngine(t, bars, DefaultRunTimeout)
	src := "//@version=6\nstrategy(\"t\")\nvarip int n = 0\nn += 1\nplot(n)\n"
	for _, on := range []bool{false, true} {
		r := reportOf(t, eng, RunRequest{Source: src, Strategy: &StrategyProps{CalcOnHistory: &on}})
		if r.Config.CalcOnHistory != on {
			t.Errorf("property %v: %+v", on, r.Config)
		}
	}
}

// Objects chained without end end the script, not the program: the next run
// is served as ever.
func TestObjectsWithoutEnd(t *testing.T) {
	bars := makeOscillatingBars(40, time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli(), 3_600_000)
	eng := newTestEngine(t, bars, DefaultRunTimeout)
	src := "//@version=6\nindicator(\"t\")\ntype N\n    N next\n%s N head = na\nif barstate.isfirst\n    for i = 1 to 1000\n        for j = 1 to %d\n            head := N.new(head)\nplot(close)\n"
	for _, how := range []string{"var", "varip"} {
		for _, thousands := range []int{1200, 2400, 1} {
			_, serr, err := eng.RunOnBars(context.Background(), "BITSTAMP:BTCUSD", "1h", "1h", bars, RunRequest{Source: fmt.Sprintf(src, how, thousands)})
			if err != nil || (serr == nil) != (thousands == 1) || serr != nil && (serr.Message == "" || serr.Zh == "") {
				t.Errorf("%s, %d thousand: %+v, %v", how, thousands, serr, err)
			}
		}
	}
}
