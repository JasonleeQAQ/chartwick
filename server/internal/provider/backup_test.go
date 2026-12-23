package provider

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"candle/market"
)

// sinaTransport refuses Yahoo as when it throttles, and answers for Sina
// with n days of minute bars, stamped at their ends as Sina does.
type sinaTransport struct{ t *testing.T }

func (s sinaTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	reply := func(code int, body string) (*http.Response, error) {
		return &http.Response{StatusCode: code, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	}
	if strings.Contains(r.URL.Host, "yahoo") {
		return reply(429, "Too Many Requests")
	}
	if !strings.Contains(r.URL.Path, "getMink") && !strings.Contains(r.URL.Path, "getMinK") {
		return reply(404, "")
	}
	minutes := 0
	fmt.Sscan(r.URL.Query().Get("type"), &minutes)
	step := time.Duration(minutes) * time.Minute
	loc, open, length := newYork, 9*time.Hour+30*time.Minute, 390*time.Minute
	if strings.Contains(r.URL.Path, "GlobalService") {
		loc, _ = time.LoadLocation("Asia/Shanghai")
		open, length = 0, 24*time.Hour
	}
	var rows []string
	for d := 7; d <= 9; d++ { // Wednesday to Friday
		day := time.Date(2026, 12, d, 0, 0, 0, 0, loc)
		for at := open + step; at < open+length+step; at += step { // the last hour of a day in New York is half a one
			rows = append(rows, fmt.Sprintf(`{"d":%q,"o":"10","h":"12","l":"9","c":"11","v":"1"}`, day.Add(min(at, open+length)).Format("2006-01-02 15:04:05")))
		}
	}
	return reply(200, "var _x=(["+strings.Join(rows, ",")+"]);")
}

func TestBackupBarsKeepTheSessionGrid(t *testing.T) {
	p := NewUpstreamWithClient("", &http.Client{Transport: sinaTransport{t}})
	for _, c := range []struct {
		symbol, interval string
		want             []string // the times bars open at on a day
	}{
		{"US:AAPL", "1h", []string{"09:30", "10:30", "11:30", "12:30", "13:30", "14:30", "15:30"}},
		{"US:AAPL", "2h", []string{"09:30", "11:30", "13:30", "15:30"}},
		{"US:AAPL", "4h", []string{"09:30", "13:30"}},
		{"US:AAPL", "30m", []string{"09:30", "10:00", "10:30", "11:00", "11:30", "12:00", "12:30", "13:00", "13:30", "14:00", "14:30", "15:00", "15:30"}},
		{"US:AAPL", "4h+eth", []string{"08:00", "12:00"}},
		{"TVC:DJI", "1h", []string{"09:30", "10:30", "11:30", "12:30", "13:30", "14:30", "15:30"}},
		{"TVC:IXIC", "4h", []string{"09:30", "13:30"}},
		{"CME:NQ", "4h", []string{"02:00", "06:00", "10:00", "14:00", "18:00", "22:00"}},
		{"CME:NQ", "2h+rth", []string{"09:30", "11:30", "13:30", "15:30"}},
	} {
		bars, err := p.Klines(context.Background(), c.symbol, c.interval, 0, 300)
		if err != nil {
			t.Errorf("%s %s: %v", c.symbol, c.interval, err)
			continue
		}
		seen := map[string]bool{}
		for _, b := range bars {
			seen[time.UnixMilli(b.T).In(newYork).Format("15:04")] = true
		}
		if len(seen) != len(c.want) {
			t.Errorf("%s %s opens at %v", c.symbol, c.interval, seen)
		}
		for _, w := range c.want {
			if !seen[w] {
				t.Errorf("%s %s: no bar at %s", c.symbol, c.interval, w)
			}
		}
		end := bars[2].T + 1
		cut, err := p.Klines(context.Background(), c.symbol, c.interval, end, 2)
		if err != nil || len(cut) != 2 || cut[1] != bars[2] {
			t.Errorf("%s %s up to a time: %v %v, want last %v", c.symbol, c.interval, cut, err, bars[2])
		}
	}
	var _ market.Feed = alignedBackup{}
}

// The futures of Yahoo are ten minutes late, those of the source that stands
// in for it are not.
func TestLateIsTheSourceInUse(t *testing.T) {
	p := Spreads{Provider: NewUpstreamWithClient("", &http.Client{Transport: sinaTransport{t}})}
	want := func(when string, all map[string]time.Duration) {
		t.Helper()
		for symbol, late := range all {
			if got := LatenessOf(p, symbol, "5m").Source; got != late {
				t.Errorf("%s: %s is %s late, want %s", when, symbol, got, late)
			}
		}
	}
	want("from Yahoo", map[string]time.Duration{"CME:NQ": 10 * time.Minute, "CBOE:VIX": 15 * time.Minute, "US:AAPL": 0, "BTCUSDT": 0, "US:AAPL/CME:NQ": 10 * time.Minute, "no such thing": 0})
	if _, err := p.Klines(context.Background(), "CME:NQ", "5m", 0, 10); err != nil {
		t.Fatal(err)
	}
	want("from Sina", map[string]time.Duration{"CME:NQ": 0, "CBOE:VIX": 15 * time.Minute, "US:AAPL": 0, "US:AAPL/CME:NQ": 0, "CME:NQ/CBOE:VIX": 15 * time.Minute})
}

type toldLate struct {
	Provider
	quote, bars Delay
}

func (p toldLate) Feed(info *Info, interval string) {
	info.Delay = p.bars
	if interval == "" {
		info.Delay = p.quote
	}
}

// After the close the quote runs away from the bars; nothing waits for that.
func TestLateIsNotForHours(t *testing.T) {
	for _, c := range []struct {
		quote, bars Delay
		want        time.Duration
	}{
		{0, 37, 2 * time.Minute}, {15, 52, 17 * time.Minute}, {0, 1, time.Minute}, {15, 15, 15 * time.Minute}, {0, 0, 0},
		{DelayUnknown, DelayUnknown, 0}, {DelayUnknown, 37, 2 * time.Minute},
	} {
		if got := LatenessOf(toldLate{quote: c.quote, bars: c.bars}, "TVC:SPX", "5m").Source; got != c.want {
			t.Errorf("a source %d late, its bars %d: %s, want %s", c.quote, c.bars, got, c.want)
		}
	}
}
