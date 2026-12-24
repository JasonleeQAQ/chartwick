package markets

import (
	"context"
	"testing"
)

func TestSmallCharts(t *testing.T) {
	s := openDaily(t, newDaySource(2), t.TempDir())
	s.lookAndWait()
	s.steps(t, 2)
	row := s.Stocks(context.Background(), Query{Limit: 1}).Rows[0]
	c, ok := s.ChartOf(row.Symbol, 63, false, true)
	if !ok || len(c.Closes) != 63 || len(c.Opens) != 63 || len(c.Highs) != 63 || len(c.Lows) != 63 || c.Closes[62] != *row.Price || c.From >= c.To {
		t.Fatalf("%v %+v", ok, c)
	}
	for i := range c.Closes {
		if c.Highs[i] < max(c.Opens[i], c.Closes[i]) || c.Lows[i] > min(c.Opens[i], c.Closes[i]) {
			t.Fatalf("bar %d: %v %v %v %v", i, c.Opens[i], c.Highs[i], c.Lows[i], c.Closes[i])
		}
	}
	line, _ := s.ChartOf(row.Symbol, 252, true, false)
	if n := len(line.Closes); n < 50 || n > 54 || line.Opens != nil || line.Closes[n-1] != *row.Price {
		t.Errorf("%d weeks, %+v", n, line)
	}
	if _, ok := s.ChartOf("US:NOSUCH", 63, false, false); ok {
		t.Error("a chart of nothing")
	}
}

func TestDaysIntoWeeks(t *testing.T) {
	// 17 December 2026 is a Thursday.
	first := dayOfText("2026-12-17")
	day := func(n int32, o, h, l, c float32) DayBar {
		return DayBar{Day: first + n, O: o, H: h, L: l, C: c, V: 10}
	}
	got := weeksOf([]DayBar{day(0, 5, 9, 4, 6), day(1, 6, 7, 3, 7), day(4, 8, 8, 7, 8), day(5, 8, 12, 8, 11)})
	if len(got) != 2 || got[0] != (DayBar{first, 5, 9, 3, 7, 20}) || got[1] != (DayBar{first + 4, 8, 12, 7, 11, 20}) {
		t.Errorf("%+v", got)
	}
}
