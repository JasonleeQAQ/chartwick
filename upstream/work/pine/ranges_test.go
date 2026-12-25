package pine

import "testing"

func TestWhereAScriptReadsTheRange(t *testing.T) {
	const head = "//@version=6\nindicator(\"x\")\n"
	for src, line := range map[string]int{
		"plot(close)":                                   0,
		"plot(ta.sma(close, 5))":                        0,
		"plot(ta.highest(close, 5))":                    0,
		"plot(ta.rsi(open, 5) + volume)":                0,
		"plot(high)":                                    3,
		"a = 1\nplot(low[1])":                           4,
		"plot(hl2)":                                     3,
		"plot(hlc3)":                                    3,
		"plot(ohlc4)":                                   3,
		"plot(ta.tr)":                                   3,
		"plot(ta.tr(true))":                             3,
		"plot(close)\nplot(ta.atr(10))":                 4,
		"plot(ta.highest(5))":                           3,
		"plot(ta.vwap)":                                 3,
		"plot(ta.wad)":                                  3,
		"[a, b] = ta.supertrend(3, 10)\nplot(a)":        3,
		"[a, b, c] = ta.dmi(5, 5)\nplot(a)":             3,
		"plot(ta.sar(0.02, 0.02, 0.2))":                 3,
		"plot(request.security(\"X\", \"5\", close))":   0,
		"plot(request.security(\"X\", \"5\", ta.tr))":   3,
		"f() =>\n    ta.atr(5)\nplot(close)\nplot(f())": 4,
		"s = input.source(hl2)\nplot(s)":                3,
	} {
		s, err := Compile(head + src)
		if err != nil {
			t.Errorf("%s: %v", src, err)
			continue
		}
		got := 0
		if s.ReadsRange != nil {
			got = s.ReadsRange.Line
		}
		if got != line {
			t.Errorf("%q: line %d, want %d", src, got, line)
		}
	}
}
