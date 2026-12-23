package indicators

import (
	"fmt"
	"runtime"
	"runtime/debug"
	"strings"
	"sync"
	"testing"
	"time"

	"candle/pine"

	"chartwick/internal/provider"
)

func inUse() int64 {
	runtime.GC()
	runtime.GC()
	var s runtime.MemStats
	runtime.ReadMemStats(&s)
	return int64(s.HeapAlloc)
}

const longTexts = "long(int i) => str.repeat(str.tostring(i % 10), 20000) + str.tostring(i)\n"

// What the kept runs take is what the cache goes by, wherever it is.
func TestKeptRunsAreCounted(t *testing.T) {
	each := func(n int, body string) string {
		return fmt.Sprintf("if barstate.isfirst\n    for i = 0 to %d\n        %s\n", n, body)
	}
	e := newTestEngine(t, makeOscillatingBars(500, 1_700_000_000_000, 60_000), 30*time.Second)
	for name, src := range map[string]string{
		"objects": "indicator(\"x\")\n" + longTexts + "type T\n    string e\nvar a = array.new<T>()\n" + each(400, "a.push(T.new(long(i + K)))"),
		"map":     "indicator(\"x\")\n" + longTexts + "var a = map.new<string, string>()\n" + each(150, "a.put(long(i + K), long(i + K + 1000))"),
		"labels":  "indicator(\"x\", max_labels_count = 500)\n" + longTexts + each(400, "label.new(bar_index, i, long(i + K), tooltip = long(i + K + 1000))"),
		"table":   "indicator(\"x\")\n" + longTexts + "var a = table.new(position.top_right, 20, 20)\n" + each(399, "a.cell(i % 20, int(i / 20), long(i + K))"),
		"logs":    "indicator(\"x\")\n" + longTexts + "log.info(long(bar_index + K))\n",
		"alerts":  "indicator(\"x\")\n" + longTexts + "alert(long(bar_index + K), alert.freq_all)\n",
		"trades": "strategy(\"x\")\n" + longTexts +
			"if bar_index % 2 == 0\n    strategy.entry(long(bar_index + K), strategy.long, comment = long(bar_index + K + 1000))\nelse\n    strategy.close_all(comment = long(bar_index + K + 2000))\n",
		"plots": "indicator(\"x\")\n" + strings.Repeat("plot(close + K)\n", 60),
	} {
		e.letGo(1 << 40)
		before := inUse()
		for k := range 6 {
			res, serr, err := e.Run(t.Context(), RunRequest{Symbol: "BINANCE:BTCUSDT", TF: "1m", Limit: 500,
				Source: "//@version=6\n" + strings.ReplaceAll(src, "K", fmt.Sprint(10_000*k)) + "plot(close)\n"})
			if res == nil {
				t.Fatalf("%s: %v %v", name, serr, err)
			}
		}
		kept := inUse() - before
		if says := e.CacheBytes(); float64(says) < 0.9*float64(kept) {
			t.Errorf("%s: %d bytes are kept, counted as %d", name, kept, says)
		}
	}
}

// The run that takes the memory is stopped, not those beside it.
func TestGuardStopsTheOneThatTakesIt(t *testing.T) {
	defer debug.SetMemoryLimit(debug.SetMemoryLimit(256 << 20))
	e := newTestEngine(t, makeOscillatingBars(500, 1_700_000_000_000, 60_000), 30*time.Second)
	run := func(src string) (*RunResult, *ScriptError) {
		res, serr, err := e.Run(t.Context(), RunRequest{Symbol: "BINANCE:BTCUSDT", TF: "1m", Source: "//@version=6\nindicator(\"x\")\n" + src, Limit: 500})
		if err != nil {
			t.Error(err)
		}
		return res, serr
	}
	greedy := "type T\n    string e\nvar a = array.new<T>()\nif barstate.islast\n    for i = 0 to 90000\n        a.push(T.new(str.repeat(str.tostring(i %% 10), 40000)))\nplot(%d)\n"
	busy := "x = %d.0\nfor i = 1 to 8000\n    x += math.sin(i)\nplot(x)\n"
	for round := range 4 {
		var all sync.WaitGroup
		for k := range 2 { // one place is kept for alerts, so a greedy one runs beside these
			all.Go(func() {
				if res, serr := run(fmt.Sprintf(busy, 10*round+k)); res == nil {
					t.Errorf("round %d: stopped beside the greedy one: %v", round, serr)
				}
			})
		}
		all.Go(func() {
			if res, serr := run(fmt.Sprintf(greedy, round)); res != nil || serr == nil || serr.Message != pine.ErrAllocLimit.Error() {
				t.Errorf("round %d: the greedy one: %v", round, serr)
			}
		})
		all.Wait()
	}
}

// Short runs one after the other have one goroutine that looks after them.
func TestGuardLooksOnce(t *testing.T) {
	g := newGuard(func(int64) {})
	time.Sleep(3 * memoryLook) // for those of other tests to end
	before := runtime.NumGoroutine()
	for range 2000 {
		g.watch(roomy(), func() {}).end()
	}
	if n := runtime.NumGoroutine() - before; n > 1 {
		t.Errorf("%d goroutines", n)
	}
	for end := time.Now().Add(5 * time.Second); runtime.NumGoroutine() > before; time.Sleep(memoryLook) {
		if time.Now().After(end) {
			t.Fatal("it goes on without runs")
		}
	}
	r := g.watch(roomy(), func() {})
	defer r.end()
	for end := time.Now().Add(5 * time.Second); ; time.Sleep(memoryLook) { // the first look comes only after one
		if n := runtime.NumGoroutine() - before; n == 1 {
			break
		} else if n > 1 || time.Now().After(end) {
			t.Fatalf("%d goroutines for a run after a pause", n)
		}
	}
}

// Of several that keep much the one with the most is stopped; one that keeps
// little only where nothing else is left, and next to nothing never.
func TestGuardPicksTheHeaviest(t *testing.T) {
	defer debug.SetMemoryLimit(debug.SetMemoryLimit(512 << 20))
	const mb = 1 << 20
	for _, c := range []struct {
		live    uint64
		weights []int64
		want    int // the index of the one stopped, -1 for none
	}{
		{300 * mb, []int64{400 * mb, 100 * mb}, -1},
		{330 * mb, []int64{100 * mb, 150 * mb, 120 * mb}, 1},
		{330 * mb, []int64{90 * mb, 50 * mb}, -1},
		{460 * mb, []int64{50 * mb, 90 * mb, 7 * mb}, 1},
		{460 * mb, []int64{7 * mb, 1 * mb}, -1},
	} {
		g := newGuard(func(int64) {})
		runs := make([]*watched, len(c.weights))
		for i, w := range c.weights {
			runs[i] = &watched{g: g, from: roomy(), weight: w}
			g.runs[runs[i]] = struct{}{}
		}
		got := g.heaviest(c.live)
		if c.want < 0 && got != nil || c.want >= 0 && got != runs[c.want] {
			t.Errorf("%d MB in use, runs of %v: stopped %+v", c.live/mb, c.weights, got)
		}
	}
}

// A run that has room once the kept ones are gone is not stopped.
func TestKeptRunsMakeRoom(t *testing.T) {
	defer debug.SetMemoryLimit(debug.SetMemoryLimit(256 << 20))
	e := newTestEngine(t, makeOscillatingBars(300, 1_700_000_000_000, 60_000), 30*time.Second)
	run := func(k, texts int) {
		t.Helper()
		src := fmt.Sprintf("//@version=6\nindicator(\"x\")\ntype T\n    string e\nvar a = array.new<T>()\nif barstate.isfirst\n    for i = 1 to %d\n        a.push(T.new(str.repeat(str.tostring(i %% 10), 40000)))\nplot(%d)\n", texts, k)
		if res, serr, err := e.Run(t.Context(), RunRequest{Symbol: "BINANCE:BTCUSDT", TF: "1m", Source: src, Limit: 300}); res == nil {
			t.Fatalf("%d texts: %v %v", texts, serr, err)
		}
	}
	for k := range 2 {
		run(k, 1100) // 42 MB each
	}
	if n := e.CacheBytes(); n < 80<<20 {
		t.Fatalf("only %d MB are kept", n>>20)
	}
	run(2, 3000) // 114 MB: too much beside them
}

// A live script refused for its memory is left alone for a while; whoever
// runs it by hand, or with other inputs, has it run at once.
func TestRefusedIsNotTriedWithEveryTick(t *testing.T) {
	defer debug.SetMemoryLimit(debug.SetMemoryLimit(128 << 20))
	list := makeOscillatingBars(300, 1_700_000_000_000, 60_000)
	e := newTestEngine(t, list, 30*time.Second)
	req := RunRequest{Symbol: "BINANCE:BTCUSDT", TF: "1m", Limit: 300,
		Source: "//@version=6\nindicator(\"x\")\nn = input.int(5000)\ntype T\n    string e\nvar a = array.new<T>()\nif barstate.isfirst\n    for i = 1 to n\n        a.push(T.new(str.repeat(str.tostring(i % 10), 40000)))\nplot(close)\n"}
	live := func(req RunRequest) bool {
		res, _, serr, err := e.RunLive(t.Context(), provider.Series{Symbol: req.Symbol, TF: "1m", Interval: "1m"}, list, req)
		if err != nil || res == nil && serr == nil {
			t.Fatal(serr, err)
		}
		return res != nil
	}
	if live(req) {
		t.Fatal("200 MB are allowed")
	}
	debug.SetMemoryLimit(1 << 30) // now it would be
	if live(req) {
		t.Error("tried again at once")
	}
	other := req
	other.Inputs = map[string]any{"in_0": 10.0}
	if !live(other) {
		t.Error("refused with other inputs")
	}
	if res, serr, err := e.Run(t.Context(), req); res == nil {
		t.Errorf("by hand: %v %v", serr, err)
	}
	for key := range e.refused {
		e.refused[key] = time.Now().Add(-refusedFor)
	}
	if !live(req) {
		t.Error("never tried again")
	}
}

// However many runs there are of what one may keep, one after the other and
// at once, the process stays below its limit.
func TestManyGreedyRuns(t *testing.T) {
	defer debug.SetMemoryLimit(debug.SetMemoryLimit(512 << 20))
	e := newTestEngine(t, makeOscillatingBars(300, 1_700_000_000_000, 60_000), 30*time.Second)
	src := "//@version=6\nindicator(\"x\")\ntype T\n    string e\nvar a = array.new<T>()\nif barstate.isfirst\n    for i = 0 to 2000\n        a.push(T.new(str.repeat(str.tostring(i %% 10), 40000)))\nplot(%d)\n"
	stop := make(chan struct{})
	most := make(chan uint64)
	go func() {
		var top uint64
		for {
			select {
			case <-stop:
				most <- top
				return
			case <-time.After(2 * time.Millisecond):
				_, all := heap()
				top = max(top, all)
			}
		}
	}()
	refused := 0
	var mu sync.Mutex
	one := func(k int) {
		res, serr, err := e.Run(t.Context(), RunRequest{Symbol: "BINANCE:BTCUSDT", TF: "1m", Source: fmt.Sprintf(src, k), Limit: 300})
		if err != nil {
			t.Error(err)
		}
		if res != nil {
			return
		}
		if serr == nil || serr.Message != pine.ErrAllocLimit.Error() {
			t.Errorf("run %d: %v", k, serr)
			return
		}
		mu.Lock()
		refused++
		mu.Unlock()
	}
	for k := range 30 {
		one(k)
	}
	if refused > 0 {
		t.Errorf("%d of 30 that run alone are refused", refused)
	}
	var all sync.WaitGroup
	for k := range 4 {
		all.Go(func() {
			for i := range 6 {
				one(100 + 10*k + i)
			}
		})
	}
	all.Wait()
	close(stop)
	if top := <-most; top > 600<<20 {
		t.Errorf("%d MB at the most", top>>20)
	} else {
		t.Logf("%d MB at the most, %d of 24 refused of those at once", top>>20, refused)
	}
	res, serr, err := e.Run(t.Context(), RunRequest{Symbol: "BINANCE:BTCUSDT", TF: "1m", Source: twoAverages, Limit: 300})
	if res == nil {
		t.Errorf("an ordinary one after them: %v %v", serr, err)
	}
}

// Short scripts can be long once compiled.
func TestCompiledScriptsAreBounded(t *testing.T) {
	e := newTestEngine(t, makeOscillatingBars(50, 1_700_000_000_000, 60_000), 30*time.Second)
	body := "f(a) =>\n    y = a\n" + strings.Repeat("    y := y+a*2-close\n", 200) + "    y\nx = 0.0\n" + strings.Repeat("x := x+f(1)\n", 150)
	before := inUse()
	for k := range 40 {
		if _, _, serr := e.Compile(fmt.Sprintf("//@version=6\nindicator(\"x\")\n%splot(x + %d)\n", body, k)); serr != nil {
			t.Fatal(serr)
		}
	}
	if kept := inUse() - before; kept > maxCompiledCacheBytes*11/10 {
		t.Errorf("40 scripts keep %d MB", kept>>20)
	}
	runtime.KeepAlive(e) // or its cache is gone before it is measured
}
