package pine

import (
	"fmt"
	"math"
	"strings"
	"testing"

	"candle/market"
)

// Each operator gives the same wherever its operands are: in a register, as
// a constant, a variable and a price are, or worked out by a function.
func TestOperandPlaces(t *testing.T) {
	want := map[string]func(a, b float64) float64{
		"+": func(a, b float64) float64 { return a + b },
		"-": func(a, b float64) float64 { return a - b },
		"*": func(a, b float64) float64 { return a * b },
		"/": func(a, b float64) float64 {
			if b == 0 {
				return nan
			}
			return a / b
		},
		"%": func(a, b float64) float64 {
			if b == 0 {
				return nan
			}
			return math.Mod(a, b)
		},
		"<":   func(a, b float64) float64 { return boolF(a < b) },
		">":   func(a, b float64) float64 { return boolF(a > b) },
		"<=":  func(a, b float64) float64 { return boolF(a <= b) },
		">=":  func(a, b float64) float64 { return boolF(a >= b) },
		"==":  func(a, b float64) float64 { return boolF(a == b) },
		"!=":  func(a, b float64) float64 { return boolF(a < b || a > b) },
		"and": func(a, b float64) float64 { return boolF(truth(a) && truth(b)) },
		"or":  func(a, b float64) float64 { return boolF(truth(a) || truth(b)) },
	}
	values := []float64{0, 1, -2.5, 3, nan}
	// open is the left value on a bar, close the right one, above 1000 for na.
	var bars []market.Bar
	for _, a := range values {
		for _, b := range values {
			bars = append(bars, market.Bar{T: int64(len(bars)) * 60_000, O: nzOr(a, 2000), C: nzOr(b, 2000)})
		}
	}
	for _, version := range []int{5, 6} {
		for op, f := range want {
			// The operands, on both sides: a variable and a call, then
			// constants with either.
			cast, shown, constants := "%s", "plot(%s %s %s ? 1 : 0)\n", values
			switch op {
			case "+", "-", "*", "/", "%":
				shown = "plot(%s %s %s)\n"
			case "and", "or":
				cast, constants = "bool(%s)", nil
			}
			cast = strings.ReplaceAll(cast, "%s", "f(%s)")
			left, right := fmt.Sprintf(cast, "open"), fmt.Sprintf(cast, "close")
			src := fmt.Sprintf("//@version=%d\nindicator('x')\nf(float v) => v > 1000 ? na : v\nc = %s\nd = %s\n", version, left, right)
			for _, l := range []string{"c", left} {
				for _, r := range []string{"d", right} {
					src += fmt.Sprintf(shown, l, op, r)
				}
			}
			for _, v := range constants {
				k := fmt.Sprintf("(%v)", v)
				if v != v {
					k = "float(na)"
				}
				for _, pair := range [][2]string{{k, "d"}, {k, right}, {"c", k}, {left, k}} {
					src += fmt.Sprintf(shown, pair[0], op, pair[1])
				}
			}
			_, m := run(t, src, bars)
			for i := range bars {
				a, b := values[i/len(values)], values[i%len(values)]
				for j, row := range m.Plots {
					x, y := a, b
					if k := j - 4; k >= 0 && k%4 < 2 {
						x = values[k/4]
					} else if k >= 0 {
						y = values[k/4]
					}
					w := f(x, y)
					if !eqNa(row[i], w) {
						t.Errorf("v%d: %v %s %v, form %d: %v, want %v", version, x, op, y, j, row[i], w)
					}
				}
			}
		}
	}
}

// The left operand is read before the right one is worked out, which may
// change what the left one was read from.
func TestOperandOrder(t *testing.T) {
	_, m := run(t, `//@version=6
indicator("x")
type counter
    float n = 0
method up(counter c, float by) =>
    c.n += by
    c.n
c = counter.new()
plot(c.n * 10 + c.up(1))
plot(c.up(1) * 10 + c.n)
plot(c.n - c.up(5))
plot(c.n < c.up(1) ? 1 : 0)
plot((c.n > 100 and c.up(1) > 0) or c.n == c.up(0) ? c.n : -1)
`, closes(1))
	for j, want := range []float64{1, 22, -5, 1, 8} {
		if got := m.Plots[j][0]; got != want {
			t.Errorf("plot %d: %v, want %v", j, got, want)
		}
	}
}

// Numbers are compared as rounded to nine digits after the point, in all forms
// of the operators and with constants on either side.
func TestNearlyTheSame(t *testing.T) {
	cases := []struct {
		a, b string
		want string // of < > <= >= == !=
	}{
		{"0.1 + 0.2", "0.3", "001110"},
		{"1.00000000009", "1.0", "001110"},
		{"1.0", "1.00000000011", "101001"},
		{"-1.00000000009", "-1.0", "001110"},
		{"-1.00000000011", "-1.0", "101001"},
		{"0.0000000001", "0.0", "001110"}, // the distance itself is still the same
		{"0.00000123", "0.00000124", "101001"},
		{"1700000000000", "1700000000001", "101001"},
		{"123456789012.5", "123456789012.6", "101001"},
		{"1e300", "1e300", "001110"},
		{"nz(float(na), na)", "0.0", "000000"},
		{"nz(float(na), na)", "nz(float(na), na)", "000000"},
	}
	for _, c := range cases {
		src := "//@version=6\nindicator('x')\nf(float v) => v + (close - close)\n" +
			"a = f(" + c.a + ")\nb = f(" + c.b + ")\nstring s = ''\n"
		var forms []string
		for _, l := range []string{"a", "f(" + c.a + ")", "(" + c.a + ")"} {
			for _, r := range []string{"b", "f(" + c.b + ")", "(" + c.b + ")"} {
				forms = append(forms, l+" %s "+r)
			}
		}
		for _, form := range forms {
			src += "s := ''\n"
			for _, op := range []string{"<", ">", "<=", ">=", "==", "!="} {
				src += "s += " + strings.Replace(form, "%s", op, 1) + " ? '1' : '0'\n"
			}
			src += "log.info(s)\n"
		}
		_, m := run(t, src, testBars(1))
		if m.Err != nil || len(m.Logs) != len(forms) {
			t.Fatalf("%v: %v, %d logs", c, m.Err, len(m.Logs))
		}
		for i, l := range m.Logs {
			if l.Msg != c.want {
				t.Errorf("%s with %s, %s: %s, want %s", c.a, c.b, forms[i], l.Msg, c.want)
			}
		}
	}
}
