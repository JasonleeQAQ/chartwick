package economy

import (
	"context"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

// CHARTWICK_LIVE_ECONOMY=gdp,debt asks the real offices for these indicators.
func TestLive(t *testing.T) {
	list := os.Getenv("CHARTWICK_LIVE_ECONOMY")
	if list == "" {
		t.Skip("CHARTWICK_LIVE_ECONOMY has no names of indicators")
	}
	w := NewWeb()
	for _, x := range Indicators {
		if !slices.Contains(strings.Split(list, ","), x.ID) {
			continue
		}
		start := time.Now()
		got, err := w.Read(context.Background(), x)
		if err != nil {
			t.Errorf("%s: %v", x.ID, err)
			continue
		}
		us := got.Areas["US"]
		t.Logf("%-18s %3d areas from %s, US to %s, %v", x.ID, len(got.Areas), nameOf(x.Step, got.First), nameOf(x.Step, got.First+us.At+len(us.V)-1), time.Since(start).Round(10*time.Millisecond))
	}
}
