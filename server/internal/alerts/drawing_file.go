package alerts

import (
	"cmp"
	"encoding/json"
)

// drawingExtra is what a version from before does not know of a drawing. It
// would leave these fields out of what it writes, and the alert would then wait
// for another price. In the file they are in the operand's Inputs as well,
// which that version keeps as they are.
type drawingExtra struct {
	LogLevels bool    `json:"logLevels,omitempty"`
	LogScale  bool    `json:"logScale,omitempty"`
	Source    string  `json:"source,omitempty"`
	Band      string  `json:"band,omitempty"`
	BandSize  float64 `json:"bandSize,omitempty"`
	Percent   bool    `json:"percent,omitempty"`

	Levels []float64 `json:"levels,omitempty"`
}

func (e drawingExtra) none() bool {
	return !e.LogLevels && !e.LogScale && e.Source == "" && e.Band == "" && e.BandSize == 0 && !e.Percent && len(e.Levels) == 0
}

const extraKey = "drawing"

func (d *Drawing) extra() drawingExtra {
	return drawingExtra{d.LogLevels, d.LogScale, d.Source, d.Band, d.BandSize, d.Percent, d.Levels}
}

// forFile are the alerts as they are written.
func forFile(list []Alert) []Alert {
	out := make([]Alert, len(list))
	for i := range list {
		out[i] = list[i].clone()
		for k := range out[i].Conditions {
			for _, o := range out[i].Conditions[k].operands() {
				if o.Drawing != nil && !o.Drawing.extra().none() {
					o.Inputs = map[string]any{extraKey: o.Drawing.extra()}
				}
			}
		}
	}
	return out
}

// fromFile undoes forFile, and puts back what another version left out.
func (a *Alert) fromFile() {
	for i := range a.Conditions {
		for _, o := range a.Conditions[i].operands() {
			d := o.Drawing
			if d == nil {
				continue
			}
			var was drawingExtra
			if raw, err := json.Marshal(o.Inputs[extraKey]); err == nil && json.Unmarshal(raw, &was) == nil && d.extra().none() {
				d.LogLevels, d.LogScale, d.Source, d.Band, d.BandSize, d.Percent = was.LogLevels, was.LogScale, was.Source, was.Band, was.BandSize, was.Percent
				d.Levels = was.Levels
			}
			o.Inputs = nil
			if d.Shape != ShapeVWAP {
				continue
			}
			d.Source = cmp.Or(d.Source, "hlc3")
			if d.Band == "" && (d.Edge != "" || isChannel(a.Conditions[i].Op) && a.Conditions[i].Right2 == nil) {
				d.Band, d.BandSize = "b0", bandSizes["b0"]
			}
		}
	}
}
