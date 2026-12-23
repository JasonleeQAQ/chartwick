//go:build network

package events

import (
	"context"
	"testing"
	"time"
)

// TestRefusedAddressLive asks the SEC and Sina for some symbols, as if Nasdaq
// and Yahoo refused: go test -tags network -run RefusedAddressLive -v ./internal/events
func TestRefusedAddressLive(t *testing.T) {
	w := NewWeb()
	for _, h := range []string{"api.nasdaq.com", "query1.finance.yahoo.com"} {
		w.down[h] = time.Now().Add(time.Hour)
	}
	for _, sym := range []string{"US:AAPL", "US:NVDA", "US:TSLA", "US:MU", "US:JPM", "US:COST", "US:GOOG", "US:BRK-B", "US:TSM", "US:SPY"} {
		f, err := w.Events(context.Background(), sym)
		n := map[string]int{}
		last := map[string]Event{}
		for _, e := range f.Events {
			n[e.Kind]++
			if e.Date > last[e.Kind].Date {
				last[e.Kind] = e
			}
		}
		e := last[Earnings]
		eps, year := 0.0, 0.0
		if e.EPS != nil {
			eps = *e.EPS
		}
		if e.YearEPS != nil {
			year = *e.YearEPS
		}
		t.Logf("%-9s %v lacks %v err %v | earnings %s %s eps %.2f year %.2f | dividend %s %.4f | split %s %s", sym, n, f.Lacks, err,
			e.Date, e.Period, eps, year, last[Dividend].Date, last[Dividend].Amount, last[Split].Date, last[Split].Ratio)
	}
}
