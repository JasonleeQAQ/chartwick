package alerts

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"chartwick/internal/provider"
)

// volumes sets the minute n of US:SPY with its volume.
func (b *bench) volume(n int, price, v float64) []LogEntry {
	b.t.Helper()
	b.bar(n, price, price, price, price)
	b.bars[len(b.bars)-1].V = v
	b.store.MergeLive("US:SPY", "1m", b.bars[len(b.bars)-1])
	return b.judgeBars()
}

func onVWAP(d Drawing) *Operand {
	d.Tool = "avwap"
	return &Operand{Type: SrcDrawing, Drawing: &d}
}

func TestVWAP(t *testing.T) {
	bars := []provider.Bar{{T: 60_000, H: 90, L: 90, C: 90, V: 1000}}
	for i, p := range []float64{100, 110, 130} {
		bars = append(bars, provider.Bar{T: int64(i+2) * 60_000, O: p, H: p, L: p, C: p, V: float64(i + 1)})
	}
	bars = append(bars, provider.Bar{T: 300_000, H: 500, L: 500, C: 500}) // no volume: nothing changes
	v := &view{bars: bars}
	d := &Drawing{Shape: ShapeVWAP, Points: []Anchor{{T: 130, P: 1}}, Source: "hlc3"}
	mean := (100.0 + 220 + 390) / 6
	dev := math.Sqrt((sq(100-mean) + 2*sq(110-mean) + 3*sq(130-mean)) / 6)
	near := func(name string, d *Drawing, i int, lo, hi float64) {
		t.Helper()
		if l, h := v.vwapAt(d, i); !(math.Abs(l-lo) < 1e-9 && math.Abs(h-hi) < 1e-9) {
			t.Errorf("%s: %v %v, want %v %v", name, l, h, lo, hi)
		}
	}
	near("the first bar", d, 1, 100, 100)
	near("the mean", d, 3, mean, mean)
	near("a bar without volume", d, 4, mean, mean)
	if lo, _ := v.vwapAt(d, 0); !math.IsNaN(lo) {
		t.Errorf("before the anchor: %v", lo)
	}
	band := *d
	band.Band, band.BandSize = "b1", 2
	near("both sides", &band, 3, mean-2*dev, mean+2*dev)
	band.Edge = "upper"
	near("the upper side", &band, 3, mean+2*dev, mean+2*dev)
	band.Edge, band.Percent = "lower", true
	near("percent", &band, 3, mean*0.98, mean*0.98)

	early := *d
	early.Points = []Anchor{{T: 1}}
	if v.vwap(&early) != nil || v.vwapTrouble(&early) == nil {
		t.Error("a VWAP of bars that are not all there")
	}
	v = &view{bars: bars, whole: true}
	near("the source has no older ones", &early, 1, (90*1000+100)/1001.0, (90*1000+100)/1001.0)
}

func sq(x float64) float64 { return x * x }

func TestAlertOnAVWAP(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 100)
	for i := range b.bars {
		b.bars[i].V = 100
	}
	at := b.bars[40].T / 1000
	a := b.create(on("US:SPY", "1m", TriggerOnce, Condition{Left: price(), Op: OpCrossingUp, Right: onVWAP(Drawing{DocID: "main~US:SPY", ID: "v", Points: []Anchor{{T: at, P: 100}}})}))
	if d := a.Conditions[0].Right.Drawing; d.Shape != ShapeVWAP || d.Source != "hlc3" {
		t.Fatalf("%+v", d)
	}
	if got := b.volume(1, 90, 1000); len(got) != 0 { // the mean is 95 now
		t.Fatalf("below it: %+v", got)
	}
	if now := b.get(a.ID).Now; len(now) != 1 || now[0].Right == nil || math.Abs(*now[0].Right-95) > 0.01 {
		t.Errorf("where it stands: %+v", now)
	}
	if got := b.volume(2, 94, 1); len(got) != 0 {
		t.Fatalf("still below: %+v", got)
	}
	if got := b.volume(3, 96, 1); len(got) != 1 || math.Abs(got[0].Level-95) > 0.01 {
		t.Fatalf("above it: %+v", got)
	}
	if got := b.volume(4, 97, 1); len(got) != 0 {
		t.Errorf("twice: %+v", got)
	}
}

func TestVWAPFollowsItsDrawing(t *testing.T) {
	d := Drawing{Tool: "avwap", Shape: ShapeVWAP, Points: []Anchor{{T: 1, P: 2}}, Source: "hlc3", Band: "b0", BandSize: 1}
	read := func(style string) docDrawing {
		docs, _, err := drawingsIn(json.RawMessage(`[{"id":"v","tool":"avwap","points":[{"t":7,"p":3}],"style":` + style + `}]`))
		if err != nil || docs["v"].ID == "" {
			t.Fatalf("%s: %v", style, err)
		}
		return docs["v"]
	}
	if !d.follow(read(`{}`), 1) || d.Points[0].T != 7 || d.Source != "hlc3" || d.BandSize != 1 || d.Percent {
		t.Errorf("only moved: %+v", d)
	}
	if !d.follow(read(`{"source":"close","bandMode":"percent","bands":{"b0":{"on":true,"k":1.5}}}`), 1) || d.Source != "close" || d.BandSize != 1.5 || !d.Percent {
		t.Errorf("another style: %+v", d)
	}
	if d.follow(read(`{"source":{"x":1},"bands":7}`), 1); d.Source != "hlc3" || d.BandSize != 1 {
		t.Errorf("nonsense: %+v", d)
	}
}

func TestFibonacciOnALogScale(t *testing.T) {
	two := Drawing{Shape: ShapeLevels, Points: []Anchor{{T: 1, P: 100}, {T: 2, P: 400}}, LogLevels: true, LogScale: true}
	three := two
	three.Points = []Anchor{{T: 1, P: 100}, {T: 2, P: 400}, {T: 3, P: 200}}
	for _, tc := range []struct {
		name string
		d    Drawing
		at   float64
		want float64
	}{
		{"half way back", two, 0.5, 200},
		{"an extension", three, 0.5, 400},
		{"its end", three, 1, 800},
	} {
		if got := tc.d.levelPrice(tc.at); math.Abs(got-tc.want) > 1e-9 {
			t.Errorf("%s: %v, want %v", tc.name, got, tc.want)
		}
		tc.d.LogScale = false
		if got := tc.d.levelPrice(tc.at); math.Abs(got-tc.want) < 1 {
			t.Errorf("%s, on a plain scale: %v", tc.name, got)
		}
	}
	two.Reverse = true
	if got := two.levelPrice(0.25); math.Abs(got-100*math.Sqrt2) > 1e-9 {
		t.Errorf("reversed: %v", got)
	}
}

// The version before writes only the fields it knows.
func TestDrawingsThroughTheVersionBefore(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 100)
	at := b.bars[40].T / 1000
	level := 0.618
	b.create(on("US:SPY", "1m", TriggerOnce, Condition{Left: price(), Op: OpCrossing, Right: onVWAP(Drawing{ID: "v", Points: []Anchor{{T: at, P: 100}}, Source: "close", Band: "b1", BandSize: 2.5, Percent: true, Edge: "upper"})}))
	b.create(on("US:SPY", "", TriggerOnce, Condition{Left: price(), Op: OpCrossing, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{ID: "f", Tool: "fib", Points: []Anchor{{T: 1, P: 100}, {T: 2, P: 400}}, Level: &level, LogLevels: true, LogScale: true}}}))
	b.create(on("US:SPY", "", TriggerOnce, cond(OpCrossing, 500)))
	want := b.List()
	b.Close()

	file := filepath.Join(b.dir, alertsName)
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var doc any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	var older func(v any)
	older = func(v any) {
		switch v := v.(type) {
		case []any:
			for _, x := range v {
				older(x)
			}
		case map[string]any:
			if d, ok := v["drawing"].(map[string]any); ok && v["type"] == SrcDrawing {
				for _, k := range []string{"logLevels", "logScale", "source", "band", "bandSize", "percent"} {
					delete(d, k)
				}
				return
			}
			for _, x := range v {
				older(x)
			}
		}
	}
	older(doc)
	if raw, err = json.Marshal(doc); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	b.open()
	got := b.List()
	if len(got) != len(want) {
		t.Fatalf("%d alerts, want %d", len(got), len(want))
	}
	for i := range want {
		if !reflect.DeepEqual(got[i].Conditions, want[i].Conditions) {
			g, _ := json.Marshal(got[i].Conditions)
			w, _ := json.Marshal(want[i].Conditions)
			t.Errorf("came back as %s, was %s", g, w)
		}
	}
}
