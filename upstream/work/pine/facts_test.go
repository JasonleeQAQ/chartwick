package pine

import "testing"

// What the platform gives where the reference is silent, as others have
// measured it there (see docs/UPSTREAM.md).

func TestNumbersAsText(t *testing.T) {
	exprs(t, "", `
str.tostring(0.1 + 0.2) ⇒ 0.3
str.tostring(math.pi) ⇒ 3.1415926536
str.tostring(-2.5) ⇒ -2.5
str.tostring(123456789012.0) ⇒ 123456789012
str.tostring(0.5, "#.00") ⇒ .50
str.tostring(0.5, "0.00") ⇒ 0.50
str.tostring(0.25, "#.#") ⇒ 0.3
str.tostring(1.005, "#.##") ⇒ 1.01
str.tostring(-1.5, "#.0;(#.0)") ⇒ (1.5)
str.tostring(1.5, "#.0;(#.0)") ⇒ 1.5
str.tostring(10.714, "+0.00;-0.00") ⇒ +10.71
str.tostring(-10.714, "+0.00;-0.00") ⇒ -10.71
str.tostring(1234567.891, "#,##0.0") ⇒ 1,234,567.9
str.tostring(0.1234, "#.##%") ⇒ 12.34%
str.tostring(float(na), "#.##") ⇒ NaN
str.tostring(1234567, format.volume) ⇒ 1.235M
str.format("{0,number,#.#}", 0.25) ⇒ 0.2
str.format("{0,number,#.#}", 0.35) ⇒ 0.3
str.format("{0,number,000.0}", 7) ⇒ 007.0
str.format("{0} {5}", 1) ⇒ 1 {5}
str.format("{0}", array.from(1.0, 2.5)) ⇒ [1.0, 2.5]
str.format("{0}", array.from(1, 2)) ⇒ [1, 2]
str.replace("aaa", "aa", "-", 1) ⇒ a-
str.replace("abc", "", "-", 4) ⇒ abc-
str.tostring(str.split("", "").size()) ⇒ 1
str.tostring(math.round(2.5)) ⇒ 3
str.tostring(math.round(-2.5)) ⇒ -3
str.tostring(math.round(1.005, 2)) ⇒ 1.01
str.tostring(math.round(1234.5678, 0)) ⇒ 1235
`)
}

func TestTimesAsText(t *testing.T) {
	exprs(t, "day = 1700000000000 // a Tuesday\neve = timestamp(\"UTC\", 2024, 12, 30)", `
str.format_time(day, "u E EEEE", "UTC") ⇒ 2 Tue Tuesday
str.format_time(day, "w W F D", "UTC") ⇒ 46 3 2 318
str.format_time(day, "G yy yyyy", "UTC") ⇒ AD 23 2023
str.format_time(eve, "yyyy Y w", "UTC") ⇒ 2024 2025 1
str.format_time(day, "z", "UTC") ⇒ GMT
str.format_time(day, "z", "America/New_York") ⇒ EST
str.format_time(day, "zzzz", "America/New_York") ⇒ Eastern Standard Time
str.format_time(day, "z Z", "UTC+3") ⇒ GMT+03:00 +0300
str.format_time(day, "XXX", "UTC") ⇒ Z
str.format_time(day, "X XX XXX", "UTC-5") ⇒ -05 -0500 -05:00
str.format_time(day, "k K h H", "UTC") ⇒ 22 10 10 22
str.format_time(day, "''yy 'o''clock'", "UTC") ⇒ '23 o'clock
`)
	fails(t, 6, "log.info(str.format_time(time, \"yyyy-MM-ddTHH:mm\", \"UTC\"))", "T 没有意义")
}

func TestCellsOutsideATable(t *testing.T) {
	for _, call := range []string{"cell(2, 0, \"x\")", "cell(0, 2, \"x\")", "cell_set_text(-1, 0, \"x\")"} {
		fails(t, 6, "t = table.new(position.top_right, 2, 2)\nt."+call, "表格有 2 列 2 行")
	}
}

func TestArraysAtTheirEdges(t *testing.T) {
	exprs(t, `
a = array.from(10, 20, 20, 20, 30, 40)
n = array.from(3.0, na, 1.0, 2.0)
none = array.new<float>()
one = array.from(5.0)
left(x) => str.tostring(a.binary_search_leftmost(x))
right(x) => str.tostring(a.binary_search_rightmost(x))
`, `
left(5) + left(10) + left(15) + left(20) + left(25) + left(30) + left(40) + left(45) ⇒ 00013455
right(5) + right(10) + right(15) + right(20) + right(25) + right(30) + right(40) + right(45) ⇒ 00134456
str.tostring(array.new<bool>().every()) ⇒ false
str.tostring(array.new<bool>().some()) ⇒ false
str.tostring(n.max()) + str.tostring(n.min()) + str.tostring(n.sum()) + str.tostring(n.avg()) ⇒ 3162
str.tostring(n.max(1)) + str.tostring(n.max(2)) + str.tostring(n.max(3)) + str.tostring(n.max(4)) ⇒ 211NaN
str.tostring(n.min(1)) + str.tostring(n.min(2)) + str.tostring(n.min(3)) + str.tostring(n.min(4)) ⇒ 233NaN
str.tostring(array.from(na, na, 5, 1).sort_indices()) ⇒ [3, 2, 0, 1]
str.tostring(none.percentile_linear_interpolation(50)) ⇒ NaN
str.tostring(none.avg()) + str.tostring(none.max()) + str.tostring(none.stdev()) ⇒ NaNNaNNaN
str.tostring(one.percentrank(0)) ⇒ NaN
str.tostring(a.slice(1, 1).size()) ⇒ 0
str.tostring(na(a.get(int(na)))) ⇒ true
str.tostring(n.standardize().size()) ⇒ 4
`)
	for body, want := range map[string]string{
		"a = array.from(3.0, na, 1.0)\na.sort()\nlog.info(str.tostring(a))":                            "[1, 3, NaN]",
		"a = array.from(3.0, na, 1.0)\na.sort(order.descending)\nlog.info(str.tostring(a))":            "[NaN, 3, 1]",
		"a = array.from(\"b\", na, \"a\")\na.sort()\nlog.info(str.tostring(na(a.first())) + a.last())": "trueb",
		"a = array.from(1, 2)\na.insert(int(na), 3)\nlog.info(str.tostring(a))":                        "[1, 2, 3]",
		"a = array.from(1, 2)\na.set(int(na), 3)\nlog.info(str.tostring(a))":                           "[1, 2]",
		"a = array.from(1, 2)\nx = a.remove(int(na))\nlog.info(str.tostring(a) + str.tostring(x))":     "[1, 2]NaN",
		"a = array.from(1, 2, 3)\na.fill(0, 1, int(na))\nlog.info(str.tostring(a))":                    "[1, 0, 0]",
	} {
		if got := say(t, body); got != want {
			t.Errorf("%q: %q, want %q", body, got, want)
		}
	}
	for _, call := range []string{"slice(0, 10)", "slice(-1, 2)", "slice(3, 1)", "percentile_linear_interpolation(101)", "insert(9, 1)", "fill(0, 0, 9)", "percentrank(-1)", "get(7)", "set(-7, 1)"} {
		fails(t, 6, "a = array.from(1, 2, 3)\na."+call, "")
	}
}

// How long a bar is tells what the timeframe is where bars are of several.
func TestTimeframeVariables(t *testing.T) {
	for tf, want := range map[string]string{
		"30S": "30 intraday seconds", "5": "5 intraday minutes", "240": "240 intraday minutes", "D": "1 dwm daily", "3D": "3 dwm daily",
		"W": "1 dwm weekly", "2W": "2 dwm weekly", "M": "1 dwm monthly", "3M": "3 dwm monthly", "12M": "12 dwm monthly",
	} {
		s, err := Compile(`//@version=6
indicator("t")
f(bool on, string s) => on ? " " + s : ""
log.info(str.tostring(timeframe.multiplier) + f(timeframe.isintraday, "intraday") + f(timeframe.isdwm, "dwm") + f(timeframe.isseconds, "seconds") +
   f(timeframe.isminutes, "minutes") + f(timeframe.isdaily, "daily") + f(timeframe.isweekly, "weekly") + f(timeframe.ismonthly, "monthly"))
`)
		if err != nil {
			t.Fatal(err)
		}
		m := s.Run(nil, closes(1), nil, 0, Env{Period: tf, IntervalMs: tfMillis(tf, Env{})})
		if m.Err != nil || len(m.Logs) != 1 || m.Logs[0].Msg != want {
			t.Errorf("%s: %+v %v, want %s", tf, m.Logs, m.Err, want)
		}
	}
}
