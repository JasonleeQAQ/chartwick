package indicators

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"candle/market"
	"candle/pine"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// Limits of the long strategy runs. One runs at a time.
const (
	MaxDeepBars   = 200_000
	deepWarmup    = 1000 // bars before the range, for the script's averages
	deepMemory    = 80 << 20
	deepProbe     = 2000 // bars run to see what the script keeps by the bar
	deepSteps     = 3_000_000_000
	maxJobTrades  = 50_000
	maxJobsQueued = 4
	jobTime       = 10 * time.Minute
	jobKept       = 15 * time.Minute // after its end, and at most jobsKept of them
	jobsKept      = 3
	jobAbandoned  = 90 * time.Second // nobody asks how it goes
	jobTick       = 300 * time.Millisecond
	// While a job runs the kept indicator runs may take less, and the garbage
	// collector works harder, to keep the server small.
	jobCacheBytes = 48 << 20
	jobHeap       = 250 << 20
)

var (
	ErrJobRequest = errors.New("invalid strategy job")
	ErrJobsFull   = errors.New("too many strategy jobs are waiting")
	ErrNoJob      = errors.New("no such strategy job")
)

// StrategyJobRequest asks for a run too long for a reply. Run.From and Run.To
// bound the bars traded on; without them they are the newest Run.Limit, or
// all there are up to MaxDeepBars. Run.To, Bar and Until bound a replay as in
// a run: nothing after them is looked at.
type StrategyJobRequest struct {
	Kind string         `json:"kind"` // backtest, optimize
	Run  RunRequest     `json:"run"`
	Vary []StrategyVary `json:"vary,omitempty"`
}

// StrategyJob is how a job stands.
type StrategyJob struct {
	ID    string `json:"id"`
	Kind  string `json:"kind"`
	State string `json:"state"`           // queued, running, done, failed, cancelled
	Phase string `json:"phase,omitempty"` // loading, running
	Done  int64  `json:"done"`            // bars, or runs of an optimisation
	Total int64  `json:"total"`           // 0 while it is not known
	Seq   int64  `json:"seq"`             // grows with every change
	// Error is a code, Detail what there is to say beyond it.
	Error    string                `json:"error,omitempty"`
	Detail   string                `json:"detail,omitempty"`
	DetailZh string                `json:"detailZh,omitempty"` // Detail in Chinese, where it is not the script's own words
	Report   *StrategyDetail       `json:"report,omitempty"`
	Runs     *StrategyOptimization `json:"runs,omitempty"`
}

type strategyJob struct {
	StrategyJob
	req     StrategyJobRequest
	cancel  context.CancelFunc
	changed chan struct{} // closed at the next change
	asked   time.Time
	ended   time.Time
}

// StrategyJobs runs them one after the other.
type StrategyJobs struct {
	e *Engine

	mu     sync.Mutex
	jobs   map[string]*strategyJob
	order  []*strategyJob
	active bool
	timer  *time.Timer // until the next result is to be forgotten
	limits jobLimits
}

type jobLimits struct {
	bars      int
	memory    int64
	time      time.Duration
	abandoned time.Duration
	kept      time.Duration
	heap      uint64 // in use by the whole process while a job runs
}

func NewStrategyJobs(e *Engine) *StrategyJobs {
	return &StrategyJobs{e: e, jobs: map[string]*strategyJob{}, limits: jobLimits{bars: MaxDeepBars, memory: deepMemory, time: jobTime, abandoned: jobAbandoned, kept: jobKept, heap: jobHeap}}
}

// Start checks req and puts it in the queue.
func (j *StrategyJobs) Start(req StrategyJobRequest) (StrategyJob, *ScriptError, error) {
	none := StrategyJob{}
	r := &req.Run
	if _, err := provider.ResolveAdjusted(j.e.mapper, strings.TrimSpace(r.Symbol), r.TF, r.Session, r.Adj); err != nil {
		return none, nil, err
	}
	if !r.bounded() {
		return none, nil, ErrRange
	}
	script, _, _, _, _, serr, err := j.e.resolveScript(*r)
	if serr != nil || err != nil {
		return none, serr, err
	}
	if !script.IsStrategy {
		return none, nil, ErrNoStrategy
	}
	if r.Strategy != nil {
		cfg := script.Strategy
		if err := r.Strategy.apply(&cfg); err != nil {
			return none, nil, err
		}
	}
	switch req.Kind {
	case "backtest":
	case "optimize":
		if _, err := planOf(script, r.Inputs, req.Vary); err != nil {
			return none, nil, err
		}
	default:
		return none, nil, fmt.Errorf("%w: kind must be backtest or optimize", ErrJobRequest)
	}

	j.mu.Lock()
	defer j.mu.Unlock()
	j.tidy()
	waiting := 0
	for _, o := range j.order {
		if o.ended.IsZero() {
			waiting++
		}
	}
	if waiting >= maxJobsQueued {
		return none, nil, ErrJobsFull
	}
	var b [8]byte
	_, _ = rand.Read(b[:])
	job := &strategyJob{
		StrategyJob: StrategyJob{ID: hex.EncodeToString(b[:]), Kind: req.Kind, State: "queued", Seq: 1},
		req:         req, changed: make(chan struct{}), asked: time.Now(),
	}
	j.jobs[job.ID] = job
	j.order = append(j.order, job)
	if !j.active {
		j.active = true
		go j.work()
	}
	return job.StrategyJob, nil, nil
}

// tidy forgets jobs that ended long ago, and all but the newest of the rest.
func (j *StrategyJobs) tidy() {
	kept := 0
	for i := len(j.order) - 1; i >= 0; i-- {
		job := j.order[i]
		if job.ended.IsZero() {
			continue
		}
		if kept++; kept > jobsKept || time.Since(job.ended) >= j.limits.kept {
			delete(j.jobs, job.ID)
			j.order = slices.Delete(j.order, i, i+1)
		}
	}
}

// tidyLater sees to it that results go in time when no job follows. It is
// called with mu held; the one timer there is keeps the engine in memory.
func (j *StrategyJobs) tidyLater() {
	if j.timer != nil {
		return
	}
	for _, job := range j.order {
		if !job.ended.IsZero() {
			j.timer = time.AfterFunc(max(j.limits.kept-time.Since(job.ended), time.Millisecond), func() {
				j.mu.Lock()
				defer j.mu.Unlock()
				j.timer = nil
				j.tidy()
				j.tidyLater()
			})
			return
		}
	}
}

// Clear stops and forgets all jobs, with their results.
func (j *StrategyJobs) Clear() {
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.timer != nil {
		j.timer.Stop()
		j.timer = nil
	}
	all := j.order
	j.order = nil
	clear(j.jobs) // first: who waits for one finds it gone
	for _, job := range all {
		if job.cancel != nil {
			job.cancel()
		}
		if job.ended.IsZero() {
			job.end("cancelled")
		}
	}
}

// Get tells how a job stands, once it is further than since or a while has
// gone by.
func (j *StrategyJobs) Get(ctx context.Context, id string, since int64, wait time.Duration) (StrategyJob, error) {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	for {
		j.mu.Lock()
		job := j.jobs[id]
		if job == nil {
			j.mu.Unlock()
			return StrategyJob{}, ErrNoJob
		}
		job.asked = time.Now()
		now, changed := job.StrategyJob, job.changed
		j.mu.Unlock()
		if now.Seq > since {
			return now, nil
		}
		select {
		case <-changed:
		case <-timer.C:
			return now, nil
		case <-ctx.Done():
			return now, ctx.Err()
		}
	}
}

// Cancel stops a job, or takes it out of the queue.
func (j *StrategyJobs) Cancel(id string) error {
	j.mu.Lock()
	defer j.mu.Unlock()
	job := j.jobs[id]
	if job == nil {
		return ErrNoJob
	}
	if job.ended.IsZero() {
		if job.cancel != nil {
			job.cancel() // its worker sees to the rest
		} else {
			job.end("cancelled")
			j.tidyLater()
		}
	}
	return nil
}

// change does f to a job that has not ended and wakes those who wait.
func (j *StrategyJobs) change(job *strategyJob, f func()) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if job.ended.IsZero() {
		f()
		job.touch()
	}
}

func (job *strategyJob) touch() {
	job.Seq++
	close(job.changed)
	job.changed = make(chan struct{})
}

func (job *strategyJob) end(state string) {
	job.State, job.ended = state, time.Now()
	job.req = StrategyJobRequest{} // the script is not needed any more
	job.touch()
}

// next takes the job whose turn it is and marks it as running.
func (j *StrategyJobs) next(cancel context.CancelFunc) (*strategyJob, StrategyJobRequest) {
	j.mu.Lock()
	defer j.mu.Unlock()
	for _, job := range j.order {
		if job.State == "queued" {
			job.State, job.Phase, job.cancel = "running", "loading", cancel
			job.touch()
			return job, job.req
		}
	}
	j.active = false
	return nil, StrategyJobRequest{}
}

// limit is what holds for the job that begins; tests change it.
func (j *StrategyJobs) limit() jobLimits {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.limits
}

func (j *StrategyJobs) work() {
	for j.one() {
	}
}

// one runs the next job; false when there is none.
func (j *StrategyJobs) one() bool {
	ctx, cancel := context.WithTimeout(context.Background(), j.limit().time)
	defer cancel()
	job, req := j.next(cancel)
	if job != nil {
		j.run(ctx, cancel, job, req)
	}
	return job != nil
}

func (j *StrategyJobs) run(ctx context.Context, cancel context.CancelFunc, job *strategyJob, req StrategyJobRequest) {
	j.e.testing.Add(1)
	defer j.e.testing.Add(-1)
	defer j.e.makeRoom()()
	limits := j.limit()
	memory := j.e.memory.watch(limits.heap, cancel)
	defer memory.end()
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		tick := time.NewTicker(min(limits.abandoned/4, time.Second))
		defer tick.Stop()
		for {
			select {
			case <-stop:
				return
			case <-tick.C:
				j.mu.Lock()
				gone := time.Since(job.asked) > limits.abandoned
				j.mu.Unlock()
				if gone {
					cancel()
					return
				}
			}
		}
	}()
	r := &jobRun{jobs: j, job: job, e: j.e, req: req, memory: memory}
	report, runs, err := r.safely(ctx)
	defer func() {
		j.mu.Lock()
		defer j.mu.Unlock()
		j.tidyLater()
	}()
	j.change(job, func() {
		job.Report, job.Runs = report, runs
		var serr *ScriptError
		var coded *jobError
		switch {
		case err == nil:
			job.end("done")
			return
		case memory.exceeded():
			job.fail(scriptFailed(toRuntimeError(pine.ErrAllocLimit, nil)))
		case errors.Is(ctx.Err(), context.DeadlineExceeded):
			job.Error = "time_up"
		case ctx.Err() != nil:
			job.end("cancelled")
			return
		case errors.As(err, &coded):
			job.fail(coded)
		case errors.As(err, &serr):
			job.fail(scriptFailed(serr))
		default:
			job.Error = "source" // what it says of the source stays here
		}
		job.end("failed")
	})
}

// jobError is a reason the page has words for.
type jobError struct{ code, detail, zh string }

func scriptFailed(e *ScriptError) *jobError {
	return &jobError{code: "script", detail: e.Message, zh: e.Zh}
}

func (j *StrategyJob) fail(e *jobError) {
	j.Error, j.Detail, j.DetailZh = e.code, e.detail, e.zh
}

func (e *jobError) Error() string { return e.code + " " + e.detail }

// makeRoom lets go of kept runs and holds the heap small until the function
// it returns is called.
func (e *Engine) makeRoom() func() {
	e.cacheMu.Lock()
	most := e.maxCacheBytes
	e.maxCacheBytes = min(most, jobCacheBytes)
	for e.lru.Len() > 1 && e.usedBytes > e.maxCacheBytes {
		e.evictOldest()
	}
	e.cacheMu.Unlock()
	was := debug.SetMemoryLimit(-1)
	ownLimit.Store(was)
	debug.SetMemoryLimit(min(was, jobHeap))
	debug.FreeOSMemory() // so that what was let go does not count as in use
	return func() {
		e.cacheMu.Lock()
		e.maxCacheBytes = most
		e.cacheMu.Unlock()
		debug.SetMemoryLimit(was)
		ownLimit.Store(0)
		debug.FreeOSMemory()
	}
}

// jobRun is the work of one job.
type jobRun struct {
	jobs   *StrategyJobs
	job    *strategyJob
	req    StrategyJobRequest
	e      *Engine
	script *pine.Script
	series provider.Series
	bars   []market.Bar
	env    pine.Env
	notes  []StrategyNote
	data   *memoData
	memory *watched
}

// safely is do, but a fault of the engine is an error of this job and does
// not end the process.
func (r *jobRun) safely(ctx context.Context) (d *StrategyDetail, o *StrategyOptimization, err error) {
	defer func() {
		if p := recover(); p != nil {
			d, o, err = nil, nil, internalError("run", p)
		}
	}()
	return r.do(ctx)
}

func (r *jobRun) do(ctx context.Context) (*StrategyDetail, *StrategyOptimization, error) {
	req := r.req.Run
	script, _, _, title, _, serr, err := r.e.resolveScript(req)
	if serr != nil {
		return nil, nil, serr
	}
	if err != nil {
		return nil, nil, err
	}
	r.script = script
	if len(req.Sources) > 0 { // the other indicator only runs on as many bars as a chart has
		return nil, nil, &jobError{code: "on_indicator"}
	}
	if r.series, err = provider.ResolveAdjusted(r.e.mapper, strings.TrimSpace(req.Symbol), req.TF, req.Session, req.Adj); err != nil {
		return nil, nil, err
	}
	if err := r.load(ctx, req); err != nil {
		return nil, nil, err
	}
	inputs, texts, _ := resolveInputs(script, req.Inputs)
	r.env.InputText = texts
	if err := r.fit(ctx, inputs); err != nil {
		return nil, nil, err
	}
	if r.job.Kind == "optimize" {
		out, err := r.optimize(ctx, req)
		return nil, out, err
	}

	var done atomic.Int64
	r.env.Broker.Done = &done
	total := int64(len(r.bars))
	r.jobs.change(r.job, func() { r.job.Phase, r.job.Done, r.job.Total = "running", 0, total })
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		tick := time.NewTicker(jobTick)
		defer tick.Stop()
		for {
			select {
			case <-stop:
				return
			case <-tick.C:
				if n := done.Load(); n != r.job.Done { // only this goroutine writes it now
					r.jobs.change(r.job, func() { r.job.Done = n })
				}
			}
		}
	}()
	m, err := r.pass(ctx, nil, r.bars, inputs, r.env, deepSteps)
	if err != nil {
		return nil, nil, err
	}
	rep := strategyReport(script, m, r.env, r.bars, r.notes)
	d := rep.src.detail(maxJobTrades)
	d.Title, d.Symbol, d.TF, d.Session = title, r.series.Symbol, r.series.TF, r.series.Session
	d.Config, d.Script = rep.Config, rep.Script
	return d, nil, nil
}

// load gets the bars and what trading them takes.
func (r *jobRun) load(ctx context.Context, req RunRequest) error {
	most := r.jobs.limits.bars
	warm := 0
	if req.From > 0 {
		warm = deepWarmup
	} else if req.Limit > 0 {
		most = min(most, req.Limit)
	}
	list, cut, err := r.e.bars.History(ctx, bars.HistoryQuery{
		Symbol: r.series.Symbol, Interval: r.series.Interval, From: req.From * 1000, To: req.To * 1000, Before: warm, Max: most,
		Loaded: func(n int) { r.jobs.change(r.job, func() { r.job.Done = int64(n) }) },
	})
	if err != nil {
		return err
	}
	list = calculated(r.script, req.withBar(list))
	if len(list) == 0 || list[len(list)-1].T < req.From*1000 {
		return &jobError{code: "no_bars"}
	}
	if cut && (req.From > 0 || req.Limit == 0) {
		r.notes = append(r.notes, StrategyNote{Code: "bars_cut", Vars: map[string]any{"n": len(list)}})
	}
	r.bars = list
	r.env = r.e.envAt(r.series, list, "dark", req.present(list, r.e.now()))
	r.env.Info = r.e.infoOf(r.series.Symbol, r.series.Interval)
	broker, notes, err := r.e.broker(ctx, r.script, r.series, list, req.Strategy)
	if err != nil {
		return err
	}
	broker.From = req.From * 1000
	r.env.Broker = broker
	r.notes = append(r.notes, notes...)
	end := req.end(pine.BarEnd(r.env, list[len(list)-1].T))
	req.clock(&r.env, end, r.e.now)
	r.data = &memoData{d: pagedData{storeData{e: r.e, chart: r.series, replay: req.To > 0, end: end}}}
	return nil
}

// fit runs the script on the first bars to see how much it keeps by the bar,
// and lets go of the oldest bars where all of them would take too much.
func (r *jobRun) fit(ctx context.Context, inputs []float64) error {
	if len(r.bars) <= 2*deepProbe {
		return nil
	}
	env := r.env
	env.Broker.From = 0
	env.LastClosed = true
	probe := func(n int) (int64, error) {
		m, err := r.pass(ctx, nil, r.bars[:n], inputs, env, deepSteps)
		if err != nil {
			return 0, err
		}
		kept := m.Bytes()
		if st := m.Strategy; st != nil { // and what the report takes for each
			kept += int64(cap(st.Trades))*80 + int64(cap(st.Signals))*56 + int64(cap(st.Fills))*48
		}
		return kept, nil
	}
	short, err := probe(deepProbe / 2)
	if err != nil {
		return err
	}
	long, err := probe(deepProbe)
	if err != nil {
		return err
	}
	// The bars, and the columns the report is made with. deepMemory is without
	// the copy of the bars and two of the three curves that Bytes counts.
	each := max((long-short)/(deepProbe/2)-56-2*8, 1) + 56 + 48
	most := int(r.jobs.limits.memory / each)
	if len(r.bars) > most {
		r.bars = slices.Clone(r.bars[len(r.bars)-most:])
		r.notes = append(r.notes, StrategyNote{Code: "memory_cut", Vars: map[string]any{"n": most}})
	}
	return nil
}

// pass is one run of the script, within the job's time. It takes one of the
// engine's places for runs, never more: the others are for the charts.
func (r *jobRun) pass(ctx context.Context, m *pine.Machine, list []market.Bar, inputs []float64, env pine.Env, steps int64) (*pine.Machine, error) {
	turn, err := r.e.places.take(ctx)
	if err != nil {
		return nil, err
	}
	defer turn.done()
	var cancel atomic.Bool
	defer context.AfterFunc(ctx, func() { cancel.Store(true) })()
	env.Cancel, env.MaxSteps, env.MaxArrayElems = &cancel, steps, r.e.maxArrayElems
	r.memory.ask(&env)
	m = r.script.RunData(ctx, m, list, inputs, 0, env, pine.Requests{Data: turnData{r.data, turn}, MaxAge: 2 * jobTime})
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if m.Err != nil {
		return nil, toRuntimeError(m.Err, list)
	}
	return m, nil
}

// memoData keeps what the runs of a job ask for: each asks for the same.
type memoData struct {
	d  pine.Data
	mu sync.Mutex
	m  map[string]memoBars
}

type memoBars struct {
	list []market.Bar
	info pine.SymbolInfo
}

func (d *memoData) Bars(ctx context.Context, symbol, interval string, from, to int64, opt pine.BarOptions) ([]market.Bar, pine.SymbolInfo, error) {
	key := fmt.Sprint(symbol, "|", interval, "|", from, "|", to, "|", opt)
	d.mu.Lock()
	have, ok := d.m[key]
	d.mu.Unlock()
	if ok {
		return have.list, have.info, nil // the engine takes a copy
	}
	list, info, err := d.d.Bars(ctx, symbol, interval, from, to, opt)
	if err == nil {
		d.mu.Lock()
		if d.m == nil || len(d.m) >= 40 {
			d.m = map[string]memoBars{}
		}
		d.m[key] = memoBars{list, info}
		d.mu.Unlock()
	}
	return list, info, err
}

func (d *memoData) Values(ctx context.Context, q pine.ValueQuery) ([]pine.Value, error) {
	return d.d.Values(ctx, q)
}
