package indicators

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"testing"
	"time"

	"chartwick/internal/provider"
)

func TestIndicatorOnIndicator(t *testing.T) {
	eng, _ := marketEngine(t, time.Date(2026, 1, 20, 10, 30, 0, 0, time.UTC))
	twice := "//@version=6\nindicator(\"twice\")\nk = input.int(2)\nplot(close)\nplot(close * k)\n"
	mean := "//@version=6\nindicator(\"mean\")\ns = input.source(close, \"Src\")\nplot(ta.sma(s, 2))\n"
	req := RunRequest{Symbol: "BTCUSDT", TF: "1h", Source: mean, Limit: 60, Sources: map[string]SourceRef{
		"in_0": {Source: twice, Inputs: map[string]any{"in_0": 3.0}, Plot: 1},
	}}
	base := plotsOf(t, eng, RunRequest{Symbol: "BTCUSDT", TF: "1h", Source: twice, Limit: 60})
	res := plotsOf(t, eng, req)
	c := base.Plots[0].Values
	if got, want := res.Plots[0].Values[30], (c[30]+c[29])*1.5; math.Abs(got-want) > 1e-9 {
		t.Fatalf("mean of three times the close: %v, want %v", got, want)
	}
	if again := plotsOf(t, eng, req); !again.Cached {
		t.Error("run again for the same")
	}
	// On an indicator that is on another itself.
	deep := req
	deep.Sources = map[string]SourceRef{"in_0": {Source: mean, Sources: req.Sources, Plot: 0}}
	res2 := plotsOf(t, eng, deep)
	if got, want := res2.Plots[0].Values[30], (res.Plots[0].Values[30]+res.Plots[0].Values[29])/2; math.Abs(got-want) > 1e-9 {
		t.Errorf("mean of the mean: %v, want %v", got, want)
	}
	for range maxSourceDepth {
		deep.Sources = map[string]SourceRef{"in_0": {Source: mean, Sources: deep.Sources}}
	}
	if _, _, err := eng.Run(context.Background(), deep); !errors.Is(err, ErrSources) {
		t.Errorf("nested without end: %v", err)
	}
	req.Sources = map[string]SourceRef{"in_0": {Source: "//@version=6\nindicator(\"x\")\nplot(nope)\n"}}
	if _, serr, _ := eng.Run(context.Background(), req); serr == nil || serr.Line != 0 {
		t.Errorf("source with an error: %+v", serr)
	}
}

func TestLongerTimeframe(t *testing.T) {
	now := time.Date(2026, 1, 20, 10, 30, 0, 0, time.UTC)
	eng, _ := marketEngine(t, now)
	src := `//@version=6
indicator("x", timeframe = "240", timeframe_gaps = false)
plot(close)
plot(bar_index % 2, color = bar_index % 2 == 0 ? color.red : color.blue)
bgcolor(bar_index % 2 == 0 ? color.red : na)
plotshape(true)
if barstate.islast
    label.new(bar_index, close, "last")
    line.new(bar_index - 1, 1, bar_index + 1, 2)
`
	res := plotsOf(t, eng, RunRequest{Symbol: "BTCUSDT", TF: "1h", Source: src, Limit: 40})
	if res.TF != "1h" || res.CalcTF != "4h" || len(res.T) != 40 || res.WaitClose {
		t.Fatalf("%s on %s, %d bars", res.TF, res.CalcTF, len(res.T))
	}
	v := res.Plots[0].Values
	hours := func(i int) float64 { // the open of bar i, as the price says it
		return 1000 + float64(res.T[i]-time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).Unix())/3600
	}
	for i := 8; i < len(v)-1; i++ {
		h := time.Unix(res.T[i], 0).UTC().Hour()
		want := hours(i) - float64(h%4) // the close of the four hours before
		if h%4 == 3 {
			want += 4 // these have closed
		}
		if v[i] != want {
			t.Fatalf("bar at %d h: %v, want %v", h, v[i], want)
		}
	}
	if last := len(v) - 1; v[last] != 1000+19*24+10.5 {
		t.Errorf("the one going on: %v", v[last])
	}
	if n := len(res.Shapes[0].Points); n < 9 || n > 11 {
		t.Errorf("%d marks", n)
	}
	lb := res.Labels[0]
	if got := time.Unix(lb.T, 0).UTC().Hour(); got != 8 {
		t.Errorf("label at %d h", got)
	}
	if ln := res.Lines[0]; time.Unix(ln.T1, 0).UTC().Hour() != 4 || ln.DX2 != 4 {
		t.Errorf("line: %+v", ln)
	}
	wait := true
	res = plotsOf(t, eng, RunRequest{Symbol: "BTCUSDT", TF: "1h", Source: src, Limit: 40, WaitClose: &wait})
	for i, x := range res.Plots[0].Values {
		if h := time.Unix(res.T[i], 0).UTC().Hour(); math.IsNaN(x) != (h%4 != 3) {
			t.Errorf("waiting, bar at %d h: %v", h, x)
		}
	}
	// As the chart has it, and on a timeframe that is not longer.
	for _, tf := range []string{"chart", "15"} {
		if res = plotsOf(t, eng, RunRequest{Symbol: "BTCUSDT", TF: "1h", Source: src, Limit: 40, CalcTF: tf}); res.CalcTF != "" || res.Plots[0].Values[10] != hours(11) {
			t.Errorf("%s: %q %v", tf, res.CalcTF, res.Plots[0].Values[10])
		}
	}
	// Replay knows nothing after its last bar.
	to := time.Date(2026, 1, 19, 9, 0, 0, 0, time.UTC).Unix()
	res = plotsOf(t, eng, RunRequest{Symbol: "BTCUSDT", TF: "1h", Source: src, Limit: 40, To: to})
	if last := len(res.T) - 1; res.T[last] != to || res.Plots[0].Values[last] != 1000+18*24+10 {
		t.Errorf("replay: %v at %v", res.Plots[0].Values[last], res.T[last])
	}
}

func TestVisibleRange(t *testing.T) {
	eng, _ := marketEngine(t, time.Date(2026, 1, 20, 10, 30, 0, 0, time.UTC))
	src := "//@version=6\nindicator(\"x\")\nplot(time >= chart.left_visible_bar_time and time <= chart.right_visible_bar_time ? 1 : 0)\n"
	req := RunRequest{Symbol: "BTCUSDT", TF: "1h", Source: src, Limit: 50}
	res := plotsOf(t, eng, req)
	if !res.VisibleRange || slices.Contains(res.Plots[0].Values, 0) {
		t.Fatalf("without a range all is in view: %v", res.Plots[0].Values)
	}
	for _, at := range [][2]int{{10, 20}, {30, 40}} {
		req.VisibleFrom, req.VisibleTo = res.T[at[0]], res.T[at[1]]
		v := plotsOf(t, eng, req).Plots[0].Values
		if v[at[0]-1] != 0 || v[at[0]] != 1 || v[at[1]] != 1 || v[at[1]+1] != 0 {
			t.Errorf("range %v: %v", at, v)
		}
	}
}

// A script on another symbol does not fetch again with each tick.
func TestTicksDoNotFetch(t *testing.T) {
	now := time.Date(2026, 1, 20, 10, 30, 0, 0, time.UTC)
	eng, m := marketEngine(t, now)
	src := "//@version=6\nindicator(\"x\", timeframe = \"\")\nplot(request.security(\"BINANCE:ETHUSDT\", \"240\", close))\nplot(request.security_lower_tf(syminfo.tickerid, \"15\", close).size())\n"
	req := RunRequest{Source: src, Limit: 100}
	res, err := eng.bars.Cached("BTCUSDT", "1h", 100), error(nil)
	if len(res) == 0 {
		res, _, err = eng.bars.Get(context.Background(), "BTCUSDT", "1h", 0, 100)
	}
	if err != nil {
		t.Fatal(err)
	}
	series := provider.Series{Symbol: "BTCUSDT", TF: "1h", Interval: "1h", Session: provider.SessionRTH}
	for i := range 40 {
		list := slices.Clone(res)
		list[len(list)-1].C += float64(i)
		if _, _, serr, err := eng.RunLive(context.Background(), series, list, req); serr != nil || err != nil {
			t.Fatal(serr, err)
		}
		if i == 0 {
			m.asked = nil
		}
	}
	if len(m.asked) > 0 {
		t.Errorf("fetched on ticks: %v", m.asked)
	}
}

func TestLiveLeavesOutWhatIsTheSame(t *testing.T) {
	now := time.Date(2026, 1, 20, 10, 30, 0, 0, time.UTC)
	eng, _ := marketEngine(t, now)
	src := `//@version=6
indicator("x", overlay = true)
plot(close)
plotshape(bar_index % 5 == 0)
if bar_index % 10 == 0
    box.new(bar_index, high, bar_index + 1, low)
if barstate.islast
    label.new(bar_index, close, str.tostring(close))
    log.info("last")
`
	list, _, err := eng.bars.Get(context.Background(), "BTCUSDT", "1h", 0, 60)
	if err != nil {
		t.Fatal(err)
	}
	series := provider.Series{Symbol: "BTCUSDT", TF: "1h", Interval: "1h"}
	req := RunRequest{Source: src, Limit: 60}
	first, _, _, _ := eng.RunLive(context.Background(), series, list, req)
	list = slices.Clone(list)
	list[59].C += 3
	next, prev, _, _ := eng.RunLive(context.Background(), series, list, req)
	if first == nil || next == nil || prev == nil {
		t.Fatal("no results")
	}
	lu := BuildLiveUpdate("k", prev, next)
	if !lu.Delta || !slices.Equal(lu.Same, []string{"shapes", "boxes"}) || lu.Boxes != nil || lu.Shapes != nil || len(lu.Labels) != 1 || len(lu.Logs) != 1 {
		b, _ := json.Marshal(lu)
		t.Errorf("%s", b)
	}
}

// A future's day ends after its regular session: on a chart of that session a
// day shows from the first bar of the next one on.
func TestALongBarThatEndsAfterTheChartsLast(t *testing.T) {
	const day = 86_400
	in := &RunResult{T: []int64{0, day, 2 * day}, Plots: []PlotResult{{Values: FloatSeries{1, 2, 3}}}}
	var chart []provider.Bar
	for d := range 3 {
		for h := range 3 {
			chart = append(chart, provider.Bar{T: int64(d*day+(9+h)*3600) * 1000})
		}
	}
	na := math.NaN()
	for _, c := range []struct {
		name               string
		closed, wait, late bool
		want               []float64
	}{
		{"ends with it", true, false, false, []float64{na, na, 1, 1, 1, 2, 2, 2, 3}},
		{"ends after it", true, false, true, []float64{na, na, na, 1, 1, 1, 2, 2, 2}},
		{"going on", false, false, true, []float64{na, na, na, 1, 1, 1, 2, 2, 3}},
		{"with gaps", false, true, true, []float64{na, na, na, 1, na, na, 2, na, na}},
	} {
		got := layOn(in, chart, day, c.closed, c.wait, c.late).Plots[0].Values
		for i := range c.want {
			if got[i] != c.want[i] && (got[i] == got[i] || c.want[i] == c.want[i]) {
				t.Errorf("%s: %v, want %v", c.name, got, c.want)
				break
			}
		}
	}
	late := func(symbol, interval string) bool {
		return endsLater(provider.Series{Symbol: symbol, Interval: interval}, provider.Series{Symbol: symbol, Interval: "1d"})
	}
	if !late("CME:ES", "1h+rth") || late("CME:ES", "1h") || late("US:AAPL", "1h") {
		t.Error("a future's day ends after its regular session, a stock's with it")
	}
}
