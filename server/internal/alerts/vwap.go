package alerts

import (
	"math"

	"chartwick/internal/provider"
)

// ShapeVWAP is an anchored VWAP: the mean price since a point, weighted by the
// volume, or a band around it. It is worked out from the alert's own bars.
const ShapeVWAP = "vwap"

// bandSizes are the bands of a drawing that says nothing else.
var bandSizes = map[string]float64{"b0": 1, "b1": 2, "b2": 3}

var vwapSources = map[string]func(b provider.Bar) float64{
	"open": func(b provider.Bar) float64 { return b.O }, "high": func(b provider.Bar) float64 { return b.H },
	"low": func(b provider.Bar) float64 { return b.L }, "close": func(b provider.Bar) float64 { return b.C },
	"hl2":   func(b provider.Bar) float64 { return (b.H + b.L) / 2 },
	"hlc3":  func(b provider.Bar) float64 { return (b.H + b.L + b.C) / 3 },
	"ohlc4": func(b provider.Bar) float64 { return (b.O + b.H + b.L + b.C) / 4 },
}

func checkVWAP(d *Drawing) error {
	if d.Source == "" {
		d.Source = "hlc3"
	}
	if vwapSources[d.Source] == nil {
		return bad("unknown source %q", d.Source)
	}
	if d.Band == "" {
		d.Edge, d.BandSize = "", 0
		return nil
	}
	if bandSizes[d.Band] == 0 {
		return bad("unknown band %q", d.Band)
	}
	if d.BandSize == 0 {
		d.BandSize = bandSizes[d.Band]
	}
	if !(d.BandSize > 0 && d.BandSize <= 1000) {
		return bad("a band must be between 0 and 1000 wide")
	}
	if d.Edge == "middle" {
		return bad("a band has an upper and a lower edge")
	}
	return nil
}

// vwapRun is the mean and the deviation for each bar from the first on.
type vwapRun struct {
	from      int
	mean, dev []float64
}

type vwapKey struct {
	t      int64
	source string
}

// vwap works d out as web/src/drawing/tools/volume.ts does; nil where the bars
// do not go back to its anchor though there are older ones, for it would be
// that of another anchor.
func (v *view) vwap(d *Drawing) *vwapRun {
	key := vwapKey{d.Points[0].T * 1000, d.Source}
	if run, ok := v.vwaps[key]; ok {
		return run
	}
	var run *vwapRun
	if n := len(v.bars); n > 0 && (v.bars[0].T <= key.t || v.whole) {
		run = &vwapRun{from: max(lastAt(v.bars, key.t), 0)}
		run.mean, run.dev = make([]float64, n-run.from), make([]float64, n-run.from)
		of := vwapSources[d.Source]
		if of == nil {
			of = vwapSources["hlc3"]
		}
		var vol, mean, spread float64
		for i, b := range v.bars[run.from:] {
			if b.V > 0 {
				x := of(b)
				vol += b.V
				off := x - mean
				mean += off * b.V / vol
				spread += b.V * off * (x - mean)
			}
			run.mean[i], run.dev[i] = math.NaN(), math.NaN()
			if vol > 0 {
				run.mean[i], run.dev[i] = mean, math.Sqrt(max(0, spread/vol))
			}
		}
	}
	if v.vwaps == nil {
		v.vwaps = map[vwapKey]*vwapRun{}
	}
	v.vwaps[key] = run
	return run
}

// vwapAt is where d is on bar i: both sides of a band, else one price twice.
func (v *view) vwapAt(d *Drawing, i int) (lo, hi float64) {
	none := math.NaN()
	run := v.vwap(d)
	if run == nil || i < run.from {
		return none, none
	}
	mean, wide := run.mean[i-run.from], 0.0
	if d.Band != "" {
		wide = run.dev[i-run.from] * d.BandSize
		if d.Percent {
			wide = mean * d.BandSize / 100
		}
	}
	return d.side(mean-wide, mean+wide)
}

// vwapTrouble is why a VWAP has no price now.
func (v *view) vwapTrouble(d *Drawing) *Problem {
	run := v.vwap(d)
	switch {
	case len(v.bars) == 0:
		return nil
	case run == nil:
		return &Problem{Code: ErrNoData, Message: "there are no bars back to where the VWAP begins: if this stays so, take a longer interval", Zh: "取不到 VWAP 起点那么早的 K 线：如果一直这样，请换更长的周期"}
	case math.IsNaN(run.mean[len(run.mean)-1]) && v.bars[len(v.bars)-1].T >= d.Points[0].T*1000:
		return &Problem{Code: ErrNoData, Message: "this symbol has no volume, so there is no VWAP", Zh: "这个品种没有成交量，算不出 VWAP"}
	}
	return nil
}

// followVWAP takes over what the drawing says now of what it is made of.
func (d *Drawing) followVWAP(now docDrawing) {
	d.Source, d.Percent = "hlc3", now.Style.BandMode == "percent"
	if s, _ := now.Style.Source.(string); vwapSources[s] != nil {
		d.Source = s
	}
	if d.Band == "" {
		return
	}
	d.BandSize = bandSizes[d.Band]
	bands, _ := now.Style.Bands.(map[string]any)
	band, _ := bands[d.Band].(map[string]any)
	if k, ok := band["k"].(float64); ok && k > 0 && k <= 1000 {
		d.BandSize = k
	}
}
