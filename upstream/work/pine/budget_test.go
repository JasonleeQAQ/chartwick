package pine

import (
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// endless are scripts that never end by themselves, each going round another
// way.
var endless = map[string]string{
	"while":    "i = 0\nwhile true\n    i += 1\nplot(i)\n",
	"empty":    "while true\n    continue\nplot(close)\n",
	"for":      "s = 0.0\nfor i = 0 to 1000000000\n    s += i\nplot(s)\n",
	"nested":   "s = 0\nfor i = 0 to 99999\n    for j = 0 to 99999\n        s += j\nplot(s)\n",
	"function": "f(x) =>\n    float y = x\n    while y >= 0\n        y := y + 1\n    y\nplot(f(1))\n",
	"value":    "s = while true\n    close\nplot(s)\n",
	"array":    "a = array.from(1.0)\nwhile a.size() > 0\n    a.set(0, a.get(0) + 1)\nplot(a.size())\n",
}

// A canceled run stops within the next few hundred steps, whatever goes on.
func TestEndlessCanceled(t *testing.T) {
	for name, body := range endless {
		s, err := Compile("//@version=6\nindicator('x')\n" + body)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		var cancel atomic.Bool
		var at time.Time
		time.AfterFunc(5*time.Millisecond, func() { at = time.Now(); cancel.Store(true) })
		m := s.Run(nil, closes(1, 2, 3), nil, 0, Env{Cancel: &cancel})
		if !errors.Is(m.Err, ErrCanceled) {
			// A loop may also end at its own limit, on a fast machine.
			if m.Err == nil {
				t.Errorf("%s: ended without an error", name)
			}
			continue
		}
		if late := time.Since(at); late > 500*time.Millisecond { // a busy machine
			t.Errorf("%s: stopped %v after it was canceled", name, late)
		}
	}
}

// The budget of steps is counted by statements and passes, so that it does
// not depend on how fast those are: a run stops on the same step always.
func TestStepsCounted(t *testing.T) {
	src := "//@version=6\nindicator('x')\nx = 1\nif close > 1\n    x := 2\nfor i = 0 to 2\n    x += i\nf(a) =>\n    b = a\n    b + 1\nplot(f(x))\n"
	s, err := Compile(src)
	if err != nil {
		t.Fatal(err)
	}
	// Each bar: itself, x =, if, for with 3 passes of one statement, plot
	// with the two of f. On the second, the statement in the if as well.
	need := (1 + 1 + 1 + 1 + 3*2 + 1 + 2) + 1 + (1 + 1 + 1 + 1 + 3*2 + 1 + 2)
	for _, most := range []int64{int64(need) - 1, int64(need)} {
		m := s.Run(nil, closes(1, 2), nil, 0, Env{MaxSteps: most})
		if stopped := errors.Is(m.Err, ErrStepLimit); stopped != (most < int64(need)) {
			t.Errorf("%d steps allowed of %d: %v", most, need, m.Err)
		}
	}
}

// time("abab…", bars_back = -1e300) read the long text on every step, and an
// error with a copy of it each time took gigabytes.
func TestLongTimeframeIsNotRead(t *testing.T) {
	long := strings.Repeat("ab", 3000)
	if n := testing.AllocsPerRun(100, func() { parseTF(long) }); n > 0 {
		t.Errorf("%v allocations", n)
	}
	if n, u, ok := parseTF("10080"); n != 10080 || u != 0 || !ok {
		t.Error("a week in minutes is one")
	}
}
