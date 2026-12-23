package indicators

import (
	"context"
	"errors"
	"runtime/debug"
	"testing"
	"time"

	"candle/pine"
)

// jobsOf are the jobs of e, all forgotten when the test ends: results are kept
// for a while, and with them the engine.
func jobsOf(t *testing.T, e *Engine) *StrategyJobs {
	t.Helper()
	jobs := NewStrategyJobs(e)
	t.Cleanup(jobs.Clear)
	return jobs
}

func startJob(t *testing.T, jobs *StrategyJobs, req StrategyJobRequest) StrategyJob {
	t.Helper()
	job, serr, err := jobs.Start(req)
	if serr != nil || err != nil {
		t.Fatal(serr, err)
	}
	return job
}

// untilRunning waits until the script of a job runs.
func untilRunning(t *testing.T, jobs *StrategyJobs, id string) {
	t.Helper()
	for seq := int64(0); ; {
		job, err := jobs.Get(t.Context(), id, seq, time.Second)
		if err != nil {
			t.Fatal(err)
		}
		if seq = job.Seq; job.Phase == "running" {
			return
		}
	}
}

// However many jobs wait, they take one of the places for runs; charts go on
// beside them, with the memory they have at other times.
func TestJobsLeaveRoomForCharts(t *testing.T) {
	defer debug.SetMemoryLimit(debug.SetMemoryLimit(512 << 20))
	list := hourBars(3000)
	eng := newTestEngine(t, list, DefaultRunTimeout)
	jobs := jobsOf(t, eng)
	req := deepRequest(list, 0)
	req.Run.Source = endless
	first := startJob(t, jobs, req)
	startJob(t, jobs, req)
	untilRunning(t, jobs, first.ID)
	for range 20 {
		if free := cap(eng.places.all) - len(eng.places.all); free < 3 {
			t.Fatalf("%d of %d places are left", free, cap(eng.places.all))
		}
		time.Sleep(10 * time.Millisecond)
	}
	if got := processLimit(); got != 512<<20 {
		t.Errorf("a chart's run may take %d MB during a job", got>>20)
	}
	res, serr, err := eng.Run(t.Context(), RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1h", Source: twoAverages, Limit: 500})
	if res == nil {
		t.Errorf("a chart beside a job: %v %v", serr, err)
	}
	jobs.Clear()
	for t0 := time.Now(); ownLimit.Load() != 0; time.Sleep(10 * time.Millisecond) {
		if time.Since(t0) > 5*time.Second {
			t.Fatal("the job goes on")
		}
	}
	if got := debug.SetMemoryLimit(-1); got != 512<<20 {
		t.Errorf("%d MB are left as the limit", got>>20)
	}
}

// What no budget of the script counts stops the job too.
func TestJobMemoryWatch(t *testing.T) {
	jobs := jobsOf(t, newTestEngine(t, hourBars(200), DefaultRunTimeout))
	jobs.limits.heap = 60 << 20
	job := startJob(t, jobs, StrategyJobRequest{Kind: "backtest", Run: RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1h", Source: `//@version=6
strategy("x", overlay = true)
type T
    string e
var a = array.new<T>()
if barstate.isfirst
    for i = 0 to 90000
        array.push(a, T.new(str.repeat(str.tostring(i % 10), 40000)))
plot(1)
`}})
	if job = finish(t, jobs, job.ID); job.State != "failed" || job.Error != "script" || job.Detail != pine.ErrAllocLimit.Error() {
		t.Errorf("%s: %s %s", job.State, job.Error, job.Detail)
	}
}

// A fault of the program ends the job, not the server, and the next one runs.
func TestJobPanic(t *testing.T) {
	list := hourBars(500)
	eng := newTestEngine(t, list, DefaultRunTimeout)
	jobs := jobsOf(t, eng)
	store := eng.bars
	eng.bars = nil
	job := finish(t, jobs, startJob(t, jobs, deepRequest(list, 0)).ID)
	if job.State != "failed" || job.Error != "script" || job.Detail != "internal error of the script engine" {
		t.Fatalf("%+v", job)
	}
	eng.bars = store
	if job = finish(t, jobs, startJob(t, jobs, deepRequest(list, 0)).ID); job.State != "done" {
		t.Errorf("the job after it: %+v", job)
	}
}

func TestJobsAreForgotten(t *testing.T) {
	list := hourBars(500)
	jobs := jobsOf(t, newTestEngine(t, list, DefaultRunTimeout))
	count := func() int {
		jobs.mu.Lock()
		defer jobs.mu.Unlock()
		if len(jobs.jobs) != len(jobs.order) {
			t.Errorf("%d jobs, %d in the list", len(jobs.jobs), len(jobs.order))
		}
		return len(jobs.order)
	}
	for range jobsKept + 3 {
		finish(t, jobs, startJob(t, jobs, deepRequest(list, 0)).ID)
	}
	if n := count(); n > jobsKept+1 { // and the one that has just ended
		t.Errorf("%d jobs are kept", n)
	}

	// All at once, with who waits for one and with the one that runs.
	req := deepRequest(list, 0)
	req.Run.Source = endless
	job := startJob(t, jobs, req)
	untilRunning(t, jobs, job.ID)
	now, _ := jobs.Get(t.Context(), job.ID, 0, 0)
	waits := make(chan error, 1)
	go func() {
		_, err := jobs.Get(context.Background(), job.ID, now.Seq, 10*time.Second)
		waits <- err
	}()
	time.Sleep(20 * time.Millisecond)
	jobs.Clear()
	select {
	case err := <-waits:
		if !errors.Is(err, ErrNoJob) {
			t.Errorf("who waited was told %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Error("who waited still waits")
	}
	if n := count(); n != 0 {
		t.Errorf("%d jobs after all were cleared", n)
	}

	// By itself after a while, without another job.
	jobs.mu.Lock()
	jobs.limits.kept = 200 * time.Millisecond
	jobs.mu.Unlock()
	if job = finish(t, jobs, startJob(t, jobs, deepRequest(list, 0)).ID); job.State != "done" {
		t.Fatalf("%+v", job)
	}
	time.Sleep(600 * time.Millisecond)
	if n := count(); n != 0 {
		t.Errorf("%d jobs are kept for ever", n)
	}
}
