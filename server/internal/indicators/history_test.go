package indicators

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func lib(name string, factor int) string {
	return fmt.Sprintf("//@version=6\nlibrary(\"%s\")\nexport by(float x) => x * %d\n", name, factor)
}

func openStore(t *testing.T, dir string) *ScriptStore {
	t.Helper()
	st, err := OpenScriptStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	return st
}

func TestScriptHistory(t *testing.T) {
	dir := t.TempDir()
	// A file from before versions.
	old := `{"id":"user:mine-01","name":"Mine","source":"//@version=6\nindicator(\"a\")\nplot(close)\n","updatedAt":1700000000}`
	if err := os.MkdirAll(filepath.Join(dir, "scripts"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "scripts", "mine-01.json"), []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	st := openStore(t, dir)
	us, ok := st.Get("mine-01")
	if !ok || us.Version != 1 || us.Kind != "indicator" || !strings.Contains(us.Source, "plot(close)") {
		t.Fatalf("old script: %+v", us)
	}
	first := us.Source
	if _, err := st.Update("mine-01", "Renamed", first); err != nil {
		t.Fatal(err)
	}
	if us, _ = st.Get("mine-01"); us.Version != 1 || us.Name != "Renamed" {
		t.Fatalf("a new name alone made version %d", us.Version)
	}
	for i := 2; i <= MaxScriptVersions+5; i++ {
		if _, err := st.Update("mine-01", "Renamed", fmt.Sprintf("%s// %d\n", first, i)); err != nil {
			t.Fatal(err)
		}
		if i == 2 { // the old text is there, though it was saved before versions
			if v, err := st.Version("mine-01", 1); err != nil || v.Source != first || v.SavedAt == 0 {
				t.Fatalf("version 1: %+v %v", v, err)
			}
		}
	}
	st = openStore(t, dir)
	list, err := st.History("user:mine-01")
	if err != nil || len(list) != MaxScriptVersions || list[0].Version != MaxScriptVersions+5 || list[len(list)-1].Version != 6 || list[0].Source != "" {
		t.Fatalf("%d versions, %+v, %v", len(list), list[0], err)
	}
	if _, err := st.Version("mine-01", 5); !errors.Is(err, ErrVersionNotFound) {
		t.Errorf("version 5: %v", err)
	}
	back, err := st.Restore("mine-01", 7)
	if err != nil || back.Version != MaxScriptVersions+6 || !strings.HasSuffix(back.Source, "// 7\n") {
		t.Fatalf("restored: %+v %v", back, err)
	}
	if err := st.Delete("mine-01"); err != nil {
		t.Fatal(err)
	}
	if files, _ := filepath.Glob(filepath.Join(dir, "scripts", "history", "mine-01*")); len(files) > 0 {
		t.Errorf("left behind: %v", files)
	}
	if _, err := st.History("mine-01"); !errors.Is(err, ErrScriptNotFound) {
		t.Errorf("history of a deleted script: %v", err)
	}
}

func TestImports(t *testing.T) {
	now := time.Date(2026, 1, 20, 10, 30, 0, 0, time.UTC)
	eng, _ := marketEngine(t, now)
	st := openStore(t, t.TempDir())
	eng.scripts = st
	use := "//@version=6\nindicator(\"x\")\nimport me/Times/%d as t\nplot(t.by(1))\n"
	run := func(src string) (float64, *ScriptError) {
		t.Helper()
		res, serr, err := eng.Run(context.Background(), RunRequest{Symbol: "BTCUSDT", TF: "1h", Source: src, Limit: 20})
		if err != nil {
			t.Fatal(err)
		}
		if serr != nil {
			return 0, serr
		}
		return res.Plots[0].Values[5], nil
	}
	if _, serr := run(fmt.Sprintf(use, 1)); serr == nil || !strings.Contains(serr.Message, "Times") || serr.Line != 3 {
		t.Fatalf("missing library: %+v", serr)
	}
	user, err := st.Create("Uses it", fmt.Sprintf(use, 1))
	if err != nil || user.CompileError == nil {
		t.Fatalf("saved without its library: %+v %v", user, err)
	}
	l, err := st.Create("My library", lib("Times", 2))
	if err != nil || l.Kind != "library" {
		t.Fatalf("%+v %v", l, err)
	}
	if user, _ = st.Get(user.ID); user.CompileError != nil {
		t.Errorf("not compiled again once the library was there: %v", user.CompileError)
	}
	if v, serr := run(fmt.Sprintf(use, 1)); serr != nil || v != 2 {
		t.Errorf("version 1: %v %v", v, serr)
	}
	if _, err := st.Update(l.ID, l.Name, lib("Times", 3)); err != nil {
		t.Fatal(err)
	}
	if v, serr := run(fmt.Sprintf(use, 1)); serr != nil || v != 2 {
		t.Errorf("version 1 after a change: %v %v", v, serr)
	}
	if v, serr := run(fmt.Sprintf(use, 2)); serr != nil || v != 3 {
		t.Errorf("version 2: %v %v", v, serr)
	}
	if _, serr := run(fmt.Sprintf(use, 9)); serr == nil || !strings.Contains(serr.Message, "newest is 2") {
		t.Errorf("version 9: %+v", serr)
	}
	// Libraries that import one another end in an error, not in a loop.
	a := "//@version=6\nlibrary(\"A\")\nimport me/B/1 as b\nexport f(float x) => b.f(x)\n"
	if _, err := st.Create("A", a); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Create("B", strings.NewReplacer("\"A\"", "\"B\"", "me/B/1 as b", "me/A/1 as a", "b.f", "a.f").Replace(a)); err != nil {
		t.Fatal(err)
	}
	if _, serr := run("//@version=6\nindicator(\"x\")\nimport me/A/1 as a\nplot(a.f(1))\n"); serr == nil {
		t.Error("a cycle of libraries compiled")
	}
	if err := st.Delete(l.ID); err != nil {
		t.Fatal(err)
	}
	if _, serr := run(fmt.Sprintf(use, 1)); serr == nil {
		t.Error("runs with its library deleted")
	}
	if user, _ = st.Get(user.ID); user.CompileError == nil {
		t.Error("still thought fine with its library deleted")
	}
}

// What a script can import is bounded, found or not.
func TestImportLimits(t *testing.T) {
	st := openStore(t, "")
	e := newTestEngine(t, makeOscillatingBars(20, 1_700_000_000_000, 60_000), 5*time.Second)
	e.scripts = st
	add := func(name, body string) {
		t.Helper()
		if _, err := st.Create(name, "//@version=6\nlibrary(\""+name+"\")\n"+body); err != nil {
			t.Fatal(err)
		}
	}
	fails := func(what, body, want string) {
		t.Helper()
		start := time.Now()
		_, _, serr := e.Compile("//@version=6\nindicator(\"x\")\n" + body + "plot(1)\n")
		if serr == nil || !strings.Contains(serr.Message, want) && !slices.ContainsFunc(serr.Errors, func(d Diagnostic) bool { return strings.Contains(d.Message, want) }) {
			t.Errorf("%s: %+v", what, serr)
		}
		if took := time.Since(start); took > 5*time.Second {
			t.Errorf("%s took %s", what, took)
		}
	}
	add("Self", "import me/Self/1 as s\nexport f(float x) => x\n")
	fails("itself", "import me/Self/1 as s\n", "Self/1")

	add("Deep0", "export f(float x) => x\n")
	for i := 1; i <= 12; i++ {
		add(fmt.Sprintf("Deep%d", i), fmt.Sprintf("import me/Deep%d/1 as d\nexport f(float x) => d.f(x)\n", i-1))
	}
	if _, _, serr := e.Compile("//@version=6\nindicator(\"x\")\nimport me/Deep5/1 as d\nplot(d.f(1))\n"); serr != nil {
		t.Errorf("six deep: %v", serr)
	}
	fails("thirteen deep", "import me/Deep12/1 as d\n", "10")

	var many strings.Builder
	for i := range 9000 {
		fmt.Fprintf(&many, "import me/No%d/1 as n%d\n", i, i)
	}
	asked := 0
	_, err := compile("//@version=6\nindicator(\"x\")\n"+many.String()+"plot(1)\n", func(user, name string, version int) (string, error) {
		asked++
		return st.Resolve(user, name, version)
	})
	if err == nil || asked > 50 {
		t.Errorf("thousands that are not there: looked for %d, %v", asked, err)
	}

	big := "// " + strings.Repeat("x", 240_000) + "\n"
	many.Reset()
	for i := range 6 {
		add(fmt.Sprintf("Big%d", i), big+"export f(float x) => x\n")
		fmt.Fprintf(&many, "import me/Big%d/1 as b%d\n", i, i)
	}
	fails("too long together", many.String(), "too long")
}

// The text being typed is checked when nothing else needs the compiler, and
// no longer than anyone wants to know.
func TestChecksMakeWay(t *testing.T) {
	e := newTestEngine(t, makeOscillatingBars(20, 1_700_000_000_000, 60_000), 5*time.Second)
	long := "//@version=6\nindicator(\"x\")\nf(x) =>\n    y = x\n" + strings.Repeat("    y += x * 2 + 1\n", 1500) + "    y\nz = 0.0\n" + strings.Repeat("z += f(close)\n", 25) + "plot(z)\n"
	start := time.Now()
	if _, _, serr := e.Compile(long); serr != nil {
		t.Fatal(serr)
	}
	alone := time.Since(start)

	checked := make(chan error, 1)
	go func() {
		_, err := e.Check(t.Context(), long+"// typed\n")
		checked <- err
	}()
	time.Sleep(alone / 10)
	start = time.Now()
	if _, _, serr := e.Compile("//@version=6\nindicator(\"small\")\nplot(close)\n"); serr != nil {
		t.Fatal(serr)
	}
	if took := time.Since(start); took > alone/2 {
		t.Errorf("a chart waited %s for a check of %s", took, alone)
	}
	if err := <-checked; err != nil {
		t.Errorf("the check was not done after it: %v", err)
	}
	if len(e.compiled) != 2 {
		t.Errorf("%d scripts kept: a check pushes out what charts run", len(e.compiled))
	}

	ctx, cancel := context.WithTimeout(t.Context(), alone/10)
	defer cancel()
	start = time.Now()
	if _, err := e.Check(ctx, long+"// typed again\n"); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("outdated: %v", err)
	}
	if took := time.Since(start); took > alone/2 {
		t.Errorf("an outdated check went on for %s of %s", took, alone)
	}
}

// A fault of the compiler, here in what finds a library, ends neither the
// process nor the compilations after it.
func TestCompilerFault(t *testing.T) {
	bad := func(string, string, int) (string, error) { panic("fault") }
	src := "//@version=6\nindicator(\"x\")\nimport me/A/1 as a\nplot(1)\n"
	for range 2 {
		if _, err := compile(src, bad); err == nil {
			t.Error("compile: no error")
		}
		if _, err := compileAside(t.Context(), src, bad); err == nil {
			t.Error("compileAside: no error")
		}
	}
}

func TestCheckTellsAll(t *testing.T) {
	eng, _ := marketEngine(t, time.Now())
	r, err := eng.Check(context.Background(), "//@version=6\nindicator(\"x\")\nplot(nope)\nplot(ta.smaa(close, 3))\n")
	if err != nil || r.OK || len(r.Errors) != 2 || r.Errors[0].Line != 3 || r.Errors[1].Line != 4 || r.Errors[0].Col != 6 {
		t.Fatalf("%+v %v", r, err)
	}
	r, err = eng.Check(context.Background(), "//@version=6\nstrategy(\"S\", overlay = true)\nn = input.int(3, \"N\", inline = \"a\", confirm = true)\nplot(close)\n")
	if err != nil || !r.OK || r.Kind != "strategy" || r.Pane != "overlay" || len(r.Inputs) != 1 || r.Inputs[0].Inline != "a" || !r.Inputs[0].Confirm {
		t.Fatalf("%+v %v", r, err)
	}
	if len(r.Names) != 1 || r.Names[0] != (OwnName{3, "n", "int"}) {
		t.Errorf("names %+v", r.Names)
	}
	if _, err = eng.Check(context.Background(), strings.Repeat("x", MaxSourceBytes+1)); !errors.Is(err, ErrSourceTooLarge) {
		t.Errorf("too large: %v", err)
	}
}

func TestConsoleAndProfile(t *testing.T) {
	eng, _ := marketEngine(t, time.Date(2026, 1, 20, 10, 30, 0, 0, time.UTC))
	src := `//@version=6
indicator("x")
if bar_index == 3
    log.warning("three {0}", 1 / 0)
alertcondition(bar_index == 5, "Five", "now {{close}}")
plot(ta.sma(close, 5) / 0)
`
	req := RunRequest{Symbol: "BTCUSDT", TF: "1h", Source: src, Limit: 50, Profile: true}
	res := plotsOf(t, eng, req)
	if len(res.Logs) != 1 || res.Logs[0].T != res.T[3] || res.Logs[0].Line != 4 || res.Logs[0].Level != "warning" {
		t.Errorf("logs: %+v", res.Logs)
	}
	if len(res.AlertEvents) != 1 || res.AlertEvents[0].Kind != "condition" || res.AlertEvents[0].T != res.T[5] {
		t.Errorf("alert events: %+v", res.AlertEvents)
	}
	if len(res.Profile) == 0 || res.Profile[0].Count == 0 {
		t.Errorf("profile: %+v", res.Profile)
	}
	if _, err := json.Marshal(res); err != nil {
		t.Errorf("JSON: %v", err)
	}
	req.Profile = false
	if res = plotsOf(t, eng, req); res.Cached || res.Profile != nil {
		t.Errorf("a profiled run was kept: %v %v", res.Cached, res.Profile)
	}
	_, serr, err := eng.Run(context.Background(), RunRequest{Symbol: "BTCUSDT", TF: "1h", Limit: 50, Source: "//@version=6\nindicator(\"x\")\nif bar_index == 7\n    runtime.error(\"stop\")\nplot(close)\n"})
	if err != nil || serr == nil || serr.Kind != "runtime" || serr.Line != 4 || serr.T != res.T[7] {
		t.Errorf("runtime error: %+v %v", serr, err)
	}
}

// A script that a chart runs is kept without its names: the editor gets them
// all the same, and the chart goes on with the script it has.
func TestCheckNamesOfScriptOnChart(t *testing.T) {
	eng, _ := marketEngine(t, time.Now())
	const src = "//@version=6\nindicator(\"x\")\nn = 3\nplot(close * n)\n"
	onChart, _, serr := eng.Compile(src)
	if serr != nil {
		t.Fatal(serr)
	}
	for range 2 {
		r, err := eng.Check(t.Context(), src)
		if err != nil || !r.OK || len(r.Names) != 1 || r.Names[0] != (OwnName{3, "n", "int"}) {
			t.Fatalf("%+v %v", r, err)
		}
	}
	if again, _, _ := eng.Compile(src); again != onChart {
		t.Error("the chart got another script")
	}
}
