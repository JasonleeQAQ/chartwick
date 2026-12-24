package indicators

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
)

// Fields that share a line are called after it where the script gives them no
// title, and the page is told not to show that name between them.
func TestInputsWithoutATitle(t *testing.T) {
	eng, _ := marketEngine(t, time.Now())
	r, err := eng.Check(context.Background(), `//@version=6
indicator("x")
a = input.int(1, "Lengths", inline = "l")
b = input.int(2, "", inline = "l")
c = input.int(3, "", inline = "l", group = "g")
d = input.int(4, "Own", inline = "l")
e = input.float(na, "", inline = "l")
plot(a + b + c + d + e)
`)
	if err != nil || !r.OK {
		t.Fatalf("%+v %v", r, err)
	}
	var got []string
	for _, in := range r.Inputs {
		got = append(got, fmt.Sprint(in.Title, " ", in.Untitled, " ", in.Default))
	}
	if g := strings.Join(got, ", "); g != "Lengths false 1, Lengths 2 true 2, Input 3 true 3, Own false 4, Lengths 4 true <nil>" {
		t.Error(g)
	}
}
