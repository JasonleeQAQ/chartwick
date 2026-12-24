package indicators

import (
	"cmp"
	"context"
	"math"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"chartwick/internal/indicators/library"
)

// The scripts are compiled at the same time, and one that does not compile is left out.
func TestCatalogKeepsItsOrder(t *testing.T) {
	list := []*catalogEntry{{source: "indicator('A')\nplot(close)"}, {source: "plot("}, {info: IndicatorInfo{Name: "Mine", Scan: true}, source: "indicator('C', 'c', overlay = true)\nplot(close)"}}
	compileAll(list)
	if a, b, c := list[0], list[1], list[2]; !a.works || b.works || !c.works || a.info.Name != "A" || a.info.Pane != "separate" || c.info.Name != "Mine" || c.info.Short != "c" || c.info.Pane != "overlay" || !c.info.Scan {
		t.Errorf("%+v %+v %+v", *a, *b, *c)
	}
	var want, got []string
	for _, e := range ofLibrary(nil) {
		want = append(want, e.info.ID)
	}
	for _, e := range loadCatalog(nil, nil).list {
		if strings.HasPrefix(e.info.ID, "lib:") {
			got = append(got, e.info.ID)
		}
	}
	if len(got) == 0 || !slices.Equal(got, want) {
		t.Errorf("%v\nwant %v", got, want)
	}
}

func TestLibraryInCatalog(t *testing.T) {
	eng := newTestEngine(t, makeOscillatingBars(300, 1_700_000_000_000, 86_400_000), 10*time.Second)
	listed, names := map[string]IndicatorInfo{}, map[string]string{}
	for _, info := range eng.ListIndicators("") {
		if _, twice := listed[info.ID]; twice {
			t.Errorf("%s is listed twice", info.ID)
		}
		listed[info.ID] = info
		if other := names[info.Name]; other != "" {
			t.Errorf("%s and %s are both called %q", other, info.ID, info.Name)
		}
		names[info.Name] = info.ID
	}
	for _, e := range library.All() {
		info, ok := listed["lib:"+e.ID]
		if served := !slices.ContainsFunc(e.Needs, func(n string) bool { return !slices.Contains(engineHas(Config{}), n) }); ok != served {
			t.Errorf("lib:%s needs %v, listed %v", e.ID, e.Needs, ok)
		}
		if ok && (info.LibraryMeta == nil || info.NameZH == "" || info.Desc == "" || info.Category == "") {
			t.Errorf("lib:%s: incomplete entry %+v", e.ID, info)
		}
	}
	for _, id := range []string{"upstream:smc", "upstream:chan"} {
		if _, ok := listed[id]; !ok {
			t.Errorf("%s is not in the list", id)
		}
	}
	for q, id := range map[string]string{"布林": "lib:bollinger", "金叉": "lib:macd", "吞没": "lib:pattern_engulfing_bull", "supertrend strategy": "lib:strat_supertrend"} {
		found := false
		for _, info := range eng.ListIndicators(q) {
			found = found || info.ID == id
		}
		if !found {
			t.Errorf("searching %q does not find %s", q, id)
		}
	}
}

// Every script has to finish on the longest series within its time limit. A
// busy machine stretches the time on the clock, so the limit is held against
// the processor time that was really used.
func TestLibraryAtFullLength(t *testing.T) {
	if testing.Short() {
		t.Skip("runs every script on the longest series")
	}
	eng := newTestEngine(t, makeOscillatingBars(DefaultMaxBars, 1_600_000_000_000, 3_600_000), 40*DefaultRunTimeout)
	type run struct {
		id        string
		cpu, wall time.Duration
	}
	var runs []run
	for _, info := range eng.ListIndicators("") {
		at, cpu := time.Now(), cpuTime(t)
		res, serr, err := eng.Run(context.Background(), RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1h", ID: info.ID, Limit: DefaultMaxBars})
		r := run{info.ID, cpuTime(t) - cpu, time.Since(at)}
		if serr != nil || err != nil {
			t.Errorf("%s after %v: %v %v", r.id, r.wall, serr, err)
			continue
		}
		if len(res.T) != DefaultMaxBars {
			t.Errorf("%s ran on %d bars", r.id, len(res.T))
		}
		if r.cpu > 2*DefaultRunTimeout {
			t.Errorf("%s used %v of processor time, on the clock %v", r.id, r.cpu, r.wall)
		}
		runs = append(runs, r)
	}
	slices.SortFunc(runs, func(a, b run) int { return cmp.Compare(b.cpu, a.cpu) })
	for _, r := range runs[:min(12, len(runs))] {
		t.Logf("%s: processor %v, clock %v, on %d bars", r.id, r.cpu, r.wall, DefaultMaxBars)
	}
}

func cpuTime(t *testing.T) time.Duration {
	t.Helper()
	var u syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &u); err != nil {
		t.Fatal(err)
	}
	return time.Duration(u.Utime.Nano() + u.Stime.Nano())
}

// An indicator whose first value comes after more bars than a chart begins
// with runs on more of them, so that it is there at once.
func TestBarsBeforeTheChart(t *testing.T) {
	e := newTestEngine(t, makeOscillatingBars(2000, 1_700_000_000_000, 60_000), DefaultRunTimeout)
	for id, want := range map[string]int{"lib:special_k": 1500, "lib:sma": 500} {
		res, serr, err := e.Run(t.Context(), RunRequest{Symbol: "BINANCE:BTCUSDT", TF: "1m", ID: id, Limit: 500})
		if res == nil {
			t.Fatal(id, serr, err)
		}
		values := res.Plots[0].Values
		if len(res.T) != want || math.IsNaN(values[len(values)-1]) || id == "lib:special_k" && math.IsNaN(values[len(values)-500]) {
			t.Errorf("%s: %d bars, want %d, last value %v", id, len(res.T), want, values[len(values)-1])
		}
	}
}
