package indicators

import (
	"container/list"
	"maps"
	"sync"
	"time"

	"candle/pine"

	"chartwick/internal/provider"
)

// A runCacheKey tells runs apart that a machine cannot go on from one to the
// other. Which bars they are of is not all in it: a machine takes the next
// bar of the same row in its stride.
type runCacheKey struct {
	scriptHash string
	inputsHash string
	symbol     string
	interval   string
	theme      string
	limit      int
	from       int64
	replay     bool
	alert      bool // for alerts, of a script that asks whether a bar is live
}

type runCacheEntry struct {
	key   runCacheKey
	elem  *list.Element
	bytes int64 // under Engine.cacheMu

	mu         sync.Mutex
	machine    *pine.Machine
	barCount   int
	firstT     int64
	lastBar    provider.Bar
	lastClosed bool
	visible    [2]int64 // of a script that reads it
	sourceRevs []int64  // of the results its source inputs are from
	end        int64    // up to when the script could ask for bars
	result     *RunResult
	lower      *LowerBars // what machine works with
	banks      []string   // and whose figures
	flat       []flatSeries
	prev       *RunResult // the one before, for what changed since
}

func (e *Engine) getOrCreateEntry(key runCacheKey) *runCacheEntry {
	e.cacheMu.Lock()
	defer e.cacheMu.Unlock()
	if ent, ok := e.entries[key]; ok {
		e.lru.MoveToFront(ent.elem)
		return ent
	}
	ent := &runCacheEntry{key: key}
	ent.elem = e.lru.PushFront(ent)
	e.entries[key] = ent
	return ent
}

// resized notes what ent takes now, with its lock held, and lets go of the
// runs longest unused where all of them take too much.
func (e *Engine) resized(ent *runCacheEntry) {
	size := resultBytes(ent.result) + resultBytes(ent.prev)
	if ent.machine != nil {
		size += ent.machine.Bytes()
	}
	e.cacheMu.Lock()
	defer e.cacheMu.Unlock()
	if e.entries[ent.key] != ent { // evicted meanwhile
		return
	}
	e.usedBytes += size - ent.bytes
	ent.bytes = size
	most := e.maxCacheBytes
	if live, _ := heap(); live > roomy() { // the next runs need the room more
		most /= 2
	}
	for e.lru.Len() > 1 && (e.lru.Len() > e.maxCache || e.usedBytes > most) && e.lru.Back() != ent.elem {
		e.evictOldest()
	}
}

// refuse remembers that a run of key took too much memory.
func (e *Engine) refuse(key runCacheKey) {
	e.cacheMu.Lock()
	defer e.cacheMu.Unlock()
	maps.DeleteFunc(e.refused, func(_ runCacheKey, at time.Time) bool { return time.Since(at) > refusedFor })
	e.refused[key] = time.Now()
}

func (e *Engine) refusedLately(key runCacheKey) bool {
	e.cacheMu.Lock()
	defer e.cacheMu.Unlock()
	at, ok := e.refused[key]
	return ok && time.Since(at) < refusedFor
}

// evictOldest lets go of the run longest unused, with cacheMu held.
func (e *Engine) evictOldest() (bytes int64) {
	ev := e.lru.Remove(e.lru.Back()).(*runCacheEntry)
	delete(e.entries, ev.key)
	e.usedBytes -= ev.bytes
	return ev.bytes
}

// letGo lets go of kept runs of about as many bytes, those longest unused.
func (e *Engine) letGo(bytes int64) {
	e.cacheMu.Lock()
	defer e.cacheMu.Unlock()
	for bytes > 0 && e.lru.Len() > 0 {
		bytes -= e.evictOldest()
	}
}

// CacheBytes is about what the kept runs take.
func (e *Engine) CacheBytes() int64 {
	e.cacheMu.Lock()
	defer e.cacheMu.Unlock()
	return e.usedBytes
}

func resultBytes(r *RunResult) int64 {
	if r == nil {
		return 0
	}
	n := 1024 + 8*int64(len(r.T)) + r.texts + inputTexts(r.Inputs)
	series := func(fs FloatSeries, colors ...ColorSeries) {
		n += int64(8 * len(fs))
		for _, c := range colors {
			n += int64(16 * len(c)) // the texts are shared between bars
		}
	}
	for _, p := range r.Plots {
		series(p.Values, p.Colors)
	}
	for _, f := range r.Fills {
		series(f.TopValues, f.Colors, f.TopColors, f.BottomColors)
		series(f.BottomValues)
	}
	for _, c := range r.Candles {
		series(c.O, c.Colors, c.WickColors, c.BorderColors)
		n += int64(8 * 3 * len(c.O))
	}
	for _, s := range r.Shapes {
		n += int64(56 * len(s.Points))
	}
	for _, set := range [][]ColorRuns{r.BgColors, r.BarColors} {
		for _, b := range set {
			n += int64(32 * len(b.Runs))
		}
	}
	n += int64(80 * len(r.Logs))
	n += int64(128*(len(r.Lines)+len(r.Labels)+len(r.Boxes)) + 256*len(r.LineFills))
	for _, t := range r.Tables {
		n += int64(144 * len(t.Cells))
	}
	for i := range r.Tiles {
		n += r.Tiles[i].bytes()
	}
	for _, p := range r.Polylines {
		n += int64(32 * len(p.Points))
	}
	if r.Strategy != nil {
		n += int64(160*len(r.Strategy.Orders) + 8*len(r.Strategy.src.r.EquityCurve))
	}
	return n
}
