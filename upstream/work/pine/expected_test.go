package pine

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"candle/lang"
)

// words are the first problem of a version 6 script with these lines after
// indicator(), on line 2: where it is, and what it says in English and in
// Chinese.
func words(t *testing.T, body string) string {
	t.Helper()
	src := "//@version=6\nindicator(\"t\")\n" + body + "\n"
	if strings.HasPrefix(body, "strategy(") || strings.HasPrefix(body, "indicator(") || strings.HasPrefix(body, "library(") {
		src = "//@version=6\n" + body + "\n"
	}
	defer lang.Set("")
	lang.Set("en")
	_, err := Compile(src)
	list := Errors(err)
	if len(list) == 0 {
		return "none"
	}
	e := list[0]
	return fmt.Sprintf("%d:%d-%d %s | %s", e.Line, e.Col, e.EndCol, e.Msg, e.Zh)
}

func TestVersionsToCome(t *testing.T) {
	for v, want := range map[int]int{5: 0, 6: 0, 7: 1} {
		s, err := Compile(fmt.Sprintf("//@version=%d\nindicator(\"t\")\nplot(close)\n", v))
		if err != nil || len(s.Warnings) != want {
			t.Errorf("version %d: %v, %v", v, err, s.Warnings)
		}
	}
}

// What is wrong is told at its place, with what there is instead.
func TestWordsOfErrors(t *testing.T) {
	for _, c := range [][2]string{
		{"plot(cloze)", "3:6-11 Unknown cloze: is it close? | 不认识 cloze，是不是 close？"},
		{"len = input.int(5)\nplot(ta.sma(close, lenn))", "4:20-24 Unknown lenn: is it len? | 不认识 lenn，是不是 len？"},
		{"plot(xyzzy)", "3:6-11 Unknown xyzzy | 不认识 xyzzy"},
		{"plot(ta.smma(close, 5))", "3:6-13 Chartwick does not know the function ta.smma: is it ta.sma? | Chartwick 不认识函数 ta.smma，是不是 ta.sma？"},
		{"plot(sma(close, 5))", "3:6-9 Chartwick does not know the function sma: is it ta.sma? | Chartwick 不认识函数 sma，是不是 ta.sma？"},
		{"a = array.new_float(5)\na.pussh(4)", "4:1-8 Chartwick does not know the function array.pussh: is it array.push? | Chartwick 不认识函数 array.pussh，是不是 array.push？"},
		{"l = label.new(bar_index, high)\nl.set_txt(\"b\")", "4:1-10 Chartwick does not know the function label.set_txt: is it label.set_text? | Chartwick 不认识函数 label.set_txt，是不是 label.set_text？"},
		{"plot(ta.sma(close))", "3:6-12 ta.sma is missing the argument length | ta.sma 少了参数 length"},
		{"plot(math.abs())", "3:6-14 math.abs is missing the argument number | math.abs 少了参数 number"},
		{"plot(nz())", "3:6-8 nz is missing the argument source | nz 少了参数 source"},
		{"label.new(bar_index)", "3:1-10 label.new is missing the argument y | label.new 少了参数 y"},
		{"line.new(1, 2, 3)", "3:1-9 line.new is missing the argument y2 | line.new 少了参数 y2"},
		{"x = request.security(syminfo.tickerid, \"D\")", "3:5-21 request.security is missing the argument expression | request.security 少了参数 expression"},
		{"plot(ta.sma(close, 5, 6))", "3:23-24 ta.sma takes at most 2 arguments | ta.sma 最多 2 个参数"},
		{"f(x) => x\nplot(f(close, 1))", "4:15-16 f takes one argument only | f 只有一个参数"},
		{"plot(ta.sma(close, len = 5))", "3:20-23 ta.sma has no argument named len: is it length? | ta.sma 没有叫 len 的参数，是不是 length？"},
		{"plot(ta.ema(close, 5, offset = 3))", "3:23-29 ta.ema has no argument named offset, it has source, length | ta.ema 没有叫 offset 的参数，它有 source, length"},
		{"plot(close, colour = color.red)", "3:13-19 plot has no argument named colour: is it color? | plot 没有叫 colour 的参数，是不是 color？"},
		{"x = request.security(syminfo.tickerid, \"D\", close, gap = barmerge.gaps_on)", "3:52-55 request.security has no argument named gap: is it gaps? | request.security 没有叫 gap 的参数，是不是 gaps？"},
		{"x = close +\nplot(x)", "3:11-12 A value is missing after + | + 后面少了一个值"},
		{"x =\nplot(close)", "3:3-4 A value is missing after = | = 后面少了一个值"},
		{"x = close > open and\nplot(close)", "3:18-21 A value is missing after and | and 后面少了一个值"},
		{"var x = 0\nx++\nplot(x)", "4:2-4 There is no ++: write x += 1 | 没有 ++：加减 1 要写成 x += 1"},
		{"if close = open\n    x = 1", "3:10-11 Compare two values with ==: = is for declaring a variable | 比较两个值要用 ==，= 只用来声明变量"},
		{"x = close && open", "3:11-12 Write and, not && | “并且”要写成 and，不是 &&"},
		{"if (close > open) {\n    x = 1\n}", "3:19-20 Pine has no { }: a block is indented by four spaces | Pine 不用 { }：代码块靠每行开头的四个空格"},
		{"x = close；", "3:10-11 ； is a full-width character: write the plain one | ； 是全角符号，要换成半角的"},
		{"function f(x) => x", "3:1-9 A function is defined without function: name(arguments) => … | 定义函数不写 function，直接写 名字(参数) => …"},
		{"f(x) =>\n    return x", "4:5-11 There is no return: a function gives the value of its last line | 没有 return：函数最后一行的值就是它的结果"},
		{"a = array.new<float>(3)\na.push(\"x\")", "4:8-11 array.push: float goes in here, not string | array.push：这里放的是 float，给的是 string"},
		{"m = map.new<string, int>()\nm.put(5, 1)", "4:7-8 map.put: string goes in here, not int | map.put：这里放的是 string，给的是 int"},
		{"x = input.string(\"c\", options = [\"a\", \"b\"])", "3:18-21 input.string's default must be one of its options | input.string 的默认值要是 options 里的一个"},
		{"x = input.int(5, options = [1, 2])", "3:15-16 input.int's default must be one of its options | input.int 的默认值要是 options 里的一个"},
		{"x = input.int(5, minval = 10)", "3:15-16 input.int's default 5 is not from minval to maxval | input.int 的默认值 5 在 minval 到 maxval 之外"},
		{"x = input.int(5, group = str.tostring(close))", "3:26-38 input.int's argument group must be fixed text, which changes neither from bar to bar nor with a setting | input.int 的参数 group 要是固定的文字，不能随 K 线或设置变"},
		{"plot(close, style = \"line\")", "3:21-27 plot's argument style cannot be \"line\": write a constant, as plot.style_line | plot 的参数 style 不能是 \"line\"，要写常量，如 plot.style_line"},
		{"plot(close, linewidth = bar_index)", "3:25-34 plot's argument linewidth must be a fixed value, which changes neither from bar to bar nor with a setting | plot 的参数 linewidth 要是固定的数，不能随 K 线或设置变"},
		{"plot(close, style = close > open ? plot.style_line : plot.style_circles)", "3:34-35 plot's argument style must be fixed or set by an input: it cannot change from bar to bar | plot 的参数 style 要是固定的，或由设置决定，不能随 K 线变"},
		{"label.new(bar_index, high, \"a\", style = \"foo\")", "3:41-46 label.new's argument style cannot be \"foo\": write a constant, as label.style_label_down | label.new 的参数 style 不能是 \"foo\"，要写常量，如 label.style_label_down"},
		{"plotshape(close > open, text = str.tostring(close))", "3:32-44 plotshape's argument text must be fixed text, which changes neither from bar to bar nor with a setting | plotshape 的参数 text 要是固定的文字，不能随 K 线或设置变"},
		{"alertcondition(close > open, \"t\", \"x\" + str.tostring(close))", "3:39-40 alertcondition's argument message must be fixed text, which changes neither from bar to bar nor with a setting | alertcondition 的参数 message 要是固定的文字，不能随 K 线或设置变"},
		{"tile.new(\"a\")", "3:1-9 Chartwick has no tiles (tile.*) yet: table.new draws a table on the chart | Chartwick 还没有磁贴（tile.*）；表格可以用 table.new 画在图上"},
		{"m = map.new<string>()", "3:12-13 write the types of map.new as map.new<key type, value type>() | map.new 的类型要写成 map.new<键的类型, 值的类型>()"},
		{"strategy(\"t\")\nstrategy.entry(\"L\", \"long\")", "3:21-27 strategy.entry's argument direction must be strategy.long or strategy.short | strategy.entry 的参数 direction 要写 strategy.long 或 strategy.short"},
		{"indicator(\"t\", overlays = true)", "2:16-24 indicator has no argument named overlays: is it overlay? | indicator 没有叫 overlays 的参数，是不是 overlay？"},
		{"indicator(\"t\", max_labels_count = bar_index)", "2:35-44 indicator's argument max_labels_count must be a fixed value, which changes neither from bar to bar nor with a setting | indicator 的参数 max_labels_count 要是固定的数，不能随 K 线或设置变"},
		{"indicator(\"t\", format = \"money\")", "2:25-32 indicator's argument format cannot be \"money\", but one of inherit, price, volume, percent, mintick | indicator 的参数 format 不能是 \"money\"，可以是 inherit, price, volume, percent, mintick"},
		{"strategy(\"t\", initial_capital = \"a lot\")", "2:33-40 strategy's argument initial_capital must be a number | strategy 的参数 initial_capital 要是数值"},
		{"strategy(\"t\", default_qty_type = \"percent\")", "2:34-43 strategy's argument default_qty_type cannot be \"percent\", but one of fixed, cash, percent_of_equity | strategy 的参数 default_qty_type 不能是 \"percent\"，可以是 fixed, cash, percent_of_equity"},
		{"strategy(\"t\", risk_free_rate = -1e308 * 10)", "2:39-40 strategy's argument risk_free_rate must be a finite number | strategy 的参数 risk_free_rate 要是有限的数"},
		{"strategy(\"t\", initial_capital = 1e308 * 10)", "2:39-40 strategy's argument initial_capital must be a finite number | strategy 的参数 initial_capital 要是有限的数"},
		{"strategy(\"t\", pyramiding = -3)", "2:28-29 strategy's argument pyramiding cannot be less than 0 | strategy 的参数 pyramiding 不能小于 0"},
		{"strategy(\"t\", currency = \"XXX\")", "2:26-31 there is no currency XXX | 没有叫 XXX 的货币"},
	} {
		if got := words(t, c[0]); got != c[1] {
			t.Errorf("%s\n got %s\nwant %s", c[0], got, c[1])
		}
	}
}

// compiled is Compile, telling of a panic.
func compiled(t *testing.T, src string) (s *Script, err error) {
	defer func() {
		if r := recover(); r != nil {
			t.Errorf("%q: %v", src, r)
			err = &Error{Msg: "panic", Zh: "panic", Line: 1}
		}
	}()
	return Compile(src)
}

// A call with too few arguments is told so and never fails in the engine.
func TestTooFewArguments(t *testing.T) {
	for fn, params := range required {
		b := builtinFuncs[fn]
		for _, p := range params {
			if b != nil && !slices.ContainsFunc(b.params, func(q string) bool { return strings.TrimRight(q, "?…") == p }) {
				t.Errorf("%s has no parameter %s: %v", fn, p, b.params)
			}
		}
	}
	ran, bars := 0, testBars(6)
	for _, s := range Signatures() {
		head := "//@version=6\nindicator(\"t\")\n"
		switch {
		case s.Name == "indicator" || s.Name == "strategy" || s.Name == "library":
			head = "//@version=6\n"
		case strings.HasPrefix(s.Name, "strategy."):
			head = "//@version=6\nstrategy(\"t\")\n"
		}
		name := s.Name
		if to := map[string]string{"array.new": "<float>", "matrix.new": "<float>", "map.new": "<string, float>"}[name]; to != "" {
			name += to
		}
		for n := 0; n <= len(s.Params); n++ {
			src := head + name + "(" + strings.Join(slices.Repeat([]string{"close"}, n), ", ") + ")\nplot(close)\n"
			script, err := compiled(t, src)
			if err != nil {
				for _, e := range Errors(err) {
					if e.Msg == "" || e.Zh == "" || e.Line == 0 {
						t.Errorf("%s with %d: %+v", s.Name, n, e)
					}
				}
				continue
			}
			ran++
			if m := script.Run(nil, bars, nil, 0, stockEnv(60)); m.Err != nil && strings.Contains(m.Err.Error(), "脚本出错") {
				t.Errorf("%s with %d: %v", s.Name, n, m.Err)
			}
		}
	}
	if ran < 100 {
		t.Errorf("only %d calls ran", ran)
	}
}

// What an input may choose of how something is drawn is this run's.
func TestLooksChosenByInputs(t *testing.T) {
	s, m := run(t, `//@version=6
indicator("t")
dots = input.bool(true, "Dots")
wide = input.int(3, "Width")
plot(close, style = dots ? plot.style_circles : plot.style_line, histbase = wide, trackprice = dots)
hline(1, linewidth = wide, linestyle = dots ? hline.style_dotted : hline.style_solid)
plotshape(close > 1, style = dots ? shape.circle : shape.cross, location = dots ? location.top : location.bottom)
plotchar(close > 1, char = "⬆️ up")
plot(open, style = plot.style_area)
`, closes(1, 2, 3))
	for _, c := range []struct {
		key, param string
		fixed      float64
		want       float64
	}{
		{"plot:0", "style", float64(s.Plots[0].Style), StyleCircles}, {"plot:0", "histbase", s.Plots[0].Histbase, 3}, {"plot:0", "trackprice", 0, 1},
		{"hline:0", "linewidth", s.Hlines[0].Width, 3}, {"hline:0", "linestyle", float64(s.Hlines[0].Style), LineDotted},
		{"shape:0", "style", float64(s.Shapes[0].Style), ShapeCircle}, {"shape:0", "location", float64(s.Shapes[0].Location), LocTop},
		{"plot:1", "style", float64(s.Plots[1].Style), StyleArea},
	} {
		if got := m.Look(c.key, c.param, c.fixed); got != c.want {
			t.Errorf("%s %s: %v, want %v", c.key, c.param, got, c.want)
		}
	}
	if s.Shapes[1].Char != "⬆️" {
		t.Errorf("char %q", s.Shapes[1].Char)
	}
	m = s.Run(nil, closes(1, 2, 3), []float64{0, 1}, 0, testEnv)
	if m.Look("plot:0", "style", 0) != StyleLine || m.Chose("plot:0", "trackprice", false) || m.Look("hline:0", "linewidth", 1) != 1 {
		t.Errorf("with other inputs: %v", m.Chosen)
	}
}
