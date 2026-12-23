package yields

import (
	"context"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// CHARTWICK_LIVE_YIELDS=DE:2026,JP:2019 asks the real offices for these years.
func TestLive(t *testing.T) {
	list := os.Getenv("CHARTWICK_LIVE_YIELDS")
	if list == "" {
		t.Skip("CHARTWICK_LIVE_YIELDS has no countries")
	}
	for _, x := range strings.Split(list, ",") {
		code, year, _ := strings.Cut(x, ":")
		y, _ := strconv.Atoi(year)
		i := slices.IndexFunc(Markets, func(m Market) bool { return m.Code == code })
		start := time.Now()
		days, err := Markets[i].source().Year(context.Background(), y, "")
		if err != nil {
			t.Errorf("%s: %v", x, err)
			continue
		}
		slices.SortFunc(days, func(a, b Day) int { return strings.Compare(a.Date, b.Date) })
		last := days[len(days)-1]
		var values []float64
		for _, v := range last.Values {
			if v == nil {
				v = new(-1.0)
			}
			values = append(values, *v)
		}
		t.Logf("%s: %d days, %s to %s %v %v", x, len(days), days[0].Date, last.Date, values, time.Since(start).Round(time.Millisecond))
	}
}
