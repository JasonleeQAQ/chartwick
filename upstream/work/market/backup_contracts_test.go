package market

import (
	"strings"
	"testing"
	"time"
)

func rollsText(list []Roll) string {
	var out []string
	for _, r := range list {
		out = append(out, dateOf(r.Day)+" "+r.From.Code()+">"+r.To.Code())
	}
	return strings.Join(out, ", ")
}

// A day that is of none of the months known, and one the source is not sure
// of, make no roll.
func TestNoRollWithoutItsDay(t *testing.T) {
	list := []Contract{{"NQ", 2026, 12}, {"NQ", 2027, 3}}
	day := func(d int, high float64) Bar {
		return Bar{T: inNewYork(d, 0, 0).UnixMilli(), O: high - 5, H: high, L: high - 10, C: high - 5}
	}
	months := []map[string]Bar{dates([]Bar{day(1, 100), day(2, 101), day(3, 102)}), dates([]Bar{day(1, 110), day(2, 111), day(3, 112)})}
	for name, c := range map[string]struct {
		days []Bar
		want string
	}{
		"known":            {[]Bar{day(1, 100), day(2, 111), day(3, 112)}, "2026-12-02 NQZ2026>NQH2027"},
		"a day of neither": {[]Bar{day(1, 100), day(2, 105), day(3, 112)}, ""},
		"never":            {[]Bar{day(1, 100), day(2, 101), day(3, 102)}, ""},
		"another market":   {[]Bar{day(1, 1), day(2, 2), day(3, 3)}, ""},
	} {
		if got := rollsText(rollsOf(c.days, frontsOf(c.days, months, 0.25), list, months)); got != c.want {
			t.Errorf("%s: %q", name, got)
		}
	}
}

func TestContractsAround(t *testing.T) {
	text := func(root string, y, m, back int) string {
		var out []string
		for _, c := range contractsAround(root, time.Date(y, time.Month(m), 10, 0, 0, 0, 0, time.UTC), back) {
			out = append(out, c.Code())
		}
		return strings.Join(out, " ")
	}
	for want, got := range map[string]string{
		"NQU2026 NQZ2026 NQH2027 NQM2027 NQU2027": text("NQ", 2026, 12, 1),
		"GCQ2026 GCZ2026 GCG2027 GCJ2027":         text("GC", 2026, 11, 1),
		"CLX2026 CLZ2026 CLF2027 CLG2027 CLH2027": text("CL", 2026, 12, 1),
	} {
		if got != want {
			t.Errorf("%s, not %s", got, want)
		}
	}
}
