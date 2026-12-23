package pine

import (
	"fmt"
	"strings"
	"testing"
)

// say runs body, statements of a version 6 indicator, on five bars closing
// at 1 to 5, and gives what log.info said on the last one, a line each.
func say(t *testing.T, body string) string { t.Helper(); return sayV(t, 6, body) }

func sayV(t *testing.T, version int, body string) string {
	t.Helper()
	src := fmt.Sprintf("//@version=%d\nindicator(\"t\")\n%s\nplot(close)\n", version, strings.Trim(body, "\n"))
	s, err := Compile(src)
	if err != nil {
		for _, e := range Errors(err) {
			t.Errorf("%d:%d: %s", e.Line, e.Col, e.Msg)
		}
		t.Fatalf("in:\n%s", body)
	}
	bars := closes(1, 2, 3, 4, 5)
	m := s.Run(nil, bars, nil, 0, testEnv)
	if m.Err != nil {
		t.Fatalf("%v in:\n%s", m.Err, body)
	}
	var out []string
	for _, l := range m.Logs {
		if l.Bar == len(bars)-1 {
			out = append(out, l.Msg)
		}
	}
	return strings.Join(out, "\n")
}

// exprs checks expressions of text, one a line: expression ⇒ what it gives.
func exprs(t *testing.T, before, table string) {
	t.Helper()
	for _, line := range strings.Split(strings.TrimSpace(table), "\n") {
		x, want, ok := strings.Cut(strings.TrimSpace(line), " ⇒ ")
		if !ok {
			x, want = strings.TrimSuffix(strings.TrimSpace(line), " ⇒"), ""
		}
		t.Run(x, func(t *testing.T) {
			t.Helper()
			want := strings.ReplaceAll(want, "¶", "\n")
			if got := say(t, before+"\nlog.info("+x+")"); got != want {
				t.Errorf("%s: %q, want %q", x, got, want)
			}
		})
	}
}

func fails(t *testing.T, version int, body, want string) {
	t.Helper()
	src := fmt.Sprintf("//@version=%d\nindicator(\"t\")\n%s\nplot(close)\n", version, strings.Trim(body, "\n"))
	s, err := Compile(src)
	if err == nil {
		err = s.Run(nil, closes(1, 2, 3, 4, 5), nil, 0, testEnv).Err
	}
	if err == nil || !strings.Contains(err.Error(), want) {
		t.Errorf("%q: %v, want %q", body, err, want)
	}
}

func TestTextFunctions(t *testing.T) {
	exprs(t, "", `
str.tostring(1.5) ⇒ 1.5
str.tostring(1234567.123456789) ⇒ 1234567.123456789
str.tostring(2) ⇒ 2
str.tostring(1.006, "#.##") ⇒ 1.01
str.tostring(1234.5, "#,###.00") ⇒ 1,234.50
str.tostring(0.256, "#.#%") ⇒ 25.6%
str.tostring(true) ⇒ true
str.tostring(close > 3) ⇒ true
str.tostring(int(na)) ⇒ NaN
str.tostring(array.from(1, 2, 3)) ⇒ [1, 2, 3]
str.tostring(array.from("a", "b")) ⇒ [a, b]
str.tostring(matrix.new<float>(2, 2, 1.5)) ⇒ [1.5, 1.5]¶[1.5, 1.5]
str.format("{0} and {1}", 1, "x") ⇒ 1 and x
str.format("{0}", 1234.5678) ⇒ 1,234.568
str.format("{0,number,#.##}", 1.239) ⇒ 1.24
str.format("{0,number,integer}", 1234.6) ⇒ 1,235
str.format("{0,number,currency}", 1340000) ⇒ $1,340,000.00
str.format("{0,number,percent}", 0.5) ⇒ 50%
str.format("it''s {0}", 1) ⇒ it's 1
str.format("'{0}' {0}", 7) ⇒ {0} 7
str.format("{1} {0}", 1) ⇒ {1} 1
str.format("{0,date,yyyy-MM-dd}", 1700000000000) ⇒ 2023-11-14
str.format("{0,date,HH:mm:ss}", 1700000000000) ⇒ 22:13:20
str.format("{0,time,HH:mm}", 1700000000000) ⇒ 22:13
str.format("{0}", close > 3) ⇒ true
str.format("{0}", array.from(1, 2)) ⇒ [1, 2]
str.tostring(str.length("héllo")) ⇒ 5
"" + "a" + "b" ⇒ ab
str.tostring(str.length("hello")) ⇒ 5
str.upper("abc") + str.lower("DEF") ⇒ ABCdef
str.trim("  a b\t") ⇒ a b
str.repeat("ab", 3, ",") ⇒ ab,ab,ab
str.repeat("ab", 0) ⇒
str.replace("aXbXc", "X", "-") ⇒ a-bXc
str.replace("aXbXc", "X", "-", 1) ⇒ aXb-c
str.replace_all("aXbXc", "X", "-") ⇒ a-b-c
str.substring("abcdef", 2) ⇒ cdef
str.substring("abcdef", 1, 3) ⇒ bc
str.tostring(str.pos("abcabc", "c")) ⇒ 2
str.tostring(str.pos("abc", "z")) ⇒ NaN
str.tostring(str.contains("abc", "bc")) ⇒ true
str.tostring(str.startswith("abc", "ab")) ⇒ true
str.tostring(str.endswith("abc", "ab")) ⇒ false
str.match("price: 12.5 USD", "[0-9]+\\.[0-9]+") ⇒ 12.5
str.match("abc", "[0-9]+") ⇒
str.tostring(str.split("a,b,c", ",")) ⇒ [a, b, c]
str.split("a,b,c", ",").get(1) ⇒ b
str.tostring(str.split("abc", "").size()) ⇒ 3
str.tostring(str.tonumber("-12.5") + 1) ⇒ -11.5
str.tostring(na(str.tonumber("1x"))) ⇒ true
str.format_time(1700000000000, "yyyy-MM-dd HH:mm:ss", "UTC") ⇒ 2023-11-14 22:13:20
str.format_time(1700000000000, "yyyy-MM-dd'T'HH:mm:ssZ", "UTC+2") ⇒ 2023-11-15T00:13:20+0200
str.format_time(1700000000000, "MMM d, yyyy hh:mm a", "America/New_York") ⇒ Nov 14, 2023 05:13 PM
str.format_time(1700000000000, "EEE", "UTC") ⇒ Tue
"a\nb" ⇒ a¶b
'it\'s' ⇒ it's
`)
}

func TestArraysOfEveryType(t *testing.T) {
	exprs(t, `
enum Mode
    fast = "Fast one"
    slow
type P
    float x
    string name = "none"
a = array.from(3.0, 1.0, 2.0)
s = array.from("b", "c", "a")
b = array.new_bool(3, true)
e = array.from(1, 2, 3, 4, 5)
c = array.new<color>(2, color.red)
array<string> none = na
modes = array.from(Mode.fast, Mode.slow)
ps = array.new<P>()
ps.push(P.new(1.5, "one"))
ps.push(P.new(2.5))
ls = array.new<line>()
ls.push(line.new(0, 1, 2, 3))
`, `
str.tostring(a) ⇒ [3, 1, 2]
str.tostring(a.sum()) ⇒ 6
str.tostring(array.max(a, 1)) ⇒ 2
str.tostring(a.sort_indices()) ⇒ [1, 2, 0]
str.tostring(s) ⇒ [b, c, a]
s.join("-") ⇒ b-c-a
s.first() + s.last() ⇒ ba
str.tostring(s.includes("c")) ⇒ true
str.tostring(s.indexof("a")) ⇒ 2
str.tostring(s.lastindexof("z")) ⇒ -1
str.tostring(b) ⇒ [true, true, true]
str.tostring(b.every()) ⇒ true
str.tostring(e.slice(1, 3)) ⇒ [2, 3]
str.tostring(e.get(-1)) ⇒ 5
str.tostring(e.avg()) ⇒ 3
str.tostring(e.median()) ⇒ 3
str.tostring(e.variance()) ⇒ 2
str.tostring(e.variance(false)) ⇒ 2.5
str.tostring(e.stdev()) ⇒ 1.4142135624
str.tostring(e.range()) ⇒ 4
str.tostring(e.covariance(e)) ⇒ 2
str.tostring(e.percentile_nearest_rank(50)) ⇒ 3
str.tostring(e.percentrank(2)) ⇒ 50
str.tostring(e.standardize()) ⇒ [-1.4142135624, -0.7071067812, 0, 0.7071067812, 1.4142135624]
str.tostring(array.from(-1, 2).abs()) ⇒ [1, 2]
str.tostring(array.from(1, 1, 2, 2, 3).mode()) ⇒ 1
str.tostring(e.binary_search(3)) ⇒ 2
str.tostring(array.from(1, 3, 5).binary_search_leftmost(4)) ⇒ 1
str.tostring(array.from(1, 3, 5).binary_search_rightmost(4)) ⇒ 2
str.tostring(c.get(0) == color.red) ⇒ true
str.tostring(na(none)) ⇒ true
str.tostring(modes.get(0)) ⇒ Fast one
str.tostring(modes.get(1) == Mode.slow) ⇒ true
str.tostring(modes) ⇒ [Fast one, slow]
ps.get(0).name + ps.get(1).name ⇒ onenone
str.tostring(ps.last().x) ⇒ 2.5
str.tostring(ls.get(0).get_y2()) ⇒ 3
`)
	for body, want := range map[string]string{
		"a = array.from(1, 2, 3)\na.push(4)\na.unshift(0)\na.insert(1, 9)\na.remove(2)\na.set(0, 7)\na.reverse()\nlog.info(str.tostring(a))": "[4, 3, 2, 9, 7]",
		"a = array.from(\"b\", \"a\")\na.sort()\na.push(\"c\")\nlog.info(a.pop() + a.shift() + str.tostring(a))":                             "ca[b]",
		"a = array.from(3, 1, 2)\na.sort(order.descending)\nlog.info(str.tostring(a))":                                                       "[3, 2, 1]",
		"a = array.from(1, 2)\nb = a.copy()\nb.set(0, 9)\na.concat(b)\nlog.info(str.tostring(a))":                                            "[1, 2, 9, 2]",
		"a = array.from(1, 2, 3)\nb = a.slice(0, 2)\nb.set(0, 9)\nb.push(7)\nlog.info(str.tostring(a))":                                      "[9, 2, 7, 3]",
		"a = array.new_string(2, \"x\")\na.fill(\"y\", 1)\nlog.info(str.tostring(a))":                                                        "[x, y]",
		"var a = array.new<string>()\na.push(str.tostring(bar_index))\nlog.info(a.join(\",\"))":                                              "0,1,2,3,4",
		"var a = array.new<int>()\na.push(bar_index)\nif a.size() > 3\n    a.shift()\nlog.info(str.tostring(a))":                             "[2, 3, 4]",
		"a = array.from(1, 2)\nfor [i, x] in a\n    log.info(\"{0}={1}\", i, x)":                                                             "0=1\n1=2",
		"for x in array.from(\"p\", \"q\")\n    log.info(x)":                                                                                 "p\nq",
		"int[] a = array.new_int(1, 5)\nfloat[] b = array.new_float(1, 5)\nlog.info(str.tostring(a) + str.tostring(b))":                      "[5][5]",
		"f(array<float> xs) => xs.sum()\nlog.info(str.tostring(f(array.from(1.0, 2.5))))":                                                    "3.5",
	} {
		if got := say(t, body); got != want {
			t.Errorf("%q: %q, want %q", body, got, want)
		}
	}
	fails(t, 6, "a = array.from(1, 2)\nx = a.get(2)", "2")
	fails(t, 6, "a = array.from(1, 2)\na.push(\"x\")", "array")
}

func TestMaps(t *testing.T) {
	for body, want := range map[string]string{
		"m = map.new<string, float>()\nm.put(\"a\", 1)\nm.put(\"b\", 2)\nm.put(\"a\", 3)\nlog.info(\"{0} {1} {2}\", m.size(), m.get(\"a\"), m.contains(\"c\"))\nlog.info(str.tostring(m.keys()) + str.tostring(m.values()))":               "2 3 false\n[a, b][3, 2]",
		"m = map.new<int, string>()\nm.put(1, \"one\")\nlog.info(m.get(1))\nlog.info(str.tostring(na(m.get(2))))\nlog.info(m.remove(1))\nlog.info(str.tostring(m.size()))":                                                                 "one\ntrue\none\n0",
		"m = map.new<string, int>()\nm.put(\"x\", 1)\nm.put(\"y\", 2)\nfor [k, v] in m\n    log.info(k + str.tostring(v))":                                                                                                                 "x1\ny2",
		"var m = map.new<int, int>()\nm.put(bar_index % 2, bar_index)\nlog.info(str.tostring(m.values()))":                                                                                                                                 "[4, 3]",
		"a = map.new<string, int>()\na.put(\"x\", 1)\nb = a.copy()\nb.put(\"x\", 2)\nb.put(\"z\", 3)\nlog.info(str.tostring(a.get(\"x\")))\na.put_all(b)\nlog.info(str.tostring(a.values()))\na.clear()\nlog.info(str.tostring(a.size()))": "1\n[2, 3]\n0",
		"m = map.new<color, bool>()\nm.put(color.red, true)\nlog.info(str.tostring(m.get(color.red)))":                                                                                                                                     "true",
		"type P\n    float x\nm = map.new<string, P>()\nm.put(\"p\", P.new(4))\nlog.info(str.tostring(m.get(\"p\").x))":                                                                                                                    "4",
		"m = map.new<string, int>()\nprev = m.put(\"k\", 5)\nagain = m.put(\"k\", 6)\nlog.info(\"{0} {1}\", na(prev), again)":                                                                                                              "true 5",
		"type Bag\n    map<string, float> of\nb = Bag.new(map.new<string, float>())\nb.of.put(\"a\", 2)\nlog.info(str.tostring(b.of.get(\"a\")))":                                                                                          "2",
	} {
		if got := say(t, body); got != want {
			t.Errorf("%q: %q, want %q", body, got, want)
		}
	}
	fails(t, 6, "m = map.new<string, int>()\nm.put(1, 1)", "map")
}

func TestMatrices(t *testing.T) {
	exprs(t, `
m = matrix.new<float>(2, 2, 0)
m.set(0, 0, 1)
m.set(0, 1, 2)
m.set(1, 0, 3)
m.set(1, 1, 4)
k = matrix.new<int>()
k.add_row(0, array.from(2, 0, 1))
k.add_row(1, array.from(1, 3, 2))
k.add_row(2, array.from(1, 1, 1))
`, `
str.tostring(m) ⇒ [1, 2]¶[3, 4]
str.tostring(m.get(1, 0)) ⇒ 3
str.tostring(m.det()) ⇒ -2
str.tostring(m.inv()) ⇒ [-2, 1]¶[1.5, -0.5]
str.tostring(m.transpose()) ⇒ [1, 3]¶[2, 4]
str.tostring(m.trace()) ⇒ 5
str.tostring(m.rank()) ⇒ 2
str.tostring(m.mult(m)) ⇒ [7, 10]¶[15, 22]
str.tostring(m.mult(2)) ⇒ [2, 4]¶[6, 8]
str.tostring(m.mult(array.from(1, 1))) ⇒ [3, 7]
str.tostring(matrix.sum(m, m)) ⇒ [2, 4]¶[6, 8]
str.tostring(m.diff(1)) ⇒ [0, 1]¶[2, 3]
str.tostring(m.pow(2)) ⇒ [7, 10]¶[15, 22]
str.tostring(m.kron(m).get(3, 3)) ⇒ 16
str.tostring(m.avg()) ⇒ 2.5
str.tostring(m.max()) + str.tostring(m.min()) + str.tostring(m.median()) ⇒ 412.5
str.tostring(m.row(1)) + str.tostring(m.col(1)) ⇒ [3, 4][2, 4]
str.tostring(m.rows()) + str.tostring(m.columns()) + str.tostring(m.elements_count()) ⇒ 224
str.tostring(m.is_square()) + str.tostring(m.is_zero()) + str.tostring(m.is_symmetric()) ⇒ truefalsefalse
str.tostring(m.submatrix(0, 1, 1, 2)) ⇒ [2]
str.tostring(k.det()) ⇒ 0
str.tostring(k.rank()) ⇒ 2
str.tostring(k) ⇒ [2, 0, 1]¶[1, 3, 2]¶[1, 1, 1]
str.tostring(matrix.new<string>(1, 2, "x")) ⇒ [x, x]
str.tostring(matrix.new<bool>(1, 1, true)) ⇒ [true]
`)
	for body, want := range map[string]string{
		"m = matrix.new<int>(2, 2, 1)\nm.fill(5, 0, 1)\nm.swap_rows(0, 1)\nm.add_col(0, array.from(8, 9))\nlog.info(str.tostring(m))\nm.remove_row(0)\nm.remove_col(1)\nlog.info(str.tostring(m))":                             "[8, 1, 1]\n[9, 5, 5]\n[9, 5]",
		"m = matrix.new<int>(2, 3, 1)\nm.reshape(3, 2)\nlog.info(str.tostring(m.rows()))\nn = m.copy()\nn.set(0, 0, 7)\nm.concat(n)\nlog.info(str.tostring(m.rows()) + str.tostring(m.get(3, 0)) + str.tostring(m.get(0, 0)))": "3\n671",
		"m = matrix.new<float>(3, 1)\nm.set(0, 0, 2)\nm.set(1, 0, 3)\nm.set(2, 0, 1)\nm.sort(0)\nlog.info(str.tostring(m.col(0)))\nm.reverse()\nlog.info(str.tostring(m.col(0)))":                                              "[1, 2, 3]\n[3, 2, 1]",
		"m = matrix.new<int>(2, 2, 3)\nfor row in m\n    log.info(str.tostring(row))":                                                                                                                                          "[3, 3]\n[3, 3]",
		"var m = matrix.new<int>(1, 1, 0)\nm.set(0, 0, m.get(0, 0) + 1)\nlog.info(str.tostring(m.get(0, 0)))":                                                                                                                  "5",
		"m = matrix.new<float>(2, 2, 0)\nm.set(0, 0, 2)\nm.set(1, 1, 3)\nlog.info(str.tostring(m.eigenvalues()))":                                                                                                              "[3, 2]",
	} {
		if got := say(t, body); got != want {
			t.Errorf("%q: %q, want %q", body, got, want)
		}
	}
	fails(t, 6, "m = matrix.new<float>(2, 2, 0)\nx = m.get(2, 0)", "2")
}
