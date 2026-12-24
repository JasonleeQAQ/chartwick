package pine

import (
	"context"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"candle/market"
)

// What nobody has thought of: sources changed at random, and every function
// called with arguments that make no sense. Whatever a script is, reading it and
// running it ends soon, takes little memory, and stops with an error of ours.
//
//	go test ./pine -fuzz FuzzCalls -fuzztime 60s -parallel 4

// anyData has bars and values of whatever is asked for.
type anyData struct{}

func (anyData) Bars(_ context.Context, symbol, interval string, from, to int64, _ BarOptions) ([]market.Bar, SymbolInfo, error) {
	step := map[string]int64{"1": minute, "15": 15 * minute, "D": 24 * hour, "1D": 24 * hour, "W": 7 * 24 * hour}[interval]
	if step == 0 {
		step = hour
	}
	if len(symbol) > 100 || to < from {
		return nil, SymbolInfo{}, ErrNoSymbol
	}
	var out []market.Bar
	for t := max(from, 0) / step * step; t < to && len(out) < 500; t += step {
		v := float64(t/step%17) + 90
		out = append(out, market.Bar{T: t, O: v, H: v + 2, L: v - 1, C: v + 1, V: 10})
	}
	return out, SymbolInfo{MinTick: 0.01, Currency: "EUR"}, nil
}

func (anyData) Values(_ context.Context, q ValueQuery) ([]Value, error) {
	return []Value{{T: 0, V: 1}, {T: 20 * hour, V: 2}}, nil
}

// tortured compiles src and runs it, then the newest bar again and one more.
// It gives the errors of the source.
func tortured(t *testing.T, src string) []*Error {
	t.Helper()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	start := time.Now()
	watch := time.AfterFunc(20*time.Second, func() { // what never ends cannot say so itself
		stacks := make([]byte, 1<<16)
		panic(fmt.Sprintf("goes on after 20 s:\n%s\n%s", src, stacks[:runtime.Stack(stacks, true)]))
	})
	defer watch.Stop()
	s, err := Compile(src)
	if d := time.Since(start); d > 5*time.Second {
		t.Errorf("compiled for %v:\n%.3000s", d, src)
	}
	if err != nil {
		list := Errors(err)
		if len(list) == 0 {
			t.Errorf("%T %v is not an error of the source:\n%.3000s", err, err, src)
		}
		return list
	}
	bars := testBars(41)
	env := hourly()
	env.MaxSteps, env.MaxArrayElems = 200_000, 200_000
	env.Info = &SymbolInfo{MinTick: 0.01, Type: "stock", Currency: "USD"}
	var m *Machine
	for _, step := range []struct{ bars, from int }{{40, 0}, {40, 39}, {41, 39}} {
		env.LastClosed = step.bars < 41
		m = s.RunData(context.Background(), m, bars[:step.bars], nil, step.from, env, Requests{Data: anyData{}})
		if m.Err != nil && strings.Contains(m.Err.Error(), "脚本出错") {
			t.Errorf("%v:\n%.3000s", m.Err, src)
		}
	}
	runtime.ReadMemStats(&after)
	if d := time.Since(start); d > 8*time.Second {
		t.Errorf("ran for %v:\n%.3000s", d, src)
	}
	if mb := (after.TotalAlloc - before.TotalAlloc) >> 20; mb > 1500 {
		t.Errorf("took %d MB:\n%.3000s", mb, src)
	}
	return nil
}

func FuzzSource(f *testing.F) {
	files, _ := filepath.Glob("testdata/scripts/*.pine")
	for _, name := range append(files, "libs/ta.pine", "libs/footprint.pine") {
		if b, err := os.ReadFile(name); err == nil && len(b) < 6000 {
			f.Add(string(b))
		}
	}
	for _, body := range endless {
		f.Add("//@version=6\nindicator('x')\n" + body)
	}
	f.Fuzz(func(t *testing.T, src string) {
		if len(src) < 20_000 {
			tortured(t, src)
		}
	})
}

// odd are arguments: some fit, most do not.
var odd = strings.Fields(`na 0 1 2 -1 3.7 14 1e300 -1e300 1e-300 100000 2147483648 9007199254740993 close high volume bar_index time
	close[1] close[4000] int(na) float(na) close>open true false bool(close) "" "D" "60" "1" "AAA" "USD" "#.##" "%" "a,b" "(a+)+$" "\\" "🙂{0}" "{0,number,#}"
	color.red color(na) color.new(color.red,300) fl it st bo co ma mi ms mp lb ln bx tb lf pl pt ob ob.next label(na) array<float>(na) matrix<float>(na)
	str.repeat("ab",3000) str.tostring(close) format.mintick strategy.long extend.both xloc.bar_time size.huge plot.style_line shape.circle position.top_left
	display.none math.random() ta.sma(close,3) fl.size() st.first() ma.rows() timeframe.period syminfo.tickerid barmerge.lookahead_on session.regular`)

const oddHead = `//@version=6
%s
type node
    float v = 1
    node next
    array<float> list
var fl = array.from(3.0, na, 1.0, 2.0)
var it = array.from(5, 1, 4)
var st = array.from("b", "", "a")
var bo = array.from(true, false)
var co = array.from(color.red, color.blue)
var ma = matrix.new<float>(3, 3, 1.5)
var mi = matrix.new<int>(2, 3, 2)
var ms = matrix.new<string>(1, 2, "x")
var mp = map.new<string, float>()
var lb = label.new(bar_index, close, "x")
var ln = line.new(0, 1, 2, 3)
var bx = box.new(0, 2, 3, 1)
var tb = table.new(position.top_left, 2, 2)
var lf = linefill.new(ln, line.new(1, 1, 3, 3), color.red)
pt = chart.point.from_index(bar_index, close)
var pl = polyline.new(array.from(pt, chart.point.now(1)))
var ob = node.new(2, node.new(3))
`

func FuzzCalls(f *testing.F) {
	for i := range uint64(40) {
		f.Add(i, i*7919)
	}
	all := Signatures()
	vars := Variables()
	f.Fuzz(func(t *testing.T, a, b uint64) {
		r := rand.New(rand.NewPCG(a, b))
		var arg func(depth int) string
		call := func(depth int) string {
			fn := all[r.IntN(len(all))]
			params := fn.Params
			if len(fn.Also) > 0 && r.IntN(2) == 0 {
				params = fn.Also
			}
			var args []string
			named := false
			for i, p := range params {
				if fn.Method != "" && i == 0 && r.IntN(4) > 0 {
					args = append(args, map[string]string{"array": "fl", "matrix": "ma", "map": "mp", "label": "lb", "line": "ln", "box": "bx", "table": "tb", "linefill": "lf", "polyline": "pl"}[fn.Method])
					if args[0] != "" {
						continue
					}
					args = nil
				}
				if i > 0 && r.IntN(6) == 0 {
					named = true
					continue
				}
				if x := arg(depth + 1); named {
					args = append(args, strings.TrimSuffix(p, "…")+"="+x)
				} else {
					args = append(args, x)
				}
				if i > 2 && r.IntN(5) == 0 {
					break
				}
			}
			name := fn.Name
			switch name {
			case "array.new", "matrix.new":
				name += "<float>"
			case "map.new":
				name += "<string, float>"
			}
			return name + "(" + strings.Join(args, ", ") + ")"
		}
		arg = func(depth int) string {
			switch n := r.IntN(12); {
			case n == 0 && depth < 3:
				return call(depth)
			case n == 1:
				return vars[r.IntN(len(vars))]
			}
			return odd[r.IntN(len(odd))]
		}
		lines := make([]string, 12)
		for i := range lines {
			switch x := call(0); r.IntN(6) {
			case 0:
				lines[i] = fmt.Sprintf("if close > open\n    %s", x)
			case 1:
				lines[i] = fmt.Sprintf("for i%d = 0 to 30\n    %s", i, x)
			case 2:
				lines[i] = fmt.Sprintf("var v%d = %s", i, x)
			case 3:
				lines[i] = fmt.Sprintf("f%d(x) =>\n    y = %s\n    y\nf%[1]d(1)", i, x)
			default:
				lines[i] = x
			}
		}
		head := fmt.Sprintf(oddHead, []string{`indicator("x")`, `strategy("x", pyramiding = 3, calc_on_order_fills = true)`, `indicator("x", overlay = true)`}[r.IntN(3)])
		// Lines with an error are left out, until the others compile.
		for range len(lines) + 1 {
			src := head
			from := make([]int, len(lines))
			for i, l := range lines {
				from[i] = strings.Count(src, "\n") + 1
				if l != "" {
					src += l + "\n"
				}
			}
			src += "plot(close)\n"
			list := tortured(t, src)
			if list == nil {
				return
			}
			gone := false
			for _, e := range list {
				for i := len(lines) - 1; i >= 0; i-- {
					if e.Line >= from[i] && lines[i] != "" {
						lines[i], gone = "", true
						break
					}
				}
			}
			if !gone {
				t.Fatalf("%v is not in the lines:\n%s", list[0], src)
			}
		}
	})
}
