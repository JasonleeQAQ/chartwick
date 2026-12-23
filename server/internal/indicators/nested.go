package indicators

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"

	"candle/pine"

	"chartwick/internal/provider"
)

// An indicator on another: a source input takes a plot in place of a price.

const (
	maxSourceDepth = 5
	maxSourceNodes = 20
)

// ErrSources is for source inputs nested too deep, or too many of them.
var ErrSources = errors.New("too many indicators on one another")

// checkSources looks at how much req asks for and gives a hash of it, "" for
// a request without sources.
func (e *Engine) checkSources(req RunRequest) (string, error) {
	if len(req.Sources) == 0 {
		return "", nil
	}
	nodes := 0
	var walk func(set map[string]SourceRef, depth int) bool
	walk = func(set map[string]SourceRef, depth int) bool {
		if len(set) > 0 && depth > maxSourceDepth {
			return false
		}
		for _, ref := range set {
			if nodes++; nodes > maxSourceNodes || !walk(ref.Sources, depth+1) {
				return false
			}
		}
		return true
	}
	if !walk(req.Sources, 1) {
		return "", ErrSources
	}
	spec, err := json.Marshal(req.Sources) // with its keys in order
	return sha256Hex(string(spec)), err
}

// sourceValues runs the indicators that req's source inputs read, on bars,
// and gives their values by input, with the Rev of each result.
func (e *Engine) sourceValues(ctx context.Context, script *pine.Script, series provider.Series, bars []provider.Bar, req RunRequest) (map[int][]float64, []int64, *ScriptError, error) {
	if len(req.Sources) == 0 {
		return nil, nil, nil, nil
	}
	out := map[int][]float64{}
	var revs []int64
	for i, in := range script.Inputs {
		ref, ok := req.Sources["in_"+strconv.Itoa(i)]
		if !ok || in.Kind != "source" {
			continue
		}
		res, _, serr, err := e.runSeries(ctx, series, bars, RunRequest{
			ID: ref.ID, Source: ref.Source, Inputs: ref.Inputs, Sources: ref.Sources, CalcTF: ref.CalcTF, WaitClose: ref.WaitClose,
			Limit: req.Limit, From: req.From, To: req.To, Bar: req.Bar, Until: req.Until, Theme: req.Theme, VisibleFrom: req.VisibleFrom, VisibleTo: req.VisibleTo,
		})
		if serr != nil {
			return nil, nil, &ScriptError{Kind: serr.Kind, Message: fmt.Sprintf("source of %q: %s", in.Title, serr.Message), Zh: fmt.Sprintf("%q 的数据来源：%s", in.Title, cmp.Or(serr.Zh, serr.Message))}, nil
		}
		if err != nil {
			return nil, nil, nil, err
		}
		out[i] = alignTo(bars, res.T, res.plot(ref.Plot))
		revs = append(revs, res.Rev)
	}
	return out, revs, nil, nil
}

// plot is the values of the plot with that index; of candles, the closes.
func (r *RunResult) plot(index int) FloatSeries {
	for _, p := range r.Plots {
		if p.Index == index {
			return p.Values
		}
	}
	for _, c := range r.Candles {
		if c.Index == index {
			return c.C
		}
	}
	return nil
}

// alignTo is vals, of the bars opening at times, by the place in bars.
func alignTo(bars []provider.Bar, times []int64, vals FloatSeries) []float64 {
	out := make([]float64, len(bars))
	j := 0
	for i, b := range bars {
		for j < len(times) && times[j] < b.T/1000 {
			j++
		}
		if out[i] = math.NaN(); j < len(times) && j < len(vals) && times[j] == b.T/1000 {
			out[i] = vals[j]
		}
	}
	return out
}

// sourceKey is what a run of req depends on beside its inputs.
func sourceKey(req RunRequest) string {
	spec, _ := json.Marshal([]any{req.Inputs, req.Sources, req.CalcTF, req.WaitClose})
	return sha256Hex(strings.Join([]string{req.ID, req.Source, string(spec)}, "\x00"))
}
