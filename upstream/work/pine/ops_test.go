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
		"==":  func(a, b float64) float64 { return boolF(a == b || a != a && b != b) },
		"!=":  func(a, b float64) float64 { return boolF(a != b && (a == a || b == b)) },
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
					if w := f(x, y); !eqNa(row[i], w) {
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
