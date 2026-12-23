package indicators

import (
	"context"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

type fakeProvider struct {
	bars []provider.Bar
}

func (f *fakeProvider) Klines(_ context.Context, _, _ string, end int64, limit int) ([]provider.Bar, error) {
	n := len(f.bars)
	for end > 0 && n > 0 && f.bars[n-1].T > end {
		n--
	}
	if limit <= 0 {
		limit = n
	}
	return append([]provider.Bar(nil), f.bars[max(n-limit, 0):n]...), nil
}

func (f *fakeProvider) Stream(ctx context.Context, _, _ string, _ func(provider.Bar, bool, int64)) error {
	<-ctx.Done()
	return ctx.Err()
}

func (f *fakeProvider) Watch(ctx context.Context, _ []string, _ func(provider.Ticker)) error {
	<-ctx.Done()
	return ctx.Err()
}

func (f *fakeProvider) Search(_ context.Context, _ provider.SearchQuery) ([]provider.SearchResult, error) {
	return nil, nil
}
func (f *fakeProvider) Group(_ string) string { return "fake" }
func (f *fakeProvider) Zone(_ string) string  { return "UTC" }

func newTestEngine(t *testing.T, barList []provider.Bar, timeout time.Duration) *Engine {
	t.Helper()
	prov := &fakeProvider{bars: barList}
	store, err := bars.NewStore(prov, bars.Config{})
	if err != nil {
		t.Fatalf("bars.NewStore: %v", err)
	}
	mapper, _ := provider.LoadMapper("")
	scripts, err := OpenScriptStore(t.TempDir())
	if err != nil {
		t.Fatalf("OpenScriptStore: %v", err)
	}
	repoRoot := filepath.Clean(filepath.Join("..", "..", ".."))
	return NewEngine(store, mapper, scripts, Config{
		UpstreamFS: os.DirFS(filepath.Join(repoRoot, "upstream", "work", "indicators")),
		RunTimeout: timeout,
	})
}

func makeOscillatingBars(n int, startMs, stepMs int64) []provider.Bar {
	out := make([]provider.Bar, n)
	price := 100.0
	for i := range n {
		// Deterministic wave with occasional sharp excursions for scripts that wait for them.
		delta := math.Sin(float64(i)*0.22)*2.4 + math.Cos(float64(i)*0.07)*1.2
		if i%35 == 15 {
			delta += 9.5
		} else if i%35 == 16 {
			delta -= 10.0
		} else if i%35 == 30 {
			delta -= 9.5
		} else if i%35 == 31 {
			delta += 10.0
		}
		o := price
		c := math.Max(10, o+delta)
		h := math.Max(o, c) + 1.1 + float64(i%4)*0.3
		l := math.Max(1, math.Min(o, c)-1.1-float64((i+2)%4)*0.3)
		out[i] = provider.Bar{
			T: startMs + int64(i)*stepMs,
			O: o, H: h, L: l, C: c,
			V: 1000 + float64((i%7)*250),
		}
		price = c
	}
	return out
}

func TestCacheHitIncrementalTailAndDelta(t *testing.T) {
	start := time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli()
	barList := makeOscillatingBars(80, start, 3_600_000)
	eng := newTestEngine(t, barList, DefaultRunTimeout)

	req := RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1h", ID: "lib:ema", Inputs: map[string]any{"Length": 12}}

	// Cold run
	r1, serr, err := eng.RunOnBars(context.Background(), "BITSTAMP:BTCUSD", "1h", "1h", barList, req)
	if err != nil || serr != nil {
		t.Fatalf("cold run: err=%v serr=%v", err, serr)
	}
	if r1.Cached {
		t.Fatalf("expected cold run Cached=false")
	}

	// Exact same bars -> cache hit
	r2, serr, err := eng.RunOnBars(context.Background(), "BITSTAMP:BTCUSD", "1h", "1h", barList, req)
	if err != nil || serr != nil {
		t.Fatalf("cached run: err=%v serr=%v", err, serr)
	}
	if !r2.Cached {
		t.Fatalf("expected second run Cached=true")
	}

	// Append 1 new bar -> incremental tail recompute + compact delta
	nextBars := append([]provider.Bar(nil), barList...)
	last := nextBars[len(nextBars)-1]
	nextBars = append(nextBars, provider.Bar{
		T: last.T + 3_600_000,
		O: last.C, H: last.C + 4, L: last.C - 1, C: last.C + 3.5, V: 1500,
	})
	r3, prev, serr, err := eng.runSeries(context.Background(), provider.Series{Symbol: "BITSTAMP:BTCUSD", TF: "1h", Interval: "1h"}, nextBars, withMaxLimit(req))
	if err != nil || serr != nil {
		t.Fatalf("tail run: err=%v serr=%v", err, serr)
	}
	if r3.Cached {
		t.Fatalf("expected tail run Cached=false")
	}
	lu := BuildLiveUpdate("inst-1", prev, r3)
	if lu == nil || !lu.Delta || len(lu.T) != 2 {
		t.Fatalf("expected compact 2-bar tail delta, got delta=%v len=%d", lu.Delta, len(lu.T))
	}

	// Verify tail run matches a completely cold engine run on nextBars.
	coldEng := newTestEngine(t, nextBars, DefaultRunTimeout)
	rCold, serr, err := coldEng.RunOnBars(context.Background(), "BITSTAMP:BTCUSD", "1h", "1h", nextBars, req)
	if err != nil || serr != nil {
		t.Fatalf("cold parity run: err=%v serr=%v", err, serr)
	}
	for i := range nextBars {
		if !sameFloat(r3.Plots[0].Values[i], rCold.Plots[0].Values[i]) {
			t.Fatalf("bar %d mismatch: tail=%v cold=%v", i, r3.Plots[0].Values[i], rCold.Plots[0].Values[i])
		}
	}
}

// A source may correct a bar once the next has begun, and the newest may stay
// as it is meanwhile: what was kept of the script is of other bars then.
func TestACorrectedBarIsRunAgain(t *testing.T) {
	list := makeOscillatingBars(80, time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli(), 3_600_000)
	eng := newTestEngine(t, list, DefaultRunTimeout)
	run := func() *RunResult {
		t.Helper()
		res, serr, err := eng.RunOnBars(context.Background(), "BITSTAMP:BTCUSD", "1h", "1h", slices.Clone(list), RunRequest{Source: "//@version=6\nindicator(\"X\")\nplot(close[1])\n"})
		if err != nil || serr != nil {
			t.Fatal(err, serr)
		}
		return res
	}
	for _, back := range []int{1, 2, 40} {
		run()
		at := len(list) - 1 - back
		list[at].C += 0.5
		if res := run(); res.Cached || !sameFloat(res.Plots[0].Values[at+1], list[at].C) {
			t.Errorf("%d before the newest: %v, want %v (kept: %v)", back, res.Plots[0].Values[at+1], list[at].C, res.Cached)
		}
		if !run().Cached {
			t.Error("the same bars: run again")
		}
	}
}

func TestInfiniteLoopAndTimeoutLimits(t *testing.T) {
	start := time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli()
	barList := makeOscillatingBars(40, start, 3_600_000)

	// 1. Direct infinite while loop -> caught immediately by candle/pine's loopLimit.
	eng := newTestEngine(t, barList, 2*time.Second)
	infSrc := "//@version=6\nindicator(\"inf\")\nx = 0\nwhile true\n    x += 1\nplot(x)\n"
	_, serr, err := eng.Run(context.Background(), RunRequest{
		Symbol: "BITSTAMP:BTCUSD",
		TF:     "1h",
		Source: infSrc,
	})
	if err != nil {
		t.Fatalf("unexpected transport err: %v", err)
	}
	if serr == nil || serr.Kind != "runtime" {
		t.Fatalf("expected runtime loop-limit error, got %+v", serr)
	}

	// 2. Heavy nested loop exceeding RunTimeout -> returns timeout ScriptError promptly.
	fastTimeoutEng := newTestEngine(t, barList, 15*time.Millisecond)
	nestedSrc := "//@version=6\nindicator(\"slow\")\ns = 0.0\nfor i = 0 to 1500\n    for j = 0 to 1500\n        s += 1\nplot(s)\n"
	t0 := time.Now()
	_, serr, err = fastTimeoutEng.Run(context.Background(), RunRequest{
		Symbol: "BITSTAMP:BTCUSD",
		TF:     "1h",
		Source: nestedSrc,
	})
	elapsed := time.Since(t0)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if serr == nil || serr.Kind != "timeout" {
		t.Fatalf("expected timeout ScriptError, got %+v", serr)
	}
	if elapsed > time.Second {
		t.Fatalf("timeout took too long: %s", elapsed)
	}
}

func TestCompileErrorLineAndColumn(t *testing.T) {
	start := time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli()
	barList := makeOscillatingBars(30, start, 3_600_000)
	eng := newTestEngine(t, barList, DefaultRunTimeout)

	badSrc := "//@version=6\nindicator(\"Bad\")\nx = unknown_ident_xyz + 1\nplot(x)\n"
	_, serr, err := eng.Run(context.Background(), RunRequest{
		Symbol: "BITSTAMP:BTCUSD",
		TF:     "1h",
		Source: badSrc,
	})
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if serr == nil || serr.Kind != "compile" {
		t.Fatalf("expected compile ScriptError, got %+v", serr)
	}
	if serr.Line != 3 || serr.Col != 5 {
		t.Fatalf("expected error at line 3 col 5, got line %d col %d (%s)", serr.Line, serr.Col, serr.Message)
	}
}

func TestScriptStoreCRUDAndPersistence(t *testing.T) {
	dir := t.TempDir()
	st, err := OpenScriptStore(dir)
	if err != nil {
		t.Fatalf("OpenScriptStore: %v", err)
	}

	src1 := "//@version=6\nindicator(\"My SMA\", overlay=true)\nplot(ta.sma(close, 10))\n"
	created, err := st.Create("My SMA", src1)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if created.Pane != "overlay" || created.CompileError != nil {
		t.Fatalf("unexpected created script: %+v", created)
	}

	// Re-open from disk to verify persistence.
	st2, err := OpenScriptStore(dir)
	if err != nil {
		t.Fatalf("re-open ScriptStore: %v", err)
	}
	got, ok := st2.Get(created.ID)
	if !ok || got.Source != src1 {
		t.Fatalf("reloaded script mismatch: ok=%v got=%+v", ok, got)
	}

	src2 := "//@version=6\nindicator(\"My RSI\", overlay=false)\nplot(ta.rsi(close, 14))\n"
	updated, err := st2.Update(created.ID, "My RSI", src2)
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.Pane != "separate" || updated.Name != "My RSI" {
		t.Fatalf("unexpected updated script: %+v", updated)
	}

	if err := st2.Delete(created.ID); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, ok := st2.Get(created.ID); ok {
		t.Fatalf("deleted script still found")
	}
}

func TestNestedLoopCancellationExitsGoroutineAndReleasesSlot(t *testing.T) {
	start := time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli()
	barList := makeOscillatingBars(50, start, 3_600_000)
	prov := &fakeProvider{bars: barList}
	store, err := bars.NewStore(prov, bars.Config{})
	if err != nil {
		t.Fatalf("bars.NewStore: %v", err)
	}
	mapper, _ := provider.LoadMapper("")
	eng := NewEngine(store, mapper, nil, Config{
		RunTimeout:    60 * time.Millisecond,
		MaxConcurrent: 1,
		MaxSteps:      10_000_000_000, // let wall-clock timeout trigger cancellation
	})

	runtime.GC()
	beforeG := runtime.NumGoroutine()

	// Huge nested loop (100k * 100k = 10^10 iterations per bar) would spin forever without cancellation.
	nestedSrc := "//@version=6\nindicator(\"huge_nested\")\ns = 0.0\nfor i = 0 to 100000\n    for j = 0 to 100000\n        s += 1\nplot(s)\n"
	t0 := time.Now()
	_, serr, err := eng.Run(context.Background(), RunRequest{
		Symbol: "BITSTAMP:BTCUSD",
		TF:     "1h",
		Source: nestedSrc,
	})
	elapsed := time.Since(t0)
	if err != nil {
		t.Fatalf("unexpected err: %v", err)
	}
	if serr == nil || serr.Kind != "timeout" {
		t.Fatalf("expected timeout ScriptError, got %+v", serr)
	}
	if elapsed > time.Second {
		t.Fatalf("cancellation took too long: %s", elapsed)
	}

	// Goroutine must have exited and the single concurrency slot must be available again.
	deadline := time.Now().Add(time.Second)
	for runtime.NumGoroutine() > beforeG+1 && time.Now().Before(deadline) {
		runtime.Gosched()
		time.Sleep(10 * time.Millisecond)
	}
	if afterG := runtime.NumGoroutine(); afterG > beforeG+1 {
		t.Fatalf("leaked Pine goroutine: before=%d after=%d", beforeG, afterG)
	}

	// Verify the single concurrency slot is reusable immediately after cancellation.
	res, serr, err := eng.Run(context.Background(), RunRequest{
		Symbol: "BITSTAMP:BTCUSD",
		TF:     "1h",
		Source: "//@version=6\nindicator(\"fast\")\nplot(close)\n",
	})
	if err != nil || serr != nil || res == nil || len(res.T) != len(barList) {
		t.Fatalf("post-cancel run failed: res=%v serr=%v err=%v", res != nil, serr, err)
	}
}

func TestStepAndAllocBudgets(t *testing.T) {
	start := time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli()
	barList := makeOscillatingBars(50, start, 3_600_000)
	prov := &fakeProvider{bars: barList}
	store, _ := bars.NewStore(prov, bars.Config{})
	mapper, _ := provider.LoadMapper("")

	// Step budget enforcement.
	stepEng := NewEngine(store, mapper, nil, Config{
		RunTimeout: 5 * time.Second,
		MaxSteps:   5_000,
	})
	_, serr, err := stepEng.Run(context.Background(), RunRequest{
		Symbol: "BITSTAMP:BTCUSD",
		TF:     "1h",
		Source: "//@version=6\nindicator(\"steps\")\ns = 0.0\nfor i = 0 to 1000\n    for j = 0 to 100\n        s += 1\nplot(s)\n",
	})
	if err != nil || serr == nil || serr.Kind != "runtime" || !strings.Contains(serr.Message, "step limit") {
		t.Fatalf("expected step limit error, got serr=%+v err=%v", serr, err)
	}

	// Array allocation budget enforcement.
	allocEng := NewEngine(store, mapper, nil, Config{
		RunTimeout:    5 * time.Second,
		MaxArrayElems: 2_000,
	})
	_, serr, err = allocEng.Run(context.Background(), RunRequest{
		Symbol: "BITSTAMP:BTCUSD",
		TF:     "1h",
		Source: "//@version=6\nindicator(\"alloc\")\na = array.new_float(500, 1.0)\nplot(array.size(a))\n",
	})
	if err != nil || serr == nil || serr.Kind != "runtime" || !strings.Contains(serr.Message, "memory budget") {
		t.Fatalf("expected memory budget error, got serr=%+v err=%v", serr, err)
	}
}

// withMaxLimit is req as RunOnBars runs it.
func withMaxLimit(req RunRequest) RunRequest {
	req.Limit = DefaultMaxBars
	return req
}
