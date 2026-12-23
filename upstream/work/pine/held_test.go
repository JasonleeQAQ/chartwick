package pine

import (
	"errors"
	"fmt"
	"runtime"
	"runtime/debug"
	"testing"

	"candle/market"
)

// chain makes a chain of n objects on the first bar.
func chain(how string, n int) string {
	return fmt.Sprintf(`type N
    N next
    int at
%s N head = na
if barstate.isfirst
    for i = 1 to 1000
        for j = 1 to %d
            head := N.new(head, nz(head.at) + 1)
`, how, n/1000)
}

func runHeld(t *testing.T, body string, bars []market.Bar) (*Script, *Machine) {
	t.Helper()
	s, err := Compile("//@version=6\nindicator(\"held\")\n" + body)
	if err != nil {
		t.Fatalf("%v in\n%s", err, body)
	}
	return s, s.Run(nil, bars, nil, 0, testEnv)
}

// A chain of objects as long as a script may make it needs no more stack
// than a short one, neither for the sweeps nor where varip goes over the
// updates of a bar; nothing of it is lost.
func TestLongChainsNeedNoStack(t *testing.T) {
	defer debug.SetMaxStack(debug.SetMaxStack(4 << 20))
	const n = 300_000
	for _, how := range []string{"var", "varip"} {
		s, m := runHeld(t, chain(how, n)+`
if barstate.islast
    head := N.new(head, head.at + 1)
int long = 0
if barstate.islast
    N p = head
    for i = 1 to 1000
        for j = 1 to 1000
            if na(p)
                break
            long += 1
            p := p.next
plot(long)
`, closes(1, 2, 3))
		for tick := range 3 {
			want := n + 1.0
			if how == "varip" {
				want += float64(tick)
			}
			if m.Err != nil || m.Plots[0][2] != want {
				t.Fatalf("%s, update %d: %v, %v objects, want %v", how, tick, m.Err, m.Plots[0], want)
			}
			bars := closes(1, 2, 4+float64(tick))
			m = s.Run(m, bars, nil, 2, testEnv)
		}
	}
}

// More than a script may hold ends it with words, whatever holds it, and the
// engine goes on.
func TestHoldsTooMuch(t *testing.T) {
	fill := func(decl, add string) string {
		return "type N\n    float a\n    array<float> b\n" + decl + "\nfor i = 1 to 1000\n    for j = 1 to 100\n        " + add + "\nplot(close)\n"
	}
	many := make([]market.Bar, 40)
	for name, body := range map[string]string{
		"1,200,000 in a var chain":   chain("var", 1_200_000) + "plot(close)\n",
		"2,400,000 in a var chain":   chain("var", 2_400_000) + "plot(close)\n",
		"1,200,000 in a varip chain": chain("varip", 1_200_000) + "plot(close)\n",
		"2,400,000 in a varip chain": chain("varip", 2_400_000) + "plot(close)\n",
		"objects in arrays":          fill("var all = array.new<N>()\nif all.size() > 90000\n    all := array.from(N.new(1, array.new<float>()), N.new(bar_index))\nvar keep = map.new<int, N>()", "x = N.new(i, array.new<float>(3, 0))\n        if keep.size() < 49000\n            keep.put(bar_index * 100000 + i * 100 + j, x)\n        else\n            all.push(N.new(j, array.from(1.0)))\n            all.last().b.push(2)\n            x.b := array.new<float>(900, 1)\n            all.push(x)"),
		"points":                     "type P\n    array<chart.point> at\nvar P[] all = array.new<P>()\nall.push(P.new(array.new<chart.point>()))\nfor i = 1 to 1000\n    for j = 1 to 90\n        all.last().at.push(chart.point.now(j))\nplot(close)\n",
		"matrices":                   "type M\n    matrix<float> of\n    M next\nvar M head = na\nfor i = 1 to 100\n    head := M.new(matrix.new<float>(100, 100, 1.0), head)\nplot(close)\n",
		"empty arrays":               "type A\n    array<int> of\n    A next\nvar A head = na\nfor i = 1 to 1000\n    for j = 1 to 30\n        head := A.new(array.new<int>(), head)\nplot(close)\n",
		"parts of an array":          "type A\n    array<int> of\n    A next\nvar A head = na\nvar all = array.new<int>(10, 1)\nfor i = 1 to 1000\n    for j = 1 to 30\n        head := A.new(all.slice(0, 5), head)\nplot(close)\n",
	} {
		_, m := runHeld(t, body, many)
		var e *RunError
		if !errors.As(m.Err, &e) || !errors.Is(m.Err, ErrAllocLimit) || e.Zh == "" || e.Line == 0 {
			t.Errorf("%s: %#v", name, m.Err)
		}
	}
	if _, m := runHeld(t, chain("var", 1000)+"plot(head.at)\n", closes(1, 2, 3)); m.Err != nil || m.Plots[0][2] != 1000 {
		t.Errorf("a script after those: %v, %v", m.Err, m.Plots)
	}
}

// What a script lets go does not count, however much it is in all: neither
// over the bars nor over the updates of the newest one.
func TestHeldIsNotMade(t *testing.T) {
	s, m := runHeld(t, `type N
    float a
    array<float> b
var last = array.new<N>()
varip int runs = 0
runs += 1
last.clear()
for i = 1 to 100
    for j = 1 to 100
        last.push(N.new(i, array.new<float>(10, j)))
plot(last.size())
`, make([]market.Bar, 60))
	for range 30 {
		if m.Err != nil {
			t.Fatal(m.Err)
		}
		m = s.Run(m, make([]market.Bar, 60), nil, 59, testEnv)
	}
	if m.own.n > 40_000 || m.all != m.inAll() {
		t.Errorf("counted %v, in all %v, by the parts %v", m.own, m.all, m.inAll())
	}
}

// What a script holds at most takes no more room than a host can give.
func TestMostHeld(t *testing.T) {
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	_, m := runHeld(t, chain("var", maxHeld-1000)+"plot(close)\n", closes(1, 2, 3))
	runtime.GC()
	runtime.ReadMemStats(&after)
	if m.Err != nil {
		t.Fatal(m.Err)
	}
	took := int64(after.HeapAlloc) - int64(before.HeapAlloc)
	t.Logf("%d objects: %d MB, counted as %d", m.own.n, took>>20, m.own.bytes>>20)
	if took > 2*maxHeldBytes || took > 3*m.own.bytes {
		t.Errorf("%d bytes are counted as %d", took, m.own.bytes)
	}
	runtime.KeepAlive(m)
}
