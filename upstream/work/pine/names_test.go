package pine

import (
	"fmt"
	"strings"
	"testing"
)

func TestNamesWithTheirTypes(t *testing.T) {
	src := `//@version=6
indicator("x")
type pivot
    float price
    int at
enum side
    long
    short
n = input.int(14, "Length")
k = 2.5
up = close > open
name = "a" + "b"
c = up ? color.green : color.red
var float[] list = array.new<float>()
m = map.new<string, int>()
var pivot last = na
s = side.long
var label l = na
p = plot(close)
[mid, top, low2] = ta.bb(close, n, 2)
half(x, float y = 1) =>
    z = x / 2
    [z, x > 1]
[a, b] = half(4)
[d, e] = half(close)
same(v) => v
i1 = same(1)
t1 = same("x")
for i = 0 to 3
    q = i
for [j, v] in list
    r = v
if up
    last := pivot.new(close, bar_index)
unused(o) => o
plot(b ? a : d)
`
	s, err := CompileWith(src, Options{Names: true})
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, n := range s.Names {
		got = append(got, fmt.Sprintf("%d %s %s", n.Line, n.Name, n.Type))
	}
	want := `9 n int
10 k float
11 up bool
12 name string
13 c color
14 list array<float>
15 m map<string, int>
16 last pivot
17 s side
18 l label
19 p plot
20 low2 float
20 mid float
20 top float
21 half [float, bool]
21 x float
21 y float
22 z float
24 a float
24 b bool
25 d float
25 e bool
27 i1 int
28 t1 string
29 i int
31 j int
31 v float
32 r float`
	if have := strings.Join(got, "\n"); have != want {
		t.Errorf("got\n%s\nwant\n%s", have, want)
	}
	if s, err := Compile(src); err != nil || s.Names != nil {
		t.Error("names nobody asked for", err)
	}
}
