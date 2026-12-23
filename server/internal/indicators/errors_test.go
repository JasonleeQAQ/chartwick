package indicators

import (
	"context"
	"strings"
	"testing"
	"time"
	"unicode"
)

func hasHan(s string) bool {
	return strings.ContainsFunc(s, func(r rune) bool { return unicode.Is(unicode.Han, r) })
}

// What the engine says goes out in English with the Chinese beside it; the
// words of a script are left as they are.
func TestErrorsInBothLanguages(t *testing.T) {
	eng := newTestEngine(t, makeOscillatingBars(50, 1_700_000_000_000, 86_400_000), time.Second)
	for _, c := range []struct{ body, kind, en, zh string }{
		{"plot(ta.nope(close))", "compile", "Chartwick does not know the function ta.nope", "Chartwick 不认识函数 ta.nope"},
		{"a = array.from(1, 2)\nplot(array.get(a, 5))", "runtime", "Array index 5", "数组下标 5 超出范围（数组有 2 个元素）"},
		{"m = matrix.new<float>(1, 1)\nplot(matrix.get(m, 0, 4))", "runtime", "column 4", "矩阵的列 4 超出范围（一共 1）"},
		{"runtime.error(\"mine\")", "runtime", "mine", ""},
	} {
		_, serr, err := eng.Run(context.Background(), RunRequest{Source: "//@version=6\nindicator(\"t\")\n" + c.body + "\n", Symbol: "NASDAQ:AAPL", TF: "1D"})
		if err != nil || serr == nil {
			t.Errorf("%s: %v %v", c.body, serr, err)
			continue
		}
		if serr.Kind != c.kind || !strings.Contains(serr.Message, c.en) || hasHan(serr.Message) || serr.Zh != c.zh {
			t.Errorf("%s: %+v", c.body, serr)
		}
		if c.kind == "compile" && serr.Errors[0].Zh != c.zh {
			t.Errorf("%s: %+v", c.body, serr.Errors)
		}
	}
	r, err := eng.Check(context.Background(), "//@version=6\nindicator(\"t\")\nplot(ta.sma(close, color.red))\n")
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Warnings) != 1 || r.Warnings[0].Message != "ta.sma's argument length must be a number" || r.Warnings[0].Zh != "ta.sma 的参数 length 要是数值" || r.Warnings[0].Line != 3 {
		t.Errorf("%+v", r.Warnings)
	}
	if e := outOfTime(2 * time.Second); hasHan(e.Message) || !hasHan(e.Zh) {
		t.Errorf("%+v", e)
	}
}
