//go:build network

package market

import (
	"context"
	"math"
	"net/http"
	"testing"
	"time"
)

// The days of stocks whose dividends Sina counts more than once, against
// Yahoo's. go test -tags network -run LiveDividends ./market
func TestLiveDividends(t *testing.T) {
	c := &http.Client{Timeout: 30 * time.Second}
	b, y := NewBackup(c), NewYahoo(c)
	y.Backup = nil
	for _, id := range []string{"US:COST", "US:MAIN", "US:WYNN", "US:LAMR", "US:WRB", "US:HST", "US:PRK", "US:FRO", "US:AFG", "US:ETD", "US:SPY"} {
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		ours, err := b.Klines(ctx, id, "1d", 0, 250)
		theirs, yerr := y.Klines(ctx, id, "1d", 0, 250)
		if err != nil || yerr != nil {
			t.Errorf("%s: %v, %v", id, err, yerr)
			cancel()
			continue
		}
		want := map[string]float64{}
		for _, x := range theirs {
			want[time.UnixMilli(x.T).In(newYork).Format(time.DateOnly)] = x.C
		}
		worst, day := 0.0, ""
		for _, x := range ours[:len(ours)-1] {
			d := time.UnixMilli(x.T).In(newYork).Format(time.DateOnly)
			if w := want[d]; w > 0 && math.Abs(x.C/w-1) > worst {
				worst, day = math.Abs(x.C/w-1), d
			}
		}
		actions, _ := b.Actions(ctx, id)
		cancel()
		var recent []Action
		for _, a := range actions {
			if a.Date > "2026-05" {
				recent = append(recent, a)
			}
		}
		t.Logf("%s: %.2f %% off at most, on %s; %+v", id, worst*100, day, recent)
		if worst > 0.006 {
			t.Errorf("%s is %.2f %% off on %s", id, worst*100, day)
		}
		time.Sleep(2 * time.Second)
	}
}

// Bars of minutes stand at the prices of their days on both paths, over a
// special dividend, and quotes have a volume on both.
func TestLiveMinutesAndDays(t *testing.T) {
	c := &http.Client{Timeout: 30 * time.Second}
	b, y := NewBackup(c), NewYahoo(c)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	for _, id := range []string{"US:COST", "US:MAIN"} {
		for name, f := range map[string]Feed{"backup": b, "yahoo": y} {
			days, err := f.Klines(ctx, id, "1d", 0, 60)
			bars, err2 := f.Klines(ctx, id, "30m", 0, 13*50)
			if err != nil || err2 != nil {
				t.Errorf("%s %s: %v, %v", name, id, err, err2)
				continue
			}
			last := map[string]float64{}
			for _, x := range bars {
				last[time.UnixMilli(x.T).In(newYork).Format(time.DateOnly)] = x.C
			}
			worst, n, first := 0.0, 0, ""
			for _, x := range days[:len(days)-1] {
				if p := last[time.UnixMilli(x.T).In(newYork).Format(time.DateOnly)]; p > 0 {
					worst, n = max(worst, math.Abs(p/x.C-1)), n+1
					if first == "" {
						first = time.UnixMilli(x.T).In(newYork).Format(time.DateOnly)
					}
				}
			}
			t.Logf("%s %s: %d days from %s, %.2f %% apart at most", name, id, n, first, worst*100)
			if worst > 0.01 || n < 20 {
				t.Errorf("%s %s: %d days, %.2f %%", name, id, n, worst*100)
			}
		}
	}
	for name, f := range map[string]interface {
		Quotes(context.Context, []string) ([]Ticker, error)
	}{"backup": b, "yahoo": y} {
		got, err := f.Quotes(ctx, []string{"US:AAPL", "US:SPY"})
		t.Logf("%s: %+v, %v, on the backup: %v", name, got, err, y.onBackup())
		if len(got) != 2 || got[0].Volume <= 0 || got[1].Volume <= 0 {
			t.Errorf("%s: no volume", name)
		}
	}
}
