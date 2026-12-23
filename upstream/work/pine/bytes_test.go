package pine

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"candle/market"
)

// shared are the types a machine leads to that are not its own.
var shared = map[reflect.Type]bool{
	reflect.TypeFor[*Script](): true, reflect.TypeFor[*udt](): true, reflect.TypeFor[*time.Location](): true, reflect.TypeFor[*request](): true,
	reflect.TypeFor[*SymbolInfo](): true, reflect.TypeFor[context.Context](): true,
}

// held walks everything v leads to and adds up what it takes, each thing once.
func held(v reflect.Value, seen map[uintptr]bool) (n int64) {
	if shared[v.Type()] {
		return 0
	}
	once := func(p uintptr) bool {
		if p == 0 || seen[p] {
			return false
		}
		seen[p] = true
		return true
	}
	switch v.Kind() {
	case reflect.Pointer:
		if !v.IsNil() && once(v.Pointer()) {
			n = int64(v.Elem().Type().Size()) + held(v.Elem(), seen)
		}
	case reflect.Interface:
		if !v.IsNil() {
			n = held(v.Elem(), seen)
		}
	case reflect.String:
		if v.Len() > 0 && once(v.Pointer()) {
			n = int64(v.Len())
		}
	case reflect.Slice:
		if v.Cap() == 0 || !once(v.Pointer()) {
			return 0
		}
		v = v.Slice(0, v.Cap())
		n = int64(v.Cap()) * int64(v.Type().Elem().Size())
		for i := range v.Len() {
			if plain(v.Type().Elem()) {
				break
			}
			n += held(v.Index(i), seen)
		}
	case reflect.Array:
		for i := range v.Len() {
			n += held(v.Index(i), seen)
		}
	case reflect.Map:
		each := int64(v.Type().Key().Size() + v.Type().Elem().Size())
		for it := v.MapRange(); it.Next(); {
			n += each + held(it.Key(), seen) + held(it.Value(), seen)
		}
	case reflect.Struct:
		for i := range v.NumField() {
			n += held(v.Field(i), seen)
		}
	}
	return n
}

func plain(t reflect.Type) bool {
	switch t.Kind() {
	case reflect.Pointer, reflect.Interface, reflect.String, reflect.Slice, reflect.Map, reflect.Func, reflect.Chan:
		return false
	case reflect.Array:
		return plain(t.Elem())
	case reflect.Struct:
		for i := range t.NumField() {
			if !plain(t.Field(i).Type) {
				return false
			}
		}
	}
	return true
}

func checkBytes(t *testing.T, name string, m *Machine) {
	t.Helper()
	if m.Err != nil {
		t.Errorf("%s: %v", name, m.Err)
		return
	}
	is, says := held(reflect.ValueOf(m), map[uintptr]bool{}), m.Bytes()
	if float64(says) < 0.98*float64(is) {
		t.Errorf("%s: keeps %d bytes, Bytes says %d", name, is, says)
	}
	t.Logf("%s: %.1f MB, counted %.2f times", name, float64(is)/1e6, float64(says)/float64(is))
}

// Each of these keeps some megabytes of text, or of what else can grow, in
// another place.
func TestBytesLeavesNothingOut(t *testing.T) {
	const long = "long(int i) => str.repeat(str.tostring(i % 10), 20000) + str.tostring(i)\n"
	first := func(n, body string) string {
		return "if barstate.isfirst\n    for i = 0 to " + n + "\n        " + body + "\n"
	}
	texts := map[string]string{
		"objects":       "type T\n    string e\n    float x\nvar a = array.new<T>()\n" + first("150", "a.push(T.new(long(i)))"),
		"array":         "var a = array.new<string>()\n" + first("150", "a.push(long(i))"),
		"matrix":        "var a = matrix.new<string>(10, 10)\n" + first("99", "a.set(i % 10, int(i / 10), long(i))"),
		"map":           "var a = map.new<string, string>()\n" + first("70", "a.put(long(i), long(i + 1000))"),
		"map of floats": "var a = map.new<int, float>()\n" + first("20000", "a.put(i, i)"),
		"var":           "var string a = \"\"\nvarip string b = \"\"\na := long(bar_index)\nb := long(bar_index + 1)\n",
		"history":       "a = long(bar_index % 90)\nb = a[5]\nplot(str.length(b))\n",
		"labels":        first("150", "label.new(bar_index, i, long(i), tooltip = long(i + 1000))"),
		"boxes":         first("150", "box.new(0, i, 5, 0, text = long(i))"),
		"table":         "var a = table.new(position.top_right, 10, 10)\n" + first("99", "a.cell(i % 10, int(i / 10), long(i), tooltip = long(i + 1000))"),
		"polylines":     "a = array.new<chart.point>()\nfor i = 0 to 900\n    a.push(chart.point.from_index(i, i))\nif bar_index < 30\n    polyline.new(a)\n",
		"dropped":       "a = label.new(bar_index, 1, long(bar_index))\na.delete()\n",
		"logs":          "log.info(bar_index < 290 ? long(bar_index) : \"\")\n",
		"logs dropped":  "for i = 1 to 2\n    log.info(bar_index < 120 ? long(bar_index * 2 + i) : \"\")\n",
		"alerts":        "alert(long(bar_index), alert.freq_all)\n",
		"conditions":    "alertcondition(true, \"a\", \"{{ticker}}\")\n",
		"patterns":      "a = str.match(\"abc\", \"(a|b){1,\" + str.tostring(bar_index % 90 + 2) + \"}\")\n",
		"class":         "a = str.match(\"abc\", \"\\\\pL{1,2}\" + str.tostring(bar_index % 90 + 2))\n",
		"request":       "a = request.security(syminfo.tickerid, \"D\", str.length(long(bar_index)))\nplot(a)\n",
		"request array": "f() => array.from(long(bar_index), \"a\")\na = request.security(syminfo.tickerid, \"D\", f())\nplot(na(a) ? 0 : a.size())\n",
	}
	bars := randomWalk(300, 3_600_000)
	for name, src := range texts {
		s, err := Compile("//@version=6\nindicator(\"x\", overlay = true, max_labels_count = 500)\n" + long + src + "plot(close)\n")
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		m := s.Run(nil, bars[:250], nil, 0, testEnv)
		checkBytes(t, name, m)
		for k := range 4 {
			m = s.Run(m, bars[:250+k/2], nil, 0, testEnv)
		}
		checkBytes(t, name+", going on", m)
	}
	trades := `//@version=6
strategy("x", overlay = true, pyramiding = 3)
` + long + `if bar_index % 4 == 0
    strategy.entry("a" + long(bar_index), strategy.long, comment = long(bar_index + 1000), alert_message = long(bar_index + 2000))
if bar_index % 4 == 1
    strategy.exit("x" + long(bar_index), stop = low - 5, comment = long(bar_index + 3000), oca_name = long(bar_index + 4000))
if bar_index % 4 == 3
    strategy.close_all(comment = long(bar_index + 5000))
if bar_index > 200
    strategy.order(long(bar_index + 6000), strategy.long, limit = 0.01)
`
	s, err := Compile(trades)
	if err != nil {
		t.Fatal(err)
	}
	m := s.Run(nil, bars[:250], nil, 0, testEnv)
	checkBytes(t, "strategy", m)
	for k := range 4 {
		m = s.Run(m, bars[:250+k/2], nil, 0, testEnv)
	}
	checkBytes(t, "strategy, going on", m)
}

// The indicators OpenBar comes with, as they are.
func TestBytesOfIndicators(t *testing.T) {
	files, _ := filepath.Glob("../indicators/*.pine")
	if len(files) == 0 {
		t.Skip("no indicators here")
	}
	bars := randomWalk(600, 3_600_000)
	for _, f := range files {
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		s, err := Compile(string(src))
		if err != nil {
			continue
		}
		if m := s.Run(nil, bars, nil, 0, testEnv); m.Err == nil {
			checkBytes(t, filepath.Base(f), m)
		}
	}
}

// What a request brought is not kept for ever as it is brought again.
func TestOldFeedsGo(t *testing.T) {
	s, err := Compile("//@version=6\nindicator(\"x\")\nplot(request.security(\"OTHER\", \"60\", close))\n")
	if err != nil {
		t.Fatal(err)
	}
	bars := randomWalk(300, 3_600_000)
	src := &source{bars: map[string][]market.Bar{"OTHER 1h": bars, "OTHER 60": bars}}
	var m *Machine
	var first int64
	for k := range 12 {
		m = s.RunData(t.Context(), m, bars, nil, 0, testEnv, Requests{Data: src, MaxAge: time.Nanosecond})
		if m.Err != nil {
			t.Fatal(m.Err)
		}
		if k == 2 {
			first = held(reflect.ValueOf(m), map[uintptr]bool{})
		}
	}
	checkBytes(t, "refreshed", m)
	if now := held(reflect.ValueOf(m), map[uintptr]bool{}); now > first*11/10 {
		t.Errorf("%d bytes after 12 refreshes, %d after 3", now, first)
	}
}

// A run asked for its weight answers from where it is, and goes on.
func TestWeigh(t *testing.T) {
	src := "//@version=6\nindicator(\"x\")\ntype T\n    string e\nvar a = array.new<T>()\nif barstate.islast\n    for i = 0 to 3000\n        a.push(T.new(str.repeat(\"x\", 10000)))\nplot(a.size())\n"
	s, err := Compile(src)
	if err != nil {
		t.Fatal(err)
	}
	env := testEnv
	var most int64
	asked := 0
	env.Weigh = new(atomic.Bool)
	env.Weigh.Store(true)
	env.Weighed = func(n int64) { most = max(most, n); asked++ }
	m := s.Run(nil, randomWalk(50, 3_600_000), nil, 0, env)
	if m.Err != nil || m.Plots[0][49] != 3001 {
		t.Fatalf("%v, %v", m.Err, m.Plots[0][49])
	}
	if most < 28e6 || asked < 10 {
		t.Errorf("asked %d times, at most %d bytes", asked, most)
	}
	if m.Bytes() < 30e6 {
		t.Errorf("Bytes is %d", m.Bytes())
	}
}

// A compiled script is closures, which cannot be walked: what the heap grows
// by is compared.
func TestBytesOfScripts(t *testing.T) {
	inUse := func() int64 {
		runtime.GC()
		runtime.GC()
		var s runtime.MemStats
		runtime.ReadMemStats(&s)
		return int64(s.HeapAlloc)
	}
	head := "//@version=6\nindicator(\"x\")\n"
	nested := "f0(a) => a + close\n"
	for i := 1; i < 13; i++ {
		nested += fmt.Sprintf("f%d(a) => f%d(a) + f%d(a + 1)\n", i, i-1, i-1)
	}
	for name, src := range map[string]string{
		"long":   "x = 0.0\n" + strings.Repeat("x := x + close * 2 - open / 3 + high * 4\n", 4000) + "plot(x)\n",
		"ta":     "x = 0.0\n" + strings.Repeat("x := x + ta.sma(close, 9)\n", 4000) + "plot(x)\n",
		"calls":  "f(a) =>\n    y = a\n" + strings.Repeat("    y := y + a * 2 - close\n", 200) + "    y\nx = 0.0\n" + strings.Repeat("x := x + f(1)\n", 100) + "plot(x)\n",
		"nested": nested + "plot(f12(1))\n",
	} {
		before := inUse()
		s, err := Compile(head + src)
		if err != nil {
			t.Fatal(name, err)
		}
		kept := inUse() - before
		if says := s.Bytes(); says < kept || says > 6*kept {
			t.Errorf("%s: keeps %d bytes, Bytes says %d", name, kept, says)
		}
		runtime.KeepAlive(s)
	}
}
