package pine

import (
	"strings"
	"testing"

	"candle/lang"
)

func TestAdvice(t *testing.T) {
	lang.Set("en")
	defer lang.Set("")
	for src, want := range map[string]string{
		"x = na\nplot(close)":                                                                               "4 x = na does not say",
		"float x = na\nvar label y = na\nplot(close)":                                                       "",
		"enum e\n    a = \"x\"\n    b = \"x\"\nplot(close)":                                                 "6 Two members of the enum e are called \"x\"",
		"enum e\n    a\n    b = \"a\"\nplot(close)":                                                         "6 Two members",
		"const int A = 1\nA := 2\nplot(A)":                                                                  "5 A is declared const",
		"int A = 1\nA := 2\nplot(A)":                                                                        "",
		"n = 0\nf() =>\n    n += 1\n    n\nplot(f())":                                                       "6 The function f changes the variable n",
		"f(x) =>\n    x := x + 1\n    x\nplot(f(1))":                                                        "5 The function f changes its parameter x",
		"f(x) =>\n    y = x\n    if y > 1\n        y := 1\n    y\nplot(f(1))":                               "",
		"x = 0.0\nif close > open\n    x := ta.sma(close, 3)\nplot(x)":                                      "6 ta.sma works on values of bars before",
		"x = close > open ? ta.ema(close, 3) : 0\nplot(x)":                                                  "4 ta.ema works",
		"x = close > open and ta.rising(close, 3)\nplot(x ? 1 : 0)":                                         "4 ta.rising works",
		"x = ta.rising(close, 3) and close > open\nplot(x ? 1 : 0)":                                         "",
		"back(s) => s[1]\nx = 0.0\nfor i = 0 to 2\n    x += back(close)\nplot(x)":                           "7 back works",
		"same(s) => s + 1\nx = 0.0\nfor i = 0 to 2\n    x += same(close) + math.max(1, 2)\nplot(x)":         "",
		"x = 0.0\nif close > open\n    x := 1\nelse if ta.cross(close, open)\n    x := 2\nplot(x)":          "7 ta.cross works",
		"if close\n    log.info(\"x\")\nplot(close)":                                                        "4 In version 6 a condition is a bool, and this is float",
		"x = bar_index and close > 1\nplot(x ? 1 : 0)":                                                      "4 In version 6 a condition is a bool, and this is int",
		"if barstate.islast and not na(close) or (close > 1)\n    log.info(\"x\")\nplot(close > 2 ? 1 : 0)": "",
		// The past of a price or of a global variable is the same wherever it is read.
		"up = close > open\nback(n) => close[n] + (up[n] ? 1 : 0)\nif up\n    log.info(\"{0}\", back(2))\nplot(1)": "",
		// A setting is the same on every bar: the call runs on all of them or on none.
		"on = input.bool(true)\nn = input.int(3) + 1\nx = on ? ta.atr(n) : close\nif on and n > 2\n    x := ta.sma(close, 3)\nplot(x)":                                                          "",
		"ma(s, n, kind) =>\n    switch kind\n        \"EMA\" => ta.ema(s, n)\n        => ta.sma(s, n)\nk = input.string(\"EMA\")\nplot(ma(close, 3, k) + ma(kind = \"SMA\", s = close, n = 4))": "",
		"ma(s, n, kind) => kind == \"EMA\" ? ta.ema(s, n) : ta.sma(s, n)\nplot(ma(close, 3, close > open ? \"EMA\" : \"SMA\"))":                                                                 "4 ta.ema works",
		"on = input.bool(true)\nif close > 2\n    on := false\nplot(on ? ta.atr(3) : close)":                                                                                                    "7 ta.atr works",
		"plot(timeframe.isdaily ? ta.atr(3) : syminfo.type == \"stock\" ? ta.atr(4) : close)":                                                                                                   "",
		"b = str.contains(\"a\", \"b\")\nplot(b or array.from(true).get(0) ? 1 : 0)":                                                                                                            "",
		"a = input.int(1, \"A\", inline = \"q\")\nb = input.int(2, \"B\", inline = \"q\")\nc = input.int(2, \"C\", inline = \"q\")\nplot(a + b + c)":                                            "5 Several inputs with inline \"q\"",
		"a = input.int(1, inline = \"q\")\nb = input.int(2, inline = \"q\")\nplot(a + b)":                                                                                                       "5 Several inputs", // a title left out is the name
		"a = input.int(1, \"A\", inline = \"q\")\nb = input.int(2, \"\", inline = \"q\")\nc = input.int(2, \"C\", inline = \"q\", group = \"G\")\nplot(a + b + c)":                              "",
		"plot(close == na ? 1 : 0)":            "4 Do not compare with na by ==",
		"string s = na\nplot(s != na ? 1 : 0)": "5 Do not compare with na by !=",
	} {
		s, err := Compile("//@version=6\nindicator(\"t\")\n\n" + src + "\n")
		if err != nil {
			t.Errorf("%v in\n%s", err, src)
			continue
		}
		var got []string
		for _, w := range s.Warnings {
			got = append(got, strings.TrimSpace(strings.Join([]string{string(rune('0' + w.Line)), w.Msg}, " ")))
		}
		if all := strings.Join(got, "\n"); want == "" && all != "" || !strings.HasPrefix(all, want) || len(got) > 1 && !strings.Contains(src, "ma(close, 3, close") {
			t.Errorf("told %q, want %q in\n%s", got, want, src)
		}
	}
}

// Called on some bars only, a function sees the values of those.
func TestCalledNowAndThen(t *testing.T) {
	_, m := run(t, `//@version=6
indicator("x")
back(s) => s[1]
x = float(na)
if bar_index % 3 == 0
    x := back(bar_index)
plot(x)
y = float(na)
if bar_index % 2 == 0
    y := ta.sma(bar_index, 3)
plot(y)
`, testBars(12))
	checkPlot(t, m, 0, na, na, na, 0, na, na, 3, na, na, 6, na, na)
	checkPlot(t, m, 1, na, na, na, na, 2, na, 4, na, 6, na, 8, na)
}

// What gives no number is not one.
func TestNothingAsAnArgument(t *testing.T) {
	for _, src := range []string{
		"ln = line.new(0, 1, 2, 3)\nplot(math.pow(2, line.set_y1(ln, 2)))",
		"plot(math.sum(close, ta.macd(close, 3, 6, 4)))",
		"plot(ta.highest(ta.bb(close, 3, 2)))",
		"ln = line.new(0, 1, 2, 3)\nplot(math.max(1, 2, line.set_y1(ln, 2)))",
		"m = matrix.new<float>(2, 2, 1)\nplot(matrix.submatrix(m, ta.vwap(close, false, 2)).rows())",
		"a = array.from(1, ta.bb(close, 3, 2))\nplot(a.size())",
		"a = array.new<float>(2)\na.push(ta.bb(close, 3, 2))\nplot(a.size())",
		"label.new(bar_index, ta.bb(close, 3, 2))\nplot(1)",
	} {
		if _, err := Compile("//@version=6\nindicator(\"t\")\n" + src + "\n"); err == nil || Errors(err)[0].Col < 2 {
			t.Errorf("%v of\n%s", err, src)
		}
	}
}
