package app

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"candle/market"

	"chartwick/internal/provider"
)

// An opening is told in the log line by line: what the source says, what is made of
// it and the running bar; at once when a bar reaches beyond the range of the day.
func TestTheLogOfAnOpening(t *testing.T) {
	var now time.Time
	var lines []string
	var refused time.Time
	asked := 0
	told := market.ToldSession{Open: 7000, High: 7004, Low: 6998, Last: 7001, Source: "Naver", Judged: "waiting", Good: true}
	minutes := []provider.Bar{}
	l := &openingLog{
		listed: func() []string { return []string{"US:AAPL", "TVC:SPX", "CBOE:VIX"} },
		now:    func() time.Time { return now },
		told: func(sym string) (market.ToldSession, bool) {
			x := told
			x.Got, x.At = now.Add(-2*time.Second).UnixMilli(), now.Add(-2*time.Second).UnixMilli()
			return x, sym == "TVC:SPX"
		},
		bars: func(_ context.Context, _ string, ask bool) []provider.Bar {
			if ask {
				asked++
			}
			return minutes
		},
		refused: func() time.Time { return refused },
		print:   func(f string, args ...any) { lines = append(lines, fmt.Sprintf(f, args...)) },
	}
	opens := time.Date(2026, 12, 28, 9, 30, 0, 0, newYorkTime)
	round := func(at time.Duration) string {
		lines = nil
		now = opens.Add(at)
		l.round(context.Background())
		return strings.Join(lines, "\n")
	}
	for _, at := range []time.Duration{-time.Hour, -61 * time.Second, 15 * time.Minute, -72 * time.Hour} {
		if got := round(at); got != "" {
			t.Errorf("%s after the opening: %s", at, got)
		}
	}
	if got := round(-10 * time.Second); got != "opening TVC:SPX told 09:29:48, 2s ago, by Naver: O 7000.00 H 7004.00 L 6998.00 last 7001.00, waiting; no bar" || asked != 0 {
		t.Errorf("before it: %s, asked %d times", got, asked)
	}
	minutes = []provider.Bar{{T: opens.Add(-96 * time.Hour).UnixMilli(), O: 1, H: 9000, L: 1, C: 1}, {T: opens.UnixMilli(), O: 7000, H: 7003, L: 6999, C: 7002}}
	if got := round(5 * time.Second); !strings.HasSuffix(got, "waiting; bar 09:30 O 7000.00 H 7003.00 L 6999.00 C 7002.00") || asked != 1 {
		t.Errorf("%s, asked %d times", got, asked)
	}
	minutes[1].H = 7031
	if got := round(10 * time.Second); strings.Contains(got, "BEYOND") { // the range told now is older than the bar
		t.Error(got)
	}
	if got := round(15 * time.Second); !strings.Contains(got, "BEYOND THE DAY: the bars have 6999.00 to 7031.00") {
		t.Error(got)
	}
	minutes[1].H = 7003
	told.Judged, told.Good = "the prices of the last session", false
	round(20 * time.Second)
	if got := round(25 * time.Second); strings.Contains(got, "BEYOND") || !strings.Contains(got, "the prices of the last session") {
		t.Error(got)
	}
	told.Good = true
	if got := round(30 * time.Second); strings.Contains(got, "BEYOND") {
		t.Error(got)
	}
	asked = 0
	refused = opens.Add(33 * time.Second)
	if got := round(40 * time.Second); !strings.Contains(got, "REFUSED at 09:30:33") || asked != 0 {
		t.Errorf("%s, asked %d times", got, asked)
	}
	refused = time.Time{}
	for at := time.Duration(0); at < linesFor; at += lineEvery {
		round(24*time.Hour + at)
	}
	if asked != 60 {
		t.Errorf("asked %d times in a session", asked)
	}
	if got := round(24*time.Hour + linesFor); got != "" || len(l.looks) != 0 {
		t.Errorf("it goes on: %s %v", got, l.looks)
	}

	// The clock of the VIX says open from 3:00, but its first price is of 3:15, and is
	// told a quarter of an hour late: so it was recorded on 24 December.
	price := time.Date(2026, 12, 24, 3, 15, 0, 0, newYorkTime)
	var from, to time.Time
	asked, count, bars := 0, 0, 0
	minutes = nil
	for now = price.Add(-time.Hour); now.Before(price.Add(2 * time.Hour)); now = now.Add(lineEvery) {
		if minutes = nil; !now.Before(price.Add(15 * time.Minute)) {
			minutes = []provider.Bar{{T: price.UnixMilli(), O: 20, H: 20, L: 20, C: 20}}
		}
		lines = nil
		l.round(context.Background())
		for _, line := range lines {
			if !strings.HasPrefix(line, "opening CBOE:VIX ") {
				t.Fatal(line)
			}
			if count++; from.IsZero() {
				from = now
			}
			if to = now; strings.HasSuffix(line, "; bar 03:15 O 20.00 H 20.00 L 20.00 C 20.00") {
				bars++
			}
		}
	}
	if got := from.Format(time.TimeOnly) + " to " + to.Format(time.TimeOnly); got != "03:29:00 to 03:44:55" || count != 16*12 || bars != 15*12 || asked != 60 {
		t.Errorf("the VIX from %s: %d lines, %d with a bar, asked %d times", got, count, bars, asked)
	}

	l.listed = func() []string { return []string{"TVC:DJI"} } // and any other of one price a minute
	if got := round(-10 * time.Second); !strings.HasPrefix(got, "opening TVC:DJI nothing told yet") {
		t.Error(got)
	}
}
