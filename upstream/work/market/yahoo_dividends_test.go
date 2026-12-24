package market

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"testing"
	"time"
)

// Minutes stand at the prices of the day they are in, with the dividends taken
// out or, asked for so, left in.
func TestYahooMinutesAreAdjustedAsTheDaysAre(t *testing.T) {
	open := func(back int) int64 {
		n := time.Now().In(newYork).AddDate(0, 0, -back)
		return time.Date(n.Year(), n.Month(), n.Day(), 9, 30, 0, 0, newYork).Unix()
	}
	ts := []int64{open(4), open(3), open(2)} // 1% was paid on the last
	price := []float64{100, 100, 99}
	days := 0
	fail := false
	client := backupClient(t, func(r *http.Request) (*http.Response, error) {
		gran, at := r.URL.Query().Get("interval"), ts
		if gran == "1d" {
			if days++; fail {
				return backupReply(500, nil), nil
			}
		} else {
			at = []int64{ts[0] - 5*3600 - 1800, ts[1] + 3600, ts[2] + 3600} // the first before the open
		}
		ind := map[string]any{"quote": []any{map[string]any{"open": price, "high": price, "low": price, "close": price, "volume": price}}}
		if gran == "1d" {
			ind["adjclose"] = []any{map[string]any{"adjclose": []float64{99, 99.0000001, 99}}}
		}
		b, _ := json.Marshal(map[string]any{"chart": map[string]any{"result": []any{map[string]any{
			"meta": map[string]any{"exchangeTimezoneName": "America/New_York", "dataGranularity": gran}, "timestamp": at, "indicators": ind,
		}}, "error": nil}})
		return backupReply(200, b), nil
	})
	closes := func(y Yahoo, interval string) [3]float64 {
		t.Helper()
		got, err := y.klines(context.Background(), "US:SPY", interval, 0, 3)
		if err != nil || len(got) != 3 {
			t.Fatalf("%s: %+v %v", interval, got, err)
		}
		var out [3]float64
		for i, b := range got {
			out[i] = math.Round(b.C*1e4) / 1e4
		}
		return out
	}
	y := NewYahoo(client)
	y.ETH = true
	for _, interval := range []string{"1d", "5m", "5m"} {
		if got := closes(y, interval); got != [3]float64{99, 99, 99} {
			t.Errorf("%s adjusted: %v", interval, got)
		}
	}
	if days != 2 { // the chart's own and one for the minutes
		t.Errorf("asked for the days %d times", days)
	}
	raw := y
	raw.SplitsOnly = true
	for _, interval := range []string{"1d", "5m"} {
		if got := closes(raw, interval); got != [3]float64{100, 100, 99} {
			t.Errorf("%s with the dividends: %v", interval, got)
		}
	}
	// Without the days the minutes come as they are.
	other := NewYahoo(client)
	other.ETH, fail = true, true
	if got := closes(other, "5m"); got != [3]float64{100, 100, 99} {
		t.Errorf("no days: %v", got)
	}
}

func TestPaysDividends(t *testing.T) {
	for id, want := range map[string]bool{"US:SPY": true, "KRX:005930": true, "TVC:SPX": false, "CME:NQ": false, "FX:EURUSD": false, "CBOE:VIX": false, "SSE:600519": false, "BTCUSDT": false} {
		if PaysDividends(id) != want {
			t.Errorf("%s: %v", id, !want)
		}
	}
}

// The backup's prices with the dividends left in are what was paid, in the
// shares of today.
func TestBackupSplitsOnly(t *testing.T) {
	b := Backup{SplitsOnly: true}
	bars := []Bar{{T: 1, O: 400, H: 404, L: 396, C: 400}, {T: 200, O: 100, H: 101, L: 99, C: 100}}
	b.applySinaQfq(bars, []sinaQfqFactor{{t: 0, f: 0.25, c: -3}, {t: 100, f: 1, c: -1}, {t: 300, f: 1}})
	if bars[0].C != 100 || bars[1].C != 100 {
		t.Fatalf("%+v", bars)
	}
}

// Yahoo's days have the volumes before a split in the shares of today, its
// minutes in those of then.
func TestYahooMinutesBeforeASplit(t *testing.T) {
	at := func(back, hour int) int64 {
		n := time.Now().In(newYork).AddDate(0, 0, -back)
		return time.Date(n.Year(), n.Month(), n.Day(), hour, 30, 0, 0, newYork).Unix()
	}
	client := backupClient(t, func(r *http.Request) (*http.Response, error) {
		gran, ts := r.URL.Query().Get("interval"), []int64{at(4, 9), at(3, 9), at(2, 9)}
		if gran != "1d" {
			ts = []int64{at(4, 10), at(3, 8), at(3, 10)}
		}
		price, volume := []float64{100, 100, 100}, []float64{1000, 8000, 8000}
		if gran == "1d" {
			volume[0] = 8000
		}
		b, _ := json.Marshal(map[string]any{"chart": map[string]any{"result": []any{map[string]any{
			"meta": map[string]any{"exchangeTimezoneName": "America/New_York", "dataGranularity": gran}, "timestamp": ts,
			"events":     map[string]any{"splits": map[string]any{"x": map[string]any{"date": at(3, 9), "numerator": 8, "denominator": 1}}},
			"indicators": map[string]any{"quote": []any{map[string]any{"open": price, "high": price, "low": price, "close": price, "volume": volume}}},
		}}, "error": nil}})
		return backupReply(200, b), nil
	})
	y := NewYahoo(client)
	y.ETH = true
	raw := y
	raw.SplitsOnly = true
	for _, x := range []Yahoo{y, raw} {
		for _, interval := range []string{"1d", "5m"} {
			got, err := x.klines(context.Background(), "US:SPY", interval, 0, 3)
			if err != nil || len(got) != 3 {
				t.Fatalf("%s: %+v %v", interval, got, err)
			}
			for i, b := range got {
				if b.V != 8000 || b.C != 100 {
					t.Errorf("%s, bar %d: %+v", interval, i, b)
				}
			}
		}
	}
}
