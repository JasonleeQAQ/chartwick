package alerts

import (
	"cmp"
	"encoding/json"
	"fmt"
	"math"
	"slices"

	"chartwick/internal/provider"
)

// maxLevels is how many levels of a drawing one alert waits at: as many as a
// Fibonacci drawing has, and some to spare.
const maxLevels = 32

// fibLevels are the levels of a Fibonacci drawing whose settings nobody has
// touched, as FIB_LEVELS in web/src/drawing/tools/fib.ts; the first eleven are
// shown. A document has only what differs from them.
var fibLevels = []float64{
	0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236,
	1.272, 1.414, 2.272, 2.414, 2, 3, 3.272, 3.414, 4, 4.272, 4.414, 4.618, 4.764,
}

const fibShown = 11

// shownLevels are the ratios a Fibonacci drawing shows, by the levels in the
// style of its document.
func shownLevels(style json.RawMessage) (out []float64) {
	eachLevel(style, func(_ int, v float64) { out = append(out, v) })
	return out
}

// eachLevel calls fn with the number and the ratio of each level that is shown.
func eachLevel(style json.RawMessage, fn func(i int, v float64)) {
	var own map[string]json.RawMessage
	_ = json.Unmarshal(style, &own) // none, or nothing the page would read either
	for i, v := range fibLevels {
		on := i < fibShown
		var l struct {
			On any `json:"on"`
			V  any `json:"v"`
		}
		if json.Unmarshal(own[fmt.Sprint("l", i)], &l) == nil {
			if x, ok := l.On.(bool); ok {
				on = x
			}
			if x, ok := l.V.(float64); ok {
				v = x
			}
		}
		if on {
			fn(i, v)
		}
	}
}

// setLevels has d wait at any of list, each once and the lowest first. With
// none it stays as it is: a drawing that shows no level is still one.
func (d *Drawing) setLevels(list []float64) {
	if len(list) == 0 {
		return
	}
	list = slices.Clone(list)
	slices.SortFunc(list, cmp.Compare)
	d.Levels = slices.Compact(list)
	if d.Level == nil || !slices.Contains(d.Levels, *d.Level) {
		v := d.Levels[0]
		d.Level = &v
	}
}

// shownPrice is v with the decimals the prices of symbol have, where they are
// known: a level lies between two prices more often than not.
func shownPrice(symbol string, v float64) string {
	if info, err := provider.StaticInfo(symbol); err == nil && info.Decimals != nil {
		to := math.Pow(10, float64(*info.Decimals))
		if r := math.Round(v*to) / to; r != 0 && finite(r) {
			v = r
		}
	}
	return formatNumber(v)
}
