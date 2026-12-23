package indicators

import (
	"fmt"
	"runtime"
	"runtime/debug"
	"strings"
	"testing"
	"time"

	"candle/pine"
)

// What a script keeps in the texts of its objects is not in its own budget;
// the watch on the process stops it.
func TestMemoryWatch(t *testing.T) {
	defer debug.SetMemoryLimit(debug.SetMemoryLimit(64 << 20))
	src := `//@version=6
indicator("x", overlay = true)
type T
    string e
var a = array.new<T>()
if barstate.isfirst
    for i = 0 to 90000
        array.push(a, T.new(str.repeat(str.tostring(i % 10), 40000)))
plot(1)
`
	e := newTestEngine(t, makeOscillatingBars(200, 1_700_000_000_000, 60_000), 30*time.Second)
	res, serr, err := e.Run(t.Context(), RunRequest{Symbol: "BINANCE:BTCUSDT", TF: "1m", Source: src, Limit: 200})
	if err != nil || serr == nil || res != nil {
		t.Fatalf("res %v, script error %v, err %v", res != nil, serr, err)
	}
	if serr.Message != pine.ErrAllocLimit.Error() {
		t.Errorf("stopped by: %s", serr.Message)
	}
	src = strings.Replace(src, "90000", "20", 1)
	if res, serr, err = e.Run(t.Context(), RunRequest{Symbol: "BINANCE:BTCUSDT", TF: "1m", Source: src, Limit: 200}); res == nil {
		t.Errorf("a small one after it: %v %v", serr, err)
	}
}

// Source that would overflow the stack, which ends the process, is an error
// of the script: when run, and when stored and read again at the next start.
func TestDeepSourceIsAnError(t *testing.T) {
	e := newTestEngine(t, makeOscillatingBars(200, 1_700_000_000_000, 60_000), 3*time.Second)
	src := "//@version=6\nindicator(\"x\")\nplot(" + strings.Repeat("(", 250_000)
	if _, _, serr := e.Compile(src); serr == nil || serr.Kind != "compile" {
		t.Errorf("Compile: %v", serr)
	}
	store := &ScriptStore{scripts: map[string]*UserScript{}}
	if us := store.build(&UserScript{ID: "user:x", Name: "x", Source: src}); us.CompileError == nil {
		t.Error("stored without an error")
	}
}

// The texts a kept run holds are not in what the cache counts. Scripts that
// each stay below the limit must not fill the memory together.
func TestKeptTextsLeaveTheCache(t *testing.T) {
	defer debug.SetMemoryLimit(debug.SetMemoryLimit(128 << 20))
	e := newTestEngine(t, makeOscillatingBars(200, 1_700_000_000_000, 60_000), 30*time.Second)
	run := func(n int) {
		src := fmt.Sprintf(`//@version=6
indicator("x", overlay = true)
type T
    string e
var a = array.new<T>()
if barstate.isfirst
    for i = 0 to 500
        array.push(a, T.new(str.repeat(str.tostring(i %% 10), 40000)))
plot(%d)
`, n)
		if _, serr, err := e.Run(t.Context(), RunRequest{Symbol: "BINANCE:BTCUSDT", TF: "1m", Source: src, Limit: 200}); serr != nil || err != nil {
			t.Fatalf("script %d: %v %v", n, serr, err)
		}
	}
	for n := range 15 {
		run(n)
		runtime.GC()
	}
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	if m.HeapAlloc > 160<<20 {
		t.Errorf("%d MB are kept, %d MB are counted", m.HeapAlloc>>20, e.CacheBytes()>>20)
	}
	e.cacheMu.Lock()
	defer e.cacheMu.Unlock()
	if len(e.entries) != e.lru.Len() || e.lru.Len() < 2 {
		t.Errorf("%d entries, %d in the list", len(e.entries), e.lru.Len())
	}
}
