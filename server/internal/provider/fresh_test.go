package provider

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"candle/market"
)

func TestOutdated(t *testing.T) {
	ny := func(d, h, m int) time.Time { return time.Date(2026, 12, d, h, m, 0, 0, newYork) }
	for _, c := range []struct {
		sym     string
		at, now time.Time
		want    bool
	}{
		{"TVC:SPX", ny(22, 11, 16), ny(22, 11, 17), false},
		{"TVC:SPX", ny(22, 10, 35), ny(22, 11, 13), true},
		{"TVC:DJI", ny(21, 16, 37), ny(22, 11, 0), true},
		{"TVC:UKX", ny(21, 11, 35), ny(22, 11, 0), false}, // its hours are not known here
		{"US:AAPL", ny(21, 16, 0), ny(22, 11, 0), true},
		{"US:AAPL", ny(21, 16, 0), ny(22, 8, 0), false},  // all night
		{"US:AAPL", ny(21, 16, 0), ny(22, 9, 35), false}, // the source has not begun
		{"US:AAPL", ny(24, 13, 0), ny(24, 18, 0), false}, // a short day
		{"US:AAPL", ny(24, 13, 0), ny(27, 12, 0), false}, // over Christmas and the weekend
		{"US:AAPL", ny(23, 16, 0), ny(26, 12, 0), true},
		{"CBOE:VIX", ny(22, 10, 58), ny(22, 11, 16), false}, // a quarter of an hour is its delay
		{"CBOE:VIX", ny(22, 10, 30), ny(22, 11, 16), true},
		{"BITSTAMP:BTCUSD", ny(1, 0, 0), ny(22, 0, 0), false},
	} {
		if got := Outdated(c.sym, c.at.UnixMilli(), c.now); got != c.want {
			t.Errorf("%s of %s at %s: %v", c.sym, c.at.Format("2 15:04"), c.now.Format("2 15:04"), got)
		}
	}
	if Outdated("TVC:SPX", 0, ny(22, 11, 0)) {
		t.Error("not known is not old")
	}
}

func TestQuoteOfDays(t *testing.T) {
	at := func(d int) int64 { return time.Date(2026, 12, d, 0, 0, 0, 0, newYork).UnixMilli() }
	q, ok := quoteOfDays("US:AAPL", []Bar{{T: at(18), O: 1, C: 340}, {T: at(21), O: 341, C: 342}}, time.Date(2026, 12, 22, 11, 0, 0, 0, newYork))
	if !ok || q.Last != 342 || q.Open != 340 || q.At != time.Date(2026, 12, 21, 16, 0, 0, 0, newYork).UnixMilli() {
		t.Fatalf("%+v", q)
	}
	if _, ok := quoteOfDays("US:AAPL", []Bar{{T: at(21)}}, time.Now()); ok {
		t.Fatal("no price is no quote")
	}
}

type answers func(url string) (int, string)

func (a answers) RoundTrip(r *http.Request) (*http.Response, error) {
	status, body := a(r.URL.String())
	return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
}

// While Yahoo refuses, the label is that of the source in its place.
func TestFeedOfTheSourceInUse(t *testing.T) {
	refused := false
	p := NewUpstreamWithClient("", &http.Client{Transport: answers(func(url string) (int, string) {
		switch {
		case strings.Contains(url, "yahoo.com"):
			refused = true
			return 429, "Too Many Requests"
		case strings.Contains(url, "/index/.VIX/day"):
			return 200, `[{"localDate":"20261218","closePrice":16.5,"openPrice":16,"highPrice":17,"lowPrice":16}]`
		}
		return 503, ""
	})})
	before, _ := Describe(context.Background(), p, "CBOE:VIX", "1d", false)
	if before.Source != "Yahoo Finance" {
		t.Fatalf("before: %+v", before)
	}
	if _, err := p.Klines(context.Background(), "CBOE:VIX", "1d", 0, 5); err != nil || !refused {
		t.Fatal(err, refused)
	}
	after, _ := Describe(context.Background(), p, "CBOE:VIX", "1d", false)
	if after.Source != "Naver" || after.Delay != 15 {
		t.Fatalf("after: %+v", after)
	}
	expr, _ := Describe(context.Background(), Spreads{p}, "CBOE:VIX/TVC:SPX", "1d", false)
	if expr.Delay != 15 {
		t.Fatalf("of two: %+v", expr)
	}
	if other, _ := Describe(context.Background(), p, "BITSTAMP:BTCUSD", "1d", false); strings.Contains(other.Source, "Naver") {
		t.Fatalf("Bitstamp is not concerned: %+v", other)
	}
}

// Every size of a US stock's bars opens with the session, today's too.
func TestBackupSizesOfUSStocks(t *testing.T) {
	b := alignedBackup{Backup: market.NewBackup(&http.Client{Transport: answers(func(url string) (int, string) {
		if !strings.Contains(url, "getMinK") {
			return 503, ""
		}
		if strings.Contains(url, "type=5") {
			return 503, "" // it brings the last bar up to date
		}
		if !strings.Contains(url, "type=60") {
			t.Errorf("4h bars are made of %s", url)
		}
		return 200, `var _x=([{"d":"2026-12-21 13:30:00","o":"1","h":"2","l":"1","c":"1.5","v":"1"},{"d":"2026-12-21 14:30:00","o":"1","h":"2","l":"1","c":"1.6","v":"1"},` +
			`{"d":"2026-12-21 15:30:00","o":"1","h":"2","l":"1","c":"1.7","v":"1"},{"d":"2026-12-21 16:00:00","o":"1","h":"3","l":"1","c":"1.8","v":"1"},{"d":"2026-12-22 10:30:00","o":"2","h":"2","l":"2","c":"2","v":"1"}]);`
	})})}
	got, err := b.Klines(context.Background(), "US:SPY", "4h", 0, 300)
	if err != nil || len(got) != 2 {
		t.Fatalf("%+v %v", got, err)
	}
	for i, want := range []string{"21 13:30", "22 09:30"} {
		if at := time.UnixMilli(got[i].T).In(newYork).Format("2 15:04"); at != want {
			t.Errorf("%s, want %s", at, want)
		}
	}
	if got[0].H != 3 || got[0].C != 1.8 || got[0].V != 3 {
		t.Errorf("the afternoon: %+v", got[0])
	}
}

func TestPriceAllDay(t *testing.T) {
	at := func(day, hour, minute int) time.Time { return time.Date(2026, 12, day, hour, minute, 0, 0, newYork) }
	ext := func(p float64, t time.Time) market.ExtQuote { return market.ExtQuote{Price: p, At: t.UnixMilli()} }
	for _, c := range []struct {
		name string
		now  time.Time
		t    Ticker
		want float64
	}{
		{"evening", at(22, 16, 30), Ticker{Last: 100, At: at(22, 16, 0).UnixMilli(), Ext: ext(103, at(22, 16, 29))}, 103},
		{"evening without a trade", at(22, 16, 1), Ticker{Last: 100, At: at(22, 16, 0).UnixMilli()}, 0},
		{"morning with the evening's", at(23, 4, 5), Ticker{Last: 100, At: at(22, 16, 0).UnixMilli(), Ext: ext(103, at(22, 19, 59))}, 0},
		{"morning", at(23, 9, 0), Ticker{Last: 100, At: at(22, 16, 0).UnixMilli(), Ext: ext(99, at(23, 8, 59))}, 99},
		{"open, still the close of before", at(23, 9, 31), Ticker{Last: 100, At: at(22, 16, 0).UnixMilli(), Ext: ext(99, at(23, 9, 29))}, 0},
		{"open", at(23, 9, 32), Ticker{Last: 98, At: at(23, 9, 31).UnixMilli()}, 98},
		{"open, late", at(23, 12, 0), Ticker{Last: 98, At: at(23, 11, 0).UnixMilli()}, 0},
		{"night", at(23, 21, 0), Ticker{Last: 98, At: at(23, 16, 0).UnixMilli(), Ext: ext(97, at(23, 19, 59))}, 0},
		{"Christmas", at(25, 10, 0), Ticker{Last: 98, At: at(24, 13, 0).UnixMilli()}, 0},
	} {
		c.t.Symbol = "US:SPY"
		if got, ok := PriceAllDay(c.t, c.now); got != c.want && ok || ok != (c.want > 0) {
			t.Errorf("%s: %g, %v", c.name, got, ok)
		}
		c.t.Symbol = "TVC:SPX"
		if _, ok := PriceAllDay(c.t, c.now); ok {
			t.Errorf("%s: an index", c.name)
		}
	}
}
