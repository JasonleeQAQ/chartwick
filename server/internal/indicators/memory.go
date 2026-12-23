package indicators

import (
	"log"
	"math"
	"runtime"
	"runtime/debug"
	"runtime/metrics"
	"sync"
	"sync/atomic"
	"time"

	"candle/pine"
)

// The limits a script has of its own count what it does most, not all that
// can take memory. So the process is looked at too while scripts run: it must
// not reach what the container may have, as that ends the server.
const (
	memoryLook   = 10 * time.Millisecond
	memoryGrowth = 96 << 20 // what a run may keep while the process has room at all
	memoryLittle = 8 << 20  // a run that keeps less is not stopped: it would not help
	memoryUsual  = 512 << 20
	memoryWait   = 200 * time.Millisecond // for the runs to say what they keep
)

// ownLimit is the limit of the process while a strategy job holds the
// collector to a lower one, or 0. What a chart's run may take stays the same.
var ownLimit atomic.Int64

func processLimit() int64 {
	limit := ownLimit.Load()
	if limit == 0 {
		limit = debug.SetMemoryLimit(-1)
	}
	if limit == math.MaxInt64 {
		limit = memoryUsual
	}
	return limit
}

// roomy is how much may be in use before a run is stopped for what it keeps,
// and full beyond how much one is whatever happens. The container has half as
// much again as the limit, for all that is not the heap.
func roomy() uint64 { return uint64(processLimit() / 8 * 5) }
func full() uint64  { return uint64(processLimit() / 8 * 7) }

// A guard looks after the memory while scripts run. Which of them takes it
// cannot be seen from outside. So when it gets short all are held where they
// are, kept runs are let go, and if that is not enough each says what it
// keeps, and the one with the most is stopped. The others go on.
type guard struct {
	free func(bytes int64) // lets go of about as much of what finished runs keep

	weigh   atomic.Bool // the runs are asked
	mu      sync.Mutex
	runs    map[*watched]struct{}
	looking bool          // look is running
	hold    chan struct{} // closed when those held may go on, nil while none are
	said    chan struct{} // has something when one has answered
	quiet   uint64        // what is in use without a run to blame: look again beyond it
}

// A watched is one run, or the runs of a job.
type watched struct {
	g       *guard
	from    uint64 // how much may be in use before it is stopped for what it keeps
	stop    func()
	over    atomic.Bool
	free    chan struct{} // closed as it is stopped, to be held no longer
	ended   chan struct{}
	weight  int64 // as it said last, under g.mu
	waiting bool  // it has answered and is held
}

func newGuard(free func(int64)) *guard {
	return &guard{free: free, runs: map[*watched]struct{}{}, said: make(chan struct{}, 1)}
}

// watch looks after a run until its end is called. stop is to end it soon.
func (g *guard) watch(from uint64, stop func()) *watched {
	r := &watched{g: g, from: from, stop: stop, free: make(chan struct{}), ended: make(chan struct{})}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.runs[r] = struct{}{}; len(g.runs) == 1 {
		g.quiet = 0
	}
	if !g.looking { // the last one looks once more after the last run
		g.looking = true
		time.AfterFunc(memoryLook, g.look) // most runs of a live chart are over by then
	}
	return r
}

func (r *watched) end() {
	r.g.mu.Lock()
	defer r.g.mu.Unlock()
	delete(r.g.runs, r)
	close(r.ended)
}

func (r *watched) exceeded() bool { return r.over.Load() }

// ask has env's run say what it keeps when it is asked.
func (r *watched) ask(env *pine.Env) { env.Weigh, env.Weighed = &r.g.weigh, r.weighed }

// weighed takes down what the run keeps, and holds it while the guard decides.
func (r *watched) weighed(bytes int64) {
	g := r.g
	g.mu.Lock()
	r.weight = bytes
	hold := g.hold
	r.waiting = hold != nil
	g.mu.Unlock()
	if hold == nil {
		return
	}
	select {
	case g.said <- struct{}{}:
	default:
	}
	select {
	case <-hold:
	case <-r.free:
	}
}

// look runs while there are runs.
func (g *guard) look() {
	tick := time.NewTicker(memoryLook)
	defer tick.Stop()
	for range tick.C {
		g.mu.Lock()
		if len(g.runs) == 0 {
			g.looking = false
			g.mu.Unlock()
			return
		}
		from := full()
		for r := range g.runs {
			from = min(from, r.from)
		}
		from = max(from, g.quiet)
		most := max(uint64(processLimit()/8*9), g.quiet)
		g.mu.Unlock()
		if live, all := heap(); live > from || all > most {
			g.settle(from)
		}
	}
}

// settle finds out what to do about more than from being in use.
func (g *guard) settle(from uint64) {
	g.mu.Lock()
	hold := make(chan struct{})
	g.hold = hold
	g.mu.Unlock()
	g.weigh.Store(true)
	defer func() {
		g.weigh.Store(false)
		g.mu.Lock()
		g.hold = nil
		for r := range g.runs {
			r.waiting = false
		}
		g.mu.Unlock()
		close(hold)
	}()
	late := time.After(memoryWait)
	for waiting := true; waiting && !g.allSaid(); {
		select {
		case <-g.said:
		case <-time.After(memoryLook): // one may have ended instead
		case <-late:
			waiting = false
		}
	}
	live := collected()
	if live > from {
		g.free(int64(live - from/4*3))
		live = collected()
	}
	for r := g.heaviest(live); r != nil; r = g.heaviest(live) {
		r.over.Store(true)
		r.stop()
		close(r.free)
		select {
		case <-r.ended:
		case <-time.After(time.Second):
		}
		live = collected()
	}
	g.mu.Lock()
	if g.quiet = 0; live > from {
		g.quiet = live + memoryGrowth/4
	}
	g.mu.Unlock()
}

func (g *guard) allSaid() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	for r := range g.runs {
		if !r.waiting {
			return false
		}
	}
	return true
}

// heaviest is the run to stop with live in use, nil for none.
func (g *guard) heaviest(live uint64) (most *watched) {
	g.mu.Lock()
	defer g.mu.Unlock()
	for r := range g.runs {
		least := int64(memoryGrowth)
		if live > full() {
			least = memoryLittle
		}
		if !r.over.Load() && live > r.from && r.weight >= least && (most == nil || r.weight > most.weight) {
			most = r
		}
	}
	return most
}

// collected is what is in use once the garbage is gone.
func collected() uint64 {
	runtime.GC()
	live, _ := heap()
	return live
}

// heap is what the collector last found in use, and all there is with what
// is no longer used.
func heap() (live, all uint64) {
	s := []metrics.Sample{{Name: "/gc/heap/live:bytes"}, {Name: "/memory/classes/heap/objects:bytes"}}
	metrics.Read(s)
	return s[0].Value.Uint64(), s[1].Value.Uint64()
}

func internalError(kind string, r any) *ScriptError {
	log.Printf("indicators: panic in %s: %v\n%s", kind, r, debug.Stack())
	if kind == "run" {
		kind = "runtime"
	}
	return &ScriptError{Kind: kind, Message: "internal error of the script engine", Zh: "脚本引擎内部出错"}
}
