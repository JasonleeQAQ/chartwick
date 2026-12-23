package markets

import (
	"context"
	"errors"
	"math"
	"testing"

	"chartwick/internal/provider"
	"chartwick/internal/stats"
)

func TestBeta(t *testing.T) {
	f := newDaySource(3)
	s := openDaily(t, f, t.TempDir())
	over := lastOver(f.c.now())
	// The index goes as the stocks do, half as far each day.
	var index []provider.Bar
	level := 5000.0
	days := f.days(code(0))
	for i, b := range days {
		if b.Day > over.day {
			break
		}
		if i > 0 {
			level *= 1 + (price(b.C)/price(days[i-1].C)-1)/2
		}
		index = append(index, provider.Bar{T: int64(b.Day) * dayMs, C: level})
	}
	asked, fails := 0, true
	s.index = func(context.Context) ([]provider.Bar, error) {
		if asked++; fails {
			return nil, errors.New("no way there")
		}
		return index, nil
	}
	ask := func() Reply {
		return s.Stocks(context.Background(), Query{Limit: 9, Cols: []string{"beta", "rsi"}, Sort: "beta"})
	}
	s.steps(t, 4)
	if r := ask(); asked != 1 || len(r.Rows) != 3 || r.Rows[0].Tech["rsi"] == 0 {
		t.Fatalf("asked %d times, %+v", asked, r.Rows)
	} else if _, ok := r.Rows[0].Tech["beta"]; ok {
		t.Error("a beta without the index")
	}
	fails = false
	f.c.add(indexPause)
	s.steps(t, 2)
	s.lookAndWait()
	for _, r := range ask().Rows {
		if beta := r.Tech["beta"]; math.Abs(beta-2) > 1e-3 || asked != 2 {
			t.Errorf("%s: %v, asked %d times", r.Symbol, beta, asked)
		}
	}

	// A stock of less than a year has none; the day that runs does not count.
	bars := ofDay(days)
	young := bars[len(bars)-200:]
	if v := stats.YearBeta(young, index, false); !math.IsNaN(v) {
		t.Errorf("%v of 200 days", v)
	}
	jump := append([]provider.Bar{}, bars...)
	jump[len(jump)-1].C *= 3
	if a, b := stats.YearBeta(bars, index, false), stats.YearBeta(jump, index, false); a != b {
		t.Errorf("%v and %v by the day that runs", a, b)
	}
}
