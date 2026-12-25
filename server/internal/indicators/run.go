package indicators

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"candle/market"
	"candle/pine"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// liveSlack is how many more bars than asked for a live run may grow to
// before it starts again on the newest: starting again takes a full run and
// a full update, which would otherwise come with every new bar.
const liveSlack = 500

func (e *Engine) limitOf(req RunRequest) int {
	limit := req.Limit
	if limit <= 0 {
		limit = bars.DefaultLimit
	}
	if c := e.entry(req.ID); c != nil && req.From == 0 {
		limit = max(limit, c.bars)
	}
	return min(limit, e.maxBars)
}

// Run executes the indicator on the bars req asks for, fetching them where
// needed, and returns the columnar result.
func (e *Engine) Run(ctx context.Context, req RunRequest) (*RunResult, *ScriptError, error) {
	res, _, serr, err := e.run(ctx, req)
	return res, serr, err
}

// Update is Run for a page that has the result req.Rev: when that is the one
// before, it gets what changed since. A replay runs its indicators this way
// with every step.
func (e *Engine) Update(ctx context.Context, req RunRequest) (*RunResult, *LiveUpdate, *ScriptError, error) {
	res, prev, serr, err := e.run(ctx, req)
	if serr != nil || err != nil || req.Rev <= 0 {
		return res, nil, serr, err
	}
	if res.Rev == req.Rev {
		prev = res
	}
	if prev == nil || prev.Rev != req.Rev {
		return res, nil, nil, nil
	}
	return res, BuildLiveUpdate("", prev, res), nil, nil
}

func (e *Engine) run(ctx context.Context, req RunRequest) (res, prev *RunResult, serr *ScriptError, err error) {
	series, err := provider.ResolveAdjusted(e.mapper, strings.TrimSpace(req.Symbol), req.TF, req.Session, req.Adj)
	if err != nil {
		return nil, nil, nil, err
	}
	if !req.bounded() {
		return nil, nil, nil, ErrRange
	}
	if e.bars == nil {
		return nil, nil, nil, errors.New("bar store unavailable")
	}
	limit := e.limitOf(req)
	if req.To > 0 && req.From == 0 {
		limit = e.LiveBars(req) // so that the next step goes on from this one
	}
	got, err := e.bars.Fetch(ctx, bars.Query{
		Symbol: series.Symbol, Interval: series.Interval,
		From: req.From * 1000, To: req.To * 1000, Limit: limit,
	})
	if err != nil {
		return nil, nil, nil, err
	}
	return e.runSeries(ctx, series, req.withBar(got.Bars), req)
}

// RunLive executes the indicator on barList, the newest cached bars, as a
// live bar changes. The bars must not be changed afterwards. It also returns
// the result before this one, nil if there is none to compare with. A script
// refused for the memory it takes is not tried again with every tick: each
// time it would push out what is kept of those beside it.
func (e *Engine) RunLive(ctx context.Context, series provider.Series, barList []provider.Bar, req RunRequest) (res, prev *RunResult, serr *ScriptError, err error) {
	if len(barList) == 0 {
		return nil, nil, nil, nil
	}
	req.live = true
	return e.runSeries(ctx, series, barList, req)
}

// LiveBars is how many of the newest bars RunLive wants for req.
func (e *Engine) LiveBars(req RunRequest) int { return min(e.limitOf(req)+liveSlack, bars.MaxLimit) }

// RunOnBars executes the indicator on an explicit slice of bars, which must
// not be changed afterwards.
func (e *Engine) RunOnBars(ctx context.Context, symbol, tfName, interval string, barList []provider.Bar, req RunRequest) (*RunResult, *ScriptError, error) {
	req.Limit = e.maxBars
	res, _, serr, err := e.runSeries(ctx, provider.Series{Symbol: symbol, TF: tfName, Interval: interval}, barList, req)
	return res, serr, err
}

func (e *Engine) runSeries(ctx context.Context, series provider.Series, barList []provider.Bar, req RunRequest) (res, prev *RunResult, serr *ScriptError, err error) {
	script, scriptHash, dispID, dispTitle, dispShort, serr, err := e.resolveScript(req)
	if serr != nil || err != nil {
		return nil, nil, serr, err
	}
	var entry *runCacheEntry
	defer func() {
		if r := recover(); r != nil {
			if entry != nil { // its lock is still held
				entry.machine, entry.result, entry.prev = nil, nil, nil
			}
			res, prev, serr, err = nil, nil, internalError("run", r), nil
		}
	}()
	if tf, ok := calcTimeframe(script, req, series); ok {
		return e.runHigher(ctx, series, tf, barList, req)
	}
	theme := themeOf(req)
	inputFloats, inputTexts, inputSpecs := resolveInputs(script, req.Inputs)
	meta := resultMeta{
		id: dispID, title: dispTitle, short: dispShort,
		series: series, inputs: inputSpecs,
	}
	if len(barList) == 0 {
		return buildEmptyResult(meta, script), nil, nil, nil
	}
	sourceHash, err := e.checkSources(req)
	if err != nil {
		return nil, nil, nil, err
	}

	limit := e.limitOf(req)
	if n := script.CalcBars; n > 0 {
		limit = min(limit, n)
	}
	key := runCacheKey{
		scriptHash: scriptHash,
		inputsHash: hashInputs(inputFloats, inputTexts) + sourceHash + req.Strategy.Key(),
		symbol:     series.Symbol,
		interval:   series.Interval,
		theme:      theme,
		limit:      limit,
		from:       req.From,
		replay:     req.To > 0,
		alert:      script.AsksLive && req.live && isForAlert(ctx),
	}
	if req.live && e.refusedLately(key) {
		return nil, nil, toRuntimeError(pine.ErrAllocLimit, nil), nil
	}
	entry = e.getOrCreateEntry(key)
	if req.Profile { // measured whole, on a machine of its own
		entry = &runCacheEntry{}
	}
	entry.mu.Lock()
	defer entry.mu.Unlock()

	if len(barList) > limit {
		barList = barList[entry.start(barList, limit):]
	}
	env := e.envAt(series, barList, theme, req.present(barList, e.now()))
	env.Info = e.infoOf(series.Symbol, series.Interval)
	env.InputText = inputTexts
	env.Profile = req.Profile
	if key.alert { // the bar before may get its last word only now
		env.LiveFrom = barList[max(len(barList)-2, 0)].T
	}
	var visible [2]int64
	if script.VisibleRange {
		visible = req.visible(barList)
		env.VisibleFrom, env.VisibleTo = visible[0], visible[1]
	}
	var sourceRevs []int64
	if env.InputSeries, sourceRevs, serr, err = e.sourceValues(ctx, script, series, barList, req); serr != nil || err != nil {
		return nil, nil, serr, err
	}
	firstT, lastBar := barList[0].T, barList[len(barList)-1]
	end := req.end(pine.BarEnd(env, lastBar.T))
	req.clock(&env, end, e.now)
	// In a replay what a script asks for, or its bar magnifier, depends on
	// where the replay is.
	moved := req.To > 0 && entry.end != end && (script.Requests() || req.magnified(script))
	if entry.result != nil && !moved &&
		entry.barCount == len(barList) &&
		entry.firstT == firstT &&
		entry.lastBar == lastBar && entry.machine.RanBefore(barList) &&
		entry.lastClosed == env.LastClosed &&
		entry.visible == visible &&
		slices.Equal(entry.sourceRevs, sourceRevs) {
		hit := *entry.result
		hit.ID, hit.Title, hit.Short = dispID, dispTitle, dispShort
		hit.Cached = true
		hit.ComputeMs = 0
		return &hit, entry.prev, nil, nil
	}

	broker, notes, err := e.broker(ctx, script, series, barList, req.Strategy)
	if err != nil {
		return nil, nil, nil, err
	}
	env.Broker = broker
	store := storeData{e: e, chart: series, replay: req.To > 0, end: end, banks: &banksSeen{}, flat: &flatSeen{}}
	store.flat.note(e, series)
	if c := e.entry(dispID); c != nil && c.lower && req.Source == "" {
		store.lower = &lowerSeen{}
	}
	data := pine.Requests{Data: store.forStrategy(env)}
	if moved {
		if end < entry.end { // went back: the machine holds bars of what is the future now
			entry.machine = nil
		}
		data.MaxAge = 1
	}
	if entry.machine == nil {
		entry.lower, entry.banks, entry.flat = nil, nil, nil
	}
	m, durMs, serr, err := e.execute(ctx, entry, script, barList, inputFloats, env, data)
	if serr != nil || err != nil {
		e.resized(entry) // it keeps nothing any more
		if serr != nil && serr.Message == pine.ErrAllocLimit.Error() {
			e.refuse(key)
		}
		return nil, nil, serr, err
	}
	built := extractRunResult(meta, script, m, barList, durMs)
	built.Strategy = strategyReport(script, m, env, barList, notes)
	if store.lower != nil {
		if entry.lower = store.lower.after(entry.lower); entry.lower == nil { // the chart's own are the smallest there are
			entry.lower = &LowerBars{TF: series.TF, From: firstT / 1000, Volume: slices.ContainsFunc(barList, func(b provider.Bar) bool { return b.V > 0 })}
		}
		built.Lower = entry.lower
	}
	entry.banks = store.banks.after(entry.banks)
	built.Banks = entry.banks
	entry.flat = store.flat.after(entry.flat)
	built.Warnings = append(built.Warnings, rangeWarnings(script, inputSpecs, entry.flat)...)
	built.boundTexts()
	built.Rev = e.rev.Add(1)
	if req.Profile {
		built.Profile = extractProfile(m)
		return built, nil, nil, nil
	}
	entry.machine = m
	entry.barCount = len(barList)
	entry.firstT = firstT
	entry.lastBar = lastBar
	entry.lastClosed = env.LastClosed
	entry.visible, entry.sourceRevs = visible, sourceRevs
	entry.end = end
	entry.prev, entry.result = entry.result, built
	e.resized(entry)

	outCopy := *built
	return &outCopy, entry.prev, nil, nil
}

// calculated is what of list a script runs on: no more of the newest bars than
// its calc_bars_count.
func calculated(script *pine.Script, list []provider.Bar) []provider.Bar {
	if n := script.CalcBars; n > 0 && len(list) > n {
		return list[len(list)-n:]
	}
	return list
}

// visible is the range in view in milliseconds: all of bars when the page
// did not say.
func (r RunRequest) visible(bars []provider.Bar) [2]int64 {
	from, to := r.VisibleFrom*1000, r.VisibleTo*1000
	if from <= 0 {
		from = bars[0].T
	}
	if to <= 0 {
		to = bars[len(bars)-1].T
	}
	return [2]int64{from, to}
}

// start is where in barList, longer than limit, a run begins: where the last
// one did while that is not too far back, or limit bars from the end.
func (ent *runCacheEntry) start(barList []provider.Bar, limit int) int {
	if ent.result != nil && ent.barCount >= limit {
		i, ok := slices.BinarySearchFunc(barList, ent.firstT, func(b provider.Bar, t int64) int {
			return int(min(max(b.T-t, -1), 1))
		})
		if ok && len(barList)-i <= limit+liveSlack {
			return i
		}
	}
	return len(barList) - limit
}

// execute runs script on barList, going on from entry's machine where it can,
// within the engine's limits of time, memory and runs at once.
func (e *Engine) execute(ctx context.Context, entry *runCacheEntry, script *pine.Script, barList []market.Bar, inputs []float64, env pine.Env, data pine.Requests) (*pine.Machine, float64, *ScriptError, error) {
	turn, err := e.places.take(ctx)
	if err != nil {
		return nil, 0, nil, err
	}
	limit := e.runTimeout
	if script.Requests() || env.Broker.Config != nil && env.Broker.Config.BarMagnifier { // what it asks for may have to be fetched; its own work is limited by steps
		limit = max(limit, requestTimeout)
	}
	runCtx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	turn.ctx = runCtx
	data.Data = turnData{data.Data, turn}

	var cancelFlag atomic.Bool
	env.Cancel = &cancelFlag
	env.MaxSteps = e.maxSteps
	env.MaxArrayElems = e.maxArrayElems

	timeout := outOfTime(limit)
	memory := e.memory.watch(roomy(), func() { cancelFlag.Store(true); cancel() })
	defer memory.end() // once the machine of a run that failed is let go, too
	memory.ask(&env)

	// In the caller's goroutine: a live tick is shorter than waking another.
	defer context.AfterFunc(runCtx, func() { cancelFlag.Store(true) })()
	t0 := time.Now()
	m := runScript(turn, func() *pine.Machine {
		return script.RunData(runCtx, entry.machine, barList, inputs, 0, env, data)
	})
	if ended := runCtx.Err(); ended != nil || m.Err != nil {
		entry.machine, entry.result, entry.prev = nil, nil, nil
		switch {
		case memory.exceeded():
			return nil, 0, toRuntimeError(pine.ErrAllocLimit, nil), nil
		case errors.Is(ended, context.DeadlineExceeded):
			return nil, 0, timeout, nil
		case ended != nil:
			return nil, 0, nil, ended
		}
		return nil, 0, toRuntimeError(m.Err, barList), nil
	}
	return m, float64(time.Since(t0).Microseconds()) / 1000.0, nil, nil
}

// runScript calls run and gives its place back, also when it panics.
func runScript(turn *turn, run func() *pine.Machine) (m *pine.Machine) {
	defer turn.done()
	defer func() {
		if r := recover(); r != nil {
			m = &pine.Machine{Err: internalError("run", r)}
		}
	}()
	return run()
}

// themeOf is one of two: it is part of the key of what is kept.
func themeOf(req RunRequest) string {
	if strings.EqualFold(req.Theme, "light") {
		return "light"
	}
	return "dark"
}
