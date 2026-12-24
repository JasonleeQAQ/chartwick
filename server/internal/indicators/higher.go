package indicators

import (
	"context"
	"errors"
	"math"
	"slices"
	"sort"
	"time"

	"candle/pine"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// A script on a longer timeframe than the chart's: it runs on bars of that
// one, and what it made is laid on the chart's bars.

// calcTimeframe is the timeframe to run script on, ok when it is not the
// chart's.
func calcTimeframe(script *pine.Script, req RunRequest, chart provider.Series) (tf string, ok bool) {
	if tf = req.CalcTF; tf == "" {
		tf = script.Timeframe
	}
	if tf == "" || tf == "chart" || script.IsStrategy {
		return "", false
	}
	name, key, ok := provider.ParseTF(requestTF(tf))
	size, _ := provider.SplitInterval(chart.Interval)
	return name, ok && provider.IntervalMs(key) > provider.IntervalMs(size)
}

// warmUp is how many bars of the longer timeframe a run has before the chart
// begins.
const warmUp = 500

func (e *Engine) runHigher(ctx context.Context, chart provider.Series, tf string, barList []provider.Bar, req RunRequest) (res, prev *RunResult, serr *ScriptError, err error) {
	onChart := req
	onChart.CalcTF = "chart"
	series, err := provider.ResolveAdjusted(e.mapper, chart.Symbol, tf, chart.Session, chart.Adj)
	if errors.Is(err, provider.ErrNoTimeframe) || len(barList) == 0 || e.bars == nil {
		return e.runSeries(ctx, chart, barList, onChart)
	}
	if err != nil {
		return nil, nil, nil, err
	}
	long, err := e.longBars(ctx, series, barList, req.To > 0)
	if err != nil {
		return nil, nil, nil, err
	}
	inner := onChart
	inner.From = 0
	size := provider.IntervalMs(series.Interval)
	closed := len(long) > 0 && e.past(chart, series, barList, req, long[len(long)-1].T)
	if req.To > 0 { // the replay may be inside a long bar whose end is past by the clock
		inner.Bar, inner.Until = nil, 0
		if !closed && len(long) > 0 {
			inner.Bar, inner.Until = &PartialBar{}, e.present(chart, barList, req)/1000
		}
	}
	in, _, serr, err := e.runSeries(ctx, series, long, inner)
	if serr != nil || err != nil {
		return nil, nil, serr, err
	}
	if len(long) == 0 {
		in.TF, in.Session, in.CalcTF = chart.TF, chart.Session, tf
		return in, nil, nil, nil
	}

	limit := e.limitOf(req)
	entry := e.getOrCreateEntry(runCacheKey{
		scriptHash: "long", inputsHash: sourceKey(req), symbol: chart.Symbol, interval: chart.Interval,
		theme: themeOf(req), limit: limit, from: req.From, replay: req.To > 0,
	})
	entry.mu.Lock()
	defer entry.mu.Unlock()
	if len(barList) > limit {
		barList = barList[entry.start(barList, limit):]
	}
	revs := []int64{in.Rev}
	if entry.result != nil && !req.Profile && entry.barCount == len(barList) && entry.firstT == barList[0].T && slices.Equal(entry.sourceRevs, revs) {
		hit := *entry.result
		hit.ID, hit.Title, hit.Short, hit.Cached, hit.ComputeMs = in.ID, in.Title, in.Short, true, 0
		return &hit, entry.prev, nil, nil
	}
	wait := e.waits(req)
	out := layOn(in, barList, size/1000, closed, wait, endsLater(chart, series))
	out.TF, out.Session, out.CalcTF, out.WaitClose = chart.TF, chart.Session, tf, wait
	out.Rev = e.rev.Add(1)
	if req.Profile {
		return out, nil, nil, nil
	}
	entry.barCount, entry.firstT, entry.sourceRevs = len(barList), barList[0].T, revs
	entry.prev, entry.result = entry.result, out
	e.resized(entry)
	outCopy := *out
	return &outCopy, entry.prev, nil, nil
}

// endsLater is whether the bars of series, longer ones, end after the chart's
// last ones in them: a future's day does after its regular session.
func endsLater(chart, series provider.Series) bool {
	env := buildPineEnv(chart.Symbol, series.Interval, nil, "")
	t := time.Date(2026, 1, 7, 12, 0, 0, 0, env.Loc).UnixMilli() // any day will do
	ends := pine.BarEnd(env, t)
	env.Info = symbolInfo(chart.Symbol, chart.Interval)
	return ends > pine.BarEnd(env, t)
}

// past is whether the bar of series that opens at t, a longer one, is
// complete for a run on list.
func (e *Engine) past(chart, series provider.Series, list []provider.Bar, req RunRequest, t int64) bool {
	end := BarEnd(series.Symbol, series.Interval, t)
	if req.To == 0 {
		_, over := e.settler.look(series.Symbol, series.Interval, end, rest(chart.Symbol, chart.Interval), e.now().UnixMilli())
		return over
	}
	return e.present(chart, list, req) >= end
}

// present is the time it is for a replay whose bars are list, in milliseconds.
func (e *Engine) present(chart provider.Series, list []provider.Bar, req RunRequest) int64 {
	switch {
	case req.Bar != nil && req.Until > 0:
		return req.Until * 1000
	case req.Bar != nil:
		return list[len(list)-1].T
	}
	return BarEnd(chart.Symbol, chart.Interval, list[len(list)-1].T)
}

func (e *Engine) waits(req RunRequest) bool {
	if req.WaitClose != nil {
		return *req.WaitClose
	}
	script, _, _, _, _, _, _ := e.resolveScript(req)
	return script != nil && script.TimeframeGaps
}

// longBars are the bars of series under chart, the chart's own newest bars in
// the last one. In replay the last one is made of the chart's alone.
func (e *Engine) longBars(ctx context.Context, series provider.Series, chart []provider.Bar, replay bool) ([]provider.Bar, error) {
	size := provider.IntervalMs(series.Interval)
	first, last := chart[0].T, chart[len(chart)-1].T
	q := bars.Query{Symbol: series.Symbol, Interval: series.Interval, Limit: warmUp + int(float64(last-first)/float64(size)*1.1) + 2}
	q.Limit = min(q.Limit, bars.MaxLimit)
	if replay {
		q.To = last
	}
	res, err := e.bars.Fetch(ctx, q)
	if err != nil {
		return nil, err
	}
	list := slices.Clone(res.Bars)
	for len(list) > 0 && list[len(list)-1].T > last {
		list = list[:len(list)-1]
	}
	if len(list) == 0 {
		return list, nil
	}
	b := &list[len(list)-1]
	i := sort.Search(len(chart), func(i int) bool { return chart[i].T >= b.T })
	inside := chart[i:]
	inside = inside[:sort.Search(len(inside), func(i int) bool { return inside[i].T >= b.T+size })]
	if len(inside) == 0 {
		return list, nil
	}
	if replay {
		if i == 0 && first > b.T { // its beginning is not there
			return list[:len(list)-1], nil
		}
		*b = provider.Bar{T: b.T, O: inside[0].O, H: math.Inf(-1), L: math.Inf(1)}
	}
	b.Buy = provider.BuyUnknown
	vol := 0.0
	for _, c := range inside {
		b.H, b.L, b.C = math.Max(b.H, c.H), math.Min(b.L, c.L), c.C
		vol += c.V
	}
	if i > 0 || first <= b.T {
		b.V = math.Max(b.V, vol)
	}
	return list, nil
}

// laying is how the bars of a longer timeframe lie on a chart's.
type laying struct {
	long  []int64 // when they open, Unix seconds
	chart []int64
	size  int64 // of the long ones
	step  int64 // of the chart's
	from  []int // by chart bar, the long bar whose values it shows, -1 for none
	of    []int // by chart bar, the long bar it is in, -1 before the first
}

// layOn is in, of long bars of size seconds, on the chart's bars. A long bar
// shows on the last chart bar in it, and on those of the next, until that one
// closes; with wait only there. closed is whether the newest long bar is, late
// whether they end after the chart's last bar in them: they then show from the
// first of the next on.
func layOn(in *RunResult, bars []provider.Bar, size int64, closed, wait, late bool) *RunResult {
	n := len(bars)
	l := laying{long: in.T, chart: make([]int64, n), size: size, step: 1, from: make([]int, n), of: make([]int, n)}
	k := -1
	for i, b := range bars {
		l.chart[i] = b.T / 1000
		for k+1 < len(l.long) && l.long[k+1] <= l.chart[i] {
			k++
		}
		l.of[i] = k
		if i > 0 && (i == 1 || l.chart[i]-l.chart[i-1] < l.step) {
			l.step = max(l.chart[i]-l.chart[i-1], 1)
		}
	}
	for i := range l.of {
		k := l.of[i]
		final := i == n-1 || l.of[i+1] != k
		done := k < len(l.long)-1 || closed
		switch {
		case final && (done && !late || i == n-1 && !done && !wait):
			l.from[i] = k
		case wait && !(late && i > 0 && l.of[i-1] != k):
			l.from[i] = -1
		default:
			l.from[i] = max(k-1, -1)
		}
	}

	out := *in
	out.T, out.Cached = l.chart, false
	out.Plots = slices.Clone(in.Plots)
	for i := range out.Plots {
		p := &out.Plots[i]
		p.Values, p.Colors = l.floats(p.Values), l.colors(p.Colors)
	}
	out.Fills = slices.Clone(in.Fills)
	for i := range out.Fills {
		f := &out.Fills[i]
		f.Colors, f.TopColors, f.BottomColors = l.colors(f.Colors), l.colors(f.TopColors), l.colors(f.BottomColors)
		f.TopValues, f.BottomValues = l.floats(f.TopValues), l.floats(f.BottomValues)
	}
	out.Candles = slices.Clone(in.Candles)
	for i := range out.Candles {
		c := &out.Candles[i]
		c.O, c.H, c.L, c.C = l.floats(c.O), l.floats(c.H), l.floats(c.L), l.floats(c.C)
		c.Colors, c.WickColors, c.BorderColors = l.colors(c.Colors), l.colors(c.WickColors), l.colors(c.BorderColors)
	}
	out.BgColors, out.BarColors = l.runs(in.BgColors), l.runs(in.BarColors)
	out.Shapes = l.shapes(in.Shapes)
	out.Lines = slices.Clone(in.Lines)
	for i := range out.Lines {
		l.line(&out.Lines[i])
	}
	out.LineFills = slices.Clone(in.LineFills)
	for i := range out.LineFills {
		l.line(&out.LineFills[i].A)
		l.line(&out.LineFills[i].B)
	}
	out.Labels = slices.Clone(in.Labels)
	for i := range out.Labels {
		b := &out.Labels[i]
		b.T, b.DX = l.at(b.T, b.DX)
	}
	out.Boxes = slices.Clone(in.Boxes)
	for i := range out.Boxes {
		b := &out.Boxes[i]
		b.T1, b.DX1 = l.at(b.T1, b.DX1)
		b.T2, b.DX2 = l.at(b.T2, b.DX2)
	}
	out.Polylines = slices.Clone(in.Polylines)
	for i := range out.Polylines {
		pts := slices.Clone(out.Polylines[i].Points)
		for j := range pts {
			pts[j].T, pts[j].DX = l.at(pts[j].T, pts[j].DX)
		}
		out.Polylines[i].Points = pts
	}
	out.Logs = slices.Clone(in.Logs)
	for i := range out.Logs {
		out.Logs[i].T, _ = l.at(out.Logs[i].T, 0)
	}
	out.AlertEvents = slices.Clone(in.AlertEvents)
	for i := range out.AlertEvents {
		out.AlertEvents[i].T, _ = l.at(out.AlertEvents[i].T, 0)
	}
	return &out
}

func (l laying) floats(v FloatSeries) FloatSeries {
	if len(v) != len(l.long) || len(v) == 0 {
		return v
	}
	out := make(FloatSeries, len(l.from))
	for i, k := range l.from {
		if out[i] = math.NaN(); k >= 0 {
			out[i] = v[k]
		}
	}
	return out
}

func (l laying) colors(v ColorSeries) ColorSeries {
	if len(v) != len(l.long) || len(v) == 0 {
		return v
	}
	out := make(ColorSeries, len(l.from))
	for i, k := range l.from {
		if k >= 0 {
			out[i] = v[k]
		}
	}
	return out
}

func (l laying) runs(set []ColorRuns) []ColorRuns {
	out := slices.Clone(set)
	for i := range out {
		by := make([]string, len(l.long))
		for _, r := range set[i].Runs {
			for k := sort.Search(len(l.long), func(k int) bool { return l.long[k] >= r.T1 }); k < len(l.long) && l.long[k] <= r.T2; k++ {
				by[k] = r.Color
			}
		}
		runs := []ColorRun{}
		last := -2
		for j, k := range l.from {
			if k < 0 || by[k] == "" {
				continue
			}
			if last == j-1 && runs[len(runs)-1].Color == by[k] {
				runs[len(runs)-1].T2 = l.chart[j]
			} else {
				runs = append(runs, ColorRun{T1: l.chart[j], T2: l.chart[j], Color: by[k]})
			}
			last = j
		}
		out[i].Runs = runs
	}
	return out
}

// shapes puts each mark on the last chart bar of its long one.
func (l laying) shapes(set []ShapeResult) []ShapeResult {
	var out []ShapeResult
	for _, s := range set {
		var pts []ShapePoint
		j := 0
		for _, p := range s.Points {
			for j < len(l.chart) && (l.of[j] < 0 || l.long[l.of[j]] < p.T) {
				j++
			}
			if j == len(l.chart) || l.long[l.of[j]] != p.T {
				continue
			}
			last := j
			for last+1 < len(l.chart) && l.of[last+1] == l.of[j] {
				last++
			}
			if l.from[last] != l.of[j] && last+1 < len(l.from) { // ended after it
				last++
			}
			if l.from[last] == l.of[j] {
				p.T = l.chart[last]
				pts = append(pts, p)
			}
		}
		if len(pts) > 0 {
			s.Points = pts
			out = append(out, s)
		}
	}
	return out
}

func (l laying) line(o *LineObject) {
	o.T1, o.DX1 = l.at(o.T1, o.DX1)
	o.T2, o.DX2 = l.at(o.T2, o.DX2)
}

// at is a place dx long bars from the one opening at t as one from a bar of
// the chart.
func (l laying) at(t int64, dx int) (int64, int) {
	bars := func(d int64) int { return int(math.Round(float64(d) / float64(l.step))) }
	if dx != 0 {
		dx = bars(int64(dx) * l.size)
	}
	n := len(l.chart)
	if t < l.chart[0] {
		return l.chart[0], dx - bars(l.chart[0]-t)
	}
	i := sort.Search(n, func(i int) bool { return l.chart[i] >= t })
	if i == n {
		return l.chart[n-1], dx + bars(t-l.chart[n-1])
	}
	return l.chart[i], dx
}
