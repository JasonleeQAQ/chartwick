package indicators

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"chartwick/internal/bars"
	"chartwick/internal/extras"
	"chartwick/internal/provider"
)

func engineWith(t *testing.T, files map[string]string) (*Engine, *extras.Folder) {
	t.Helper()
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "indicators"), 0o700); err != nil {
		t.Fatal(err)
	}
	for name, text := range files {
		if err := os.WriteFile(filepath.Join(dir, "indicators", name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	f, err := extras.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	store, err := bars.NewStore(&fakeProvider{bars: makeOscillatingBars(300, 1_700_000_000_000, 86_400_000)}, bars.Config{})
	if err != nil {
		t.Fatal(err)
	}
	mapper, _ := provider.LoadMapper("")
	scripts, err := OpenScriptStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return NewEngine(store, mapper, scripts, Config{Extras: f}), f
}

func TestExtraScripts(t *testing.T) {
	plain := "//@version=6\nindicator('Mine', 'M', overlay = true)\nlength = input.int(5, 'Length')\nplot(ta.sma(close, length))"
	e, f := engineWith(t, map[string]string{
		"my-trend.pine": plain, "B.2_x.PINE": "\ufeff" + strings.ReplaceAll(plain, "\n", "\r\n"), "no-title.pine": "//@version=6\nindicator('')\nplot(close)",
		"test.pine":   "//@version=6\nstrategy('S')\nif close > open\n    strategy.entry('L', strategy.long)",
		"broken.pine": "//@version=6\nindicator('X')\nplot(nothing)", "lib.pine": "//@version=6\nlibrary('L')\nexport f(float x) => x",
		"old.pine": "//@version=6\n// @unlisted\nindicator('Old', 'O')\nplot(close)", "late.pine": "//@version=6\nindicator('Late')\n//@unlisted\nplot(close)",
		"old-broken.pine": "//@unlisted\n//@version=6\nindicator('Y')\nplot(nothing)",
		"a b.pine":        plain, "é.pine": plain, "empty.pine": " \n", "bytes.pine": "indicator('\xff')", "large.pine": plain + strings.Repeat(" ", MaxSourceBytes), "notes.txt": "x",
	})
	left := func(name string) string {
		for _, p := range f.Problems() {
			if strings.HasPrefix(p, "indicators/"+name+": ") {
				return p
			}
		}
		return ""
	}
	for _, name := range []string{"a b.pine", "é.pine", "empty.pine", "bytes.pine", "large.pine"} {
		if left(name) == "" {
			t.Errorf("%s is not named", name)
		}
	}
	if len(f.Problems()) != 5 {
		t.Errorf("before anything is compiled: %q", f.Problems())
	}
	e.Prepare()
	if len(f.Problems()) != 8 || !strings.Contains(left("broken.pine"), "line 3") || left("lib.pine") == "" || left("no-title.pine") == "" {
		t.Errorf("after it: %q", f.Problems())
	}
	listed := map[string]IndicatorInfo{}
	for _, info := range e.ListIndicators("") {
		if strings.HasPrefix(info.ID, "extra:") {
			listed[info.ID] = info
		}
	}
	if len(listed) != 7 {
		t.Errorf("%d in the list", len(listed))
	}
	for id, want := range map[string]IndicatorInfo{
		"extra:my-trend": {Name: "Mine", Short: "M", Pane: "overlay", Scan: true},
		"extra:B.2_x":    {Name: "Mine", Short: "M", Pane: "overlay", Scan: true},
		"extra:no-title": {Name: "no-title", Short: "no-title", Pane: "overlay", Error: "x"},
		"extra:test":     {Name: "S", Short: "S", Pane: "separate"},
		"extra:late":     {Name: "Late", Short: "Late", Pane: "separate", Scan: true},
		"extra:broken":   {Name: "broken", Short: "broken", Pane: "overlay", Error: "x"},
		"extra:lib":      {Name: "lib", Short: "lib", Pane: "overlay", Error: "x"},
	} {
		got := listed[id]
		if got.Name != want.Name || got.Short != want.Short || got.Pane != want.Pane || got.Scan != want.Scan || got.Kind != "extra" || got.Category != "Extra Scripts" || (got.Error != "") != (want.Error != "") || got.Inputs == nil {
			t.Errorf("%s: %+v", id, got)
		}
	}
	if n := len(e.ListIndicators("my-trend")); n != 1 {
		t.Errorf("searched for by its file: %d", n)
	}
}

// One that is not listed is nowhere offered, but whoever has it keeps it.
func TestUnlistedScript(t *testing.T) {
	e, f := engineWith(t, map[string]string{
		"old.pine":    "//@version=6\n\n//@unlisted\nindicator('Old range', 'Old')\nlength = input.int(5, 'Bars')\nplot(ta.highest(high, length))",
		"broken.pine": "//@unlisted\n//@version=6\nindicator('Y')\nplot(nothing)",
	})
	e.Prepare()
	for _, q := range []string{"", "old", "extra:old"} {
		if slices.ContainsFunc(e.ListIndicators(q), func(i IndicatorInfo) bool { return i.Kind == "extra" }) {
			t.Errorf("listed for %q", q)
		}
	}
	if len(f.Problems()) != 0 {
		t.Errorf("compiled before it was wanted: %q", f.Problems())
	}
	res, serr, err := e.Run(t.Context(), RunRequest{Symbol: "US:SPY", TF: "1D", ID: "extra:old", Inputs: map[string]any{"length": 9}})
	if err != nil || serr != nil {
		t.Fatal(serr, err)
	}
	if res.ID != "extra:old" || res.Title != "Old range" || res.Short != "Old" || len(res.Plots) != 1 || len(res.Inputs) != 1 || res.Inputs[0].Title != "Bars" {
		t.Errorf("%s %s %s %+v", res.ID, res.Title, res.Short, res.Inputs)
	}
	if name, source, ok := e.GetSource("extra:old"); !ok || name != "Old range" || !strings.Contains(source, "@unlisted") {
		t.Errorf("source: %q %v", name, ok)
	}
	if _, serr, _ := e.Run(t.Context(), RunRequest{Symbol: "US:SPY", TF: "1D", ID: "extra:broken"}); serr == nil || serr.Line != 4 {
		t.Errorf("a broken one: %+v", serr)
	}
	if len(f.Problems()) != 1 {
		t.Errorf("not named once it is used: %q", f.Problems())
	}
	if _, _, err := e.Run(t.Context(), RunRequest{Symbol: "US:SPY", TF: "1D", ID: "extra:none"}); err == nil {
		t.Error("one that is not there runs")
	}
}

func TestExtraScriptsHaveLimits(t *testing.T) {
	files := map[string]string{}
	for i := range MaxExtraScripts + 1 {
		files[fmt.Sprintf("s%03d.pine", i)] = "//@unlisted\nindicator('a')" + strings.Repeat(" ", 30_000)
	}
	e, f := engineWith(t, files)
	if n := maxExtraSources / (30_000 + 27); len(e.extras) > n || len(e.extras) < n-1 {
		t.Errorf("%d scripts are taken", len(e.extras))
	}
	if p := f.Problems(); len(p) == 0 || !strings.HasPrefix(p[0], "indicators: ") {
		t.Errorf("%q", p)
	}
}

// What reading a compiled script trips over must not end the program, as it is
// done just after each start.
func TestAnExtraScriptThatBreaksItsReader(t *testing.T) {
	e, _ := engineWith(t, map[string]string{"a.pine": "//@version=6\nindicator('Mine')\nplot(close)"})
	x := e.extra("extra:a")
	if err := x.fill(nil); err == nil || x.entry.works || x.entry.info.Scan {
		t.Errorf("%v %+v", err, x.entry)
	}
	if got := x.ready(e.scripts); !got.works || got.info.Name != "Mine" {
		t.Errorf("%+v", got)
	}
}
