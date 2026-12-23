package pine

import (
	"errors"
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// special are compiled in ways of their own, so that Signatures leaves them out.
var special = []string{"box", "label", "line", "linefill", "table"}

func TestKnowsEveryName(t *testing.T) {
	b, err := os.ReadFile("testdata/names.txt")
	if err != nil {
		t.Fatal(err)
	}
	vars, funcs := Variables(), map[string][]string{}
	for _, s := range Signatures() {
		for _, p := range append(slices.Clone(s.Params), s.Also...) {
			funcs[s.Name] = append(funcs[s.Name], strings.TrimRight(p, "?…"))
		}
		if len(s.Params) == 0 {
			funcs[s.Name] = []string{}
		}
	}
	n := 0
	for line := range strings.Lines(string(b)) {
		kind, rest, _ := strings.Cut(strings.TrimSpace(line), " ")
		switch kind {
		case "V":
			names := strings.Fields(rest)
			if strings.HasSuffix(names[0], ".") {
				for i := range names[1:] {
					names[i+1] = names[0] + names[i+1]
				}
				names = names[1:]
			}
			for _, name := range names {
				if n++; name != "na" && !slices.Contains(vars, name) {
					t.Errorf("no variable %s", name)
				}
			}
		case "F":
			n++
			name, list, _ := strings.Cut(strings.TrimSuffix(rest, ")"), "(")
			params, ok := funcs[name]
			switch {
			case slices.Contains(special, name) || strings.HasPrefix(name, "array.new_") || strings.HasPrefix(name, "chart.point."):
				continue // TestCallsWithEveryArgument has them
			case !ok:
				t.Errorf("no function %s", name)
				continue
			}
			for _, p := range strings.Split(list, ",") {
				if p != "" && p != "arg0" && !slices.Contains(params, p) && !slices.Contains(params, otherNames[p]) {
					t.Errorf("%s has no parameter %s: %v", name, p, params)
				}
			}
		}
	}
	if n < 800 {
		t.Errorf("only %d names", n)
	}
}

func TestSpecialFunctions(t *testing.T) {
	src := "//@version=6\nindicator(\"t\")\n"
	for _, k := range special {
		src += k + " " + k + "1 = " + k + "(na)\n"
	}
	for _, k := range []string{"bool", "box", "color", "float", "int", "label", "line", "linefill", "string", "table"} {
		init := map[string]string{"bool": "true", "string": `""`}[k]
		if init == "" {
			init = "na"
		}
		src += "a_" + k + " = array.new_" + k + "(size = 2, initial_value = " + init + ")\n"
	}
	src += `p1 = chart.point.new(time = time, index = bar_index, price = close)
p2 = chart.point.from_index(index = bar_index, price = close)
p3 = chart.point.from_time(time = time, price = close)
p4 = chart.point.copy(id = chart.point.now(price = close))
plot(p1.price + p2.price + p3.price + p4.price - 4 * close + a_int.size() + a_table.size())
`
	if got := runEnv(t, src, testBars(3), stockEnv(60)).Plots[0][2]; got != 4 {
		t.Errorf("%v", got)
	}
}

// A value that a parameter cannot mean is told of where it stands. The script
// runs all the same, and stops, with the same words, only where such a call
// is reached and cannot be done.
func TestArgumentTypes(t *testing.T) {
	bars := testBars(12)
	for _, c := range []struct{ line, want, stop string }{
		{`ta.sma("a", 3)`, "3:8 ta.sma 的参数 source 要是数值", "source"},
		{`ta.sma(close, "3")`, "3:15 ta.sma 的参数 length 要是数值", "length"},
		{`ta.sma(close, color.red)`, "3:15 ta.sma 的参数 length 要是数值", ""},
		{`ta.highest(high, "a")`, "3:18 ta.highest 的参数 length 要是数值", "length"},
		{`matrix.new<float>(2, 2).get("a", 0)`, "3:29 matrix.get 的参数 row 要是数值", "row"},
		{`box.delete(label.new(bar_index, high))`, "3:12 box.delete 的参数 id 要是 box", ""},
		{`label.new(bar_index, high, "a", color = "red")`, "3:41 label.new 的参数 color 要是颜色", ""},
		{`label.new(bar_index, high).foo()`, "3:28 Chartwick 还不支持 label.foo，会被跳过", ""},
		{`strategy.entry("L", strategy.long)`, "3:1 strategy.entry 只能用在策略里：把开头的 indicator() 换成 strategy()", ""},
	} {
		for _, never := range []bool{false, true} {
			src, want := "//@version=6\nindicator(\"t\")\n"+c.line+"\nplot(close)\n", c.want
			if never {
				src = "//@version=6\nindicator(\"t\")\nif close < 0\n    " + c.line + "\nplot(close)\n"
				line, rest, _ := strings.Cut(want, ":")
				col, msg, _ := strings.Cut(rest, " ")
				n, _ := strconv.Atoi(col)
				l, _ := strconv.Atoi(line)
				want = fmt.Sprintf("%d:%d %s", l+1, n+4, msg)
			}
			p, err := Compile(src)
			if err != nil {
				t.Errorf("%s: %v", c.line, err)
				continue
			}
			told := []string{}
			for _, w := range p.Warnings {
				told = append(told, fmt.Sprintf("%d:%d %s", w.Line, w.Col, w.Msg))
			}
			if !slices.Contains(told, want) {
				t.Errorf("%s: %q, want %s", c.line, told, want)
			}
			m := p.Run(nil, bars, nil, 0, stockEnv(60))
			if c.stop == "" || never {
				if m.Err != nil || m.Plots[0][11] != bars[11].C {
					t.Errorf("%s: %v", c.line, m.Err)
				}
				continue
			}
			var e *RunError
			if !errors.As(m.Err, &e) || e.Line != 3 || !strings.HasSuffix(want, e.Msg) {
				t.Errorf("%s: %v", c.line, m.Err)
			}
		}
	}
	for _, c := range []struct{ line, want string }{
		{`plot(ta.foo(close))`, "3:6 Chartwick 不认识函数 ta.foo"},
	} {
		_, err := Compile("//@version=6\nindicator(\"t\")\n" + c.line + "\n")
		got := ""
		if list := Errors(err); len(list) > 0 {
			got = fmt.Sprintf("%d:%d %s", list[0].Line, list[0].Col, list[0].Msg)
		}
		if got != c.want {
			t.Errorf("%s: %s, want %s", c.line, got, c.want)
		}
	}
}

// Whatever is given for any parameter, the engine itself never fails.
func TestAnythingForAnyParameter(t *testing.T) {
	bars, ran := testBars(12), 0
	for _, s := range Signatures() {
		if slices.Contains([]string{"indicator", "strategy", "library", "runtime.error"}, s.Name) {
			continue
		}
		head := "//@version=6\nindicator(\"t\")\ntype P\n    int q\n"
		if strings.HasPrefix(s.Name, "strategy.") {
			head = strings.Replace(head, "indicator", "strategy", 1)
		}
		for i := range s.Params {
			for _, w := range []string{`"zz"`, "color.aqua", "array.from(1.0, 2.0)", "label.new(bar_index, high)", "P.new(1)"} {
				args := make([]string, len(s.Params))
				for j := range args {
					args[j] = "close"
				}
				args[i] = w
				call := s.Name + "(" + strings.Join(args, ", ") + ")"
				p, err := Compile(head + call + "\nplot(close)\n")
				if err == nil {
					ran++
					err = p.Run(nil, bars, nil, 0, stockEnv(60)).Err
				}
				if err != nil && strings.Contains(err.Error(), "runtime error") {
					t.Errorf("%s: %v", call, err)
				}
				if e, ok := err.(*RunError); ok && e.Zh == "" || p == nil && Errors(err)[0].Zh == "" {
					t.Errorf("%s: no Chinese for %v", call, err)
				}
			}
		}
	}
	if ran < 1000 {
		t.Errorf("only %d ran", ran)
	}
}

func TestInputOptionsByPlace(t *testing.T) {
	p, err := Compile(`//@version=6
indicator("t")
a = input.int(5, "A", [5, 8], "tip", group = "g")
b = input.float(1.5, "B", [1.5, 2.5])
c = input.session("0930-1600", "C", ["0930-1600", "0000-0000"])
d = input.int(3, "D", 1, 9, 2)
plot(a + b + d)
`)
	if err != nil {
		t.Fatal(err)
	}
	in := p.Inputs
	if len(in) != 4 || !slices.Equal(in[0].NumOptions, []float64{5, 8}) || in[0].Tooltip != "tip" || in[0].Group != "g" || !slices.Equal(in[1].NumOptions, []float64{1.5, 2.5}) ||
		!slices.Equal(in[2].Options, []string{"0930-1600", "0000-0000"}) || in[3].Min != 1 || in[3].Max != 9 || in[3].Step != 2 {
		t.Errorf("%+v", in)
	}
	if got := p.Run(nil, testBars(2), nil, 0, stockEnv(60)).Plots[0][1]; got != 9.5 {
		t.Errorf("%v", got)
	}
}

// Each warning is looked for among those before it, and a page shows them all.
func TestWarningsHaveAnEnd(t *testing.T) {
	src := "//@version=6\nindicator(\"t\")\nplot(close)\n" + strings.Repeat("bgcolor(\"\")\n", 3000) +
		"x = request.security(\"A\", \"D\", ta.sma(close, color.red))\n"
	p, err := Compile(src)
	if err != nil {
		t.Fatal(err)
	}
	if n := len(p.Warnings); n != maxWarnings {
		t.Errorf("%d warnings", n)
	}
}
