package indicators

import (
	"strings"
	"testing"
	"time"
)

func TestAThemeIsOneOfTwo(t *testing.T) {
	eng, _ := marketEngine(t, time.Date(2026, 1, 20, 10, 30, 0, 0, time.UTC))
	src := "//@version=6\nindicator(\"daily\", timeframe=\"1D\")\nplot(close)\n"
	run := func(theme string) {
		plotsOf(t, eng, RunRequest{Symbol: "BTCUSDT", TF: "1h", Source: src, Limit: 60, Theme: theme})
	}
	run("light")
	run("dark")
	n := len(eng.entries)
	for i := range 20 {
		run(strings.Repeat("x", 1000+i))
	}
	if len(eng.entries) != n {
		t.Errorf("%d results kept, %d before", len(eng.entries), n)
	}
}
