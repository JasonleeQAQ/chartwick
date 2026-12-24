package stats_test

import (
	"context"
	"testing"

	"chartwick/internal/bars"
	"chartwick/internal/fixture"
	"chartwick/internal/stats"
)

// The range of the year is of prices that were paid, though the days have the
// dividends taken out of them.
func TestTheRangeOfTheYearIsAsPaid(t *testing.T) {
	prov := fixture.New(fixture.DefaultNow, 0)
	store, err := bars.NewStore(prov, bars.Config{Now: prov.Now})
	if err != nil {
		t.Fatal(err)
	}
	s := &stats.Service{Bars: store, Prov: prov, Now: prov.Now}
	for _, symbol := range []string{"US:SPY", "TVC:SPX"} {
		got, err := s.Summary(context.Background(), symbol)
		if err != nil {
			t.Fatal(err)
		}
		from := prov.Now().AddDate(-1, 0, 0).UnixMilli()
		ends := func(interval string) (low, high float64) {
			days, err := prov.Klines(context.Background(), symbol, interval, 0, 400)
			if err != nil {
				t.Fatal(err)
			}
			for _, b := range days {
				if b.T < from {
					continue
				}
				if low == 0 || b.L < low {
					low = b.L
				}
				high = max(high, b.H)
			}
			return low, high
		}
		low, high := ends("1d")
		if symbol == "US:SPY" {
			paidLow, paidHigh := ends("1d+splits")
			if paidLow == low && paidHigh == high {
				t.Fatal("the fixture's dividends change nothing")
			}
			low, high = paidLow, paidHigh
		}
		if got.Low52.Price != low || got.High52.Price != high {
			t.Errorf("%s: %g to %g, want %g to %g", symbol, got.Low52.Price, got.High52.Price, low, high)
		}
	}
}
