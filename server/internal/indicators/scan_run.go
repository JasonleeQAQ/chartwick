package indicators

import (
	"context"
	"errors"
	"math"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"candle/market"
	"candle/pine"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// scanColumns are the plots, shapes and alert conditions of a script.
func scanColumns(s *pine.Script) []ScanColumn {
	var out []ScanColumn
	for i, p := range s.Plots {
		if !p.OHLC() {
			c := ScanColumn{Key: "p" + strconv.Itoa(i), Kind: "number", Title: p.Title, Format: p.Format, index: i}
			if p.Precision >= 0 {
				c.Precision = &p.Precision
			}
			out = append(out, c)
		}
	}
	for i, x := range s.Shapes {
		out = append(out, ScanColumn{Key: "s" + strconv.Itoa(i), Kind: "signal", Title: x.Title, index: i})
	}
	for i, a := range s.Alerts {
		out = append(out, ScanColumn{Key: "a" + strconv.Itoa(i), Kind: "signal", Title: a.Title, index: i})
	}
	return out
}

// scannable is whether there is anything to screen by in a script.
func scannable(s *pine.Script) bool {
	return !s.IsStrategy && !s.IsLibrary && len(scanColumns(s)) > 0
}

// valuesOf reads the columns from a run on n bars.
func valuesOf(cols []ScanColumn, m *pine.Machine, n int) (v, w FloatSeries) {
	v, w = make(FloatSeries, len(cols)), make(FloatSeries, len(cols))
	list := func(all [][]float64, i int) []float64 {
		if i < len(all) && len(all[i]) == n {
			return all[i]
		}
		return nil
	}
	for k, c := range cols {
		v[k], w[k] = math.NaN(), math.NaN()
		var seen []float64
		switch c.Key[0] {
		case 'p':
			if x := list(m.Plots, c.index); x != nil {
				v[k] = x[n-1]
				if n > 1 {
					w[k] = x[n-2]
				}
			}
			continue
		case 's':
			seen = list(m.ShapeVals, c.index)
		case 'a':
			seen = list(m.AlertVals, c.index)
		}
		for i := len(seen) - 1; i >= 0; i-- {
			if pine.Truth(seen[i]) {
				v[k] = float64(len(seen) - 1 - i)
				break
			}
		}
	}
	return v, w
}

// scanRun is the work of one scan.
type scanRun struct {
	e       *Engine
	src     ScanSource
	script  *pine.Script
	inputs  []float64
	texts   map[int]string
	tf      string
	data    *scanData
	memory  *watched
	limits  scanLimits
	fetched bool // the last symbol's bars came from a source
	fetches int  // left
	refused int  // in a row
}

var errNoBars = errors.New("no bars")

func (j *Scans) work(ctx context.Context, s *scan, req ScanRequest, script *pine.Script) error {
	j.change(s, func() { s.State = "running" })
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	symbols := req.Symbols
	if j.src != nil {
		j.src.Ready(ctx)
		if len(symbols) == 0 {
			symbols = j.src.Largest(req.First)
		}
	}
	if len(symbols) == 0 {
		return &jobError{code: "no_symbols"}
	}
	symbols = symbols[:min(len(symbols), MaxScanned)]

	r := &scanRun{e: j.e, src: j.src, script: script, tf: req.TF, limits: j.limits, data: newScanData(j.e)}
	if len(req.Symbols) > 0 {
		r.fetches = maxScanFetched
	}
	r.inputs, r.texts, _ = resolveInputs(script, req.Inputs)
	r.memory = j.e.memory.watch(roomy(), cancel)
	defer r.memory.end()

	var rows []ScanRow
	var now Scan // what has changed since it was told last
	told := time.Now()
	tell := func() {
		told = time.Now()
		now.Notes = r.data.notes()
		j.change(s, func() {
			s.rows = append(s.rows, rows...)
			s.Done, s.Total, s.NoBars, s.Failed, s.FailedAs, s.FailedAsZh, s.Notes = now.Done, len(symbols), now.NoBars, now.Failed, now.FailedAs, now.FailedAsZh, now.Notes
		})
		rows = nil
	}
	j.change(s, func() { s.At = told.Unix() })
	tell()
	defer func() { tell() }()
	var busy time.Duration
	for i, sym := range symbols {
		if err := j.hold(ctx, s); err != nil {
			return err
		}
		t0 := time.Now()
		row, err := r.row(ctx, sym)
		took := time.Since(t0)
		var serr *ScriptError
		switch {
		case r.memory.exceeded():
			return scriptFailed(toRuntimeError(pine.ErrAllocLimit, nil))
		case ctx.Err() != nil:
			return ctx.Err()
		case errors.As(err, &serr) && r.data.lacks() != "":
			return &jobError{code: r.data.lacks()}
		case errors.As(err, &serr):
			if now.Failed++; now.FailedAs == "" {
				now.FailedAs, now.FailedAsZh = serr.Message, serr.Zh
			}
			if now.Failed == scanAlike && now.Failed+now.NoBars == i+1 {
				return &jobError{code: "script", detail: now.FailedAs, zh: now.FailedAsZh}
			}
		case err != nil:
			now.NoBars++
		default:
			rows = append(rows, row)
		}
		now.Done = i + 1
		if time.Since(told) >= scanTick {
			tell()
		}
		if r.fetched {
			took = 0 // waited for a source
			if err := sleep(ctx, r.limits.pause); err != nil {
				return err
			}
		}
		if busy += took; busy > r.limits.time {
			return &jobError{code: "time_up"}
		}
		if err := r.rest(ctx, took); err != nil {
			return err
		}
	}
	return nil
}

func sleep(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	select {
	case <-time.After(d):
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// hold waits while a strategy test runs: the two together would take both
// processors.
func (j *Scans) hold(ctx context.Context, s *scan) error {
	for waits := false; ; {
		if j.left(s) {
			return context.Canceled
		}
		if on := j.e.testing.Load() > 0; on != waits {
			waits = on
			j.change(s, func() { s.Waits = on })
		}
		if !waits {
			return nil
		}
		if err := sleep(ctx, scanTick); err != nil {
			return err
		}
	}
}

// rest leaves the processors to others for as long as the share asks for
// after a run that took a while.
func (r *scanRun) rest(ctx context.Context, took time.Duration) error {
	return sleep(ctx, time.Duration(float64(took)*(1/r.limits.share-1)))
}

// row runs the script on one symbol.
func (r *scanRun) row(ctx context.Context, symbol string) (ScanRow, error) {
	series, days, list, err := r.bars(ctx, symbol)
	if err != nil {
		return ScanRow{}, err
	}
	last := days[len(days)-1]
	row := ScanRow{Symbol: series.Symbol, T: list[len(list)-1].T / 1000, Bars: len(list), Price: last.C, Volume: last.V}
	if len(list) > 1 {
		before := list[len(list)-2].C // a pointer into the list would keep all of it
		row.Prev = &before
	}
	if len(days) > 1 {
		if pct := math.Round((last.C/days[len(days)-2].C-1)*1e6) / 1e4; days[len(days)-2].C > 0 && !math.IsInf(pct, 0) {
			row.Pct = &pct
		}
	}
	if r.src != nil {
		row.Name = r.src.NameOf(series.Symbol)
	}
	if row.Name == "" {
		if in, err := provider.StaticInfo(series.Symbol); err == nil {
			row.Name = in.Name
		}
	}
	list = calculated(r.script, list)
	m, err := r.pass(ctx, series, list)
	if err != nil {
		return ScanRow{}, err
	}
	row.V, row.W = valuesOf(scanColumns(r.script), m, len(list))
	return row, nil
}

// bars are the newest days of a symbol and what the script runs on: these, or
// the weeks made of them.
func (r *scanRun) bars(ctx context.Context, symbol string) (series provider.Series, days, list []market.Bar, err error) {
	r.fetched = false
	if series, err = provider.ResolveSeries(r.e.mapper, strings.TrimSpace(symbol), r.tf, ""); err != nil {
		return series, nil, nil, errNoBars
	}
	of := func(days []market.Bar) (provider.Series, []market.Bar, []market.Bar, error) {
		r.data.of(series, days)
		if r.tf == "1W" {
			return series, days, longer(days, "W"), nil
		}
		return series, days, days, nil
	}
	r.data.of(series, nil)
	if r.src != nil {
		if days = r.src.DayBars(series.Symbol); len(days) > 0 {
			return of(newest(days))
		}
	}
	if r.fetches == 0 {
		return series, nil, nil, errNoBars
	}
	t0 := time.Now()
	got, err := r.e.bars.Fetch(ctx, bars.Query{Symbol: series.Symbol, Interval: "1d", Limit: ScanBars})
	if r.fetched = err != nil || time.Since(t0) > 50*time.Millisecond; r.fetched { // what is kept is there at once
		r.fetches--
	}
	if r.refused++; err == nil {
		r.refused = 0
	} else if r.refused >= maxScanRefused {
		r.fetches = 0
	}
	if err != nil || len(got.Bars) == 0 {
		return series, nil, nil, errNoBars
	}
	return of(newest(got.Bars))
}

func newest(list []market.Bar) []market.Bar { return list[max(len(list)-ScanBars, 0):] }

// pass is one run, on a place of its own among the runs of the charts.
func (r *scanRun) pass(ctx context.Context, series provider.Series, list []market.Bar) (m *pine.Machine, err error) {
	defer func() {
		if p := recover(); p != nil {
			m, err = nil, internalError("run", p)
		}
	}()
	turn, err := r.e.places.take(ctx)
	if err != nil {
		return nil, err
	}
	defer turn.done()
	limit := r.e.runTimeout
	if r.script.Requests() {
		limit = max(limit, requestTimeout)
	}
	runCtx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	turn.ctx = runCtx
	var stop atomic.Bool
	defer context.AfterFunc(runCtx, func() { stop.Store(true) })()
	env := r.e.envAt(series, list, "dark", r.e.now())
	env.Info = r.e.infoOf(series.Symbol, series.Interval)
	env.InputText = r.texts
	env.VisibleFrom, env.VisibleTo = list[0].T, list[len(list)-1].T
	env.Cancel, env.MaxSteps, env.MaxArrayElems = &stop, r.e.maxSteps, r.e.maxArrayElems
	r.memory.ask(&env)
	m = r.script.RunData(runCtx, nil, list, r.inputs, 0, env, pine.Requests{Data: turnData{r.data, turn}})
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if m.Err != nil {
		if runCtx.Err() != nil {
			return nil, outOfTime(limit)
		}
		return nil, toRuntimeError(m.Err, list)
	}
	return m, nil
}
