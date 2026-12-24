package market

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"
)

// Days as Yahoo lists them in the morning in New York on 23 December 2026: the
// 22nd is listed with nothing in it. The prices are made up.
const (
	gapMonday = int64(1797863400)
	gapDay    = int64(1797949800)
	gapToday  = int64(1798036200)
)

func gapAnswer(price int64, start, end int64, rows int) []byte {
	cut := func(all ...string) string {
		s := ""
		for i, x := range all[:rows] {
			if i > 0 {
				s += ","
			}
			s += x
		}
		return "[" + s + "]"
	}
	closes := cut("97.76", "102.01", "null", "101.22")
	return fmt.Appendf(nil, `{"chart":{"result":[{"meta":{"exchangeTimezoneName":"America/New_York","instrumentType":"EQUITY","dataGranularity":"1d","regularMarketPrice":101.22,"regularMarketTime":%d,
		"currentTradingPeriod":{"regular":{"start":%d,"end":%d}}},"timestamp":%s,"indicators":{"quote":[{"open":%s,"high":%s,"low":%s,"close":%s,"volume":%s}],"adjclose":[{"adjclose":%s}]}}],"error":null}}`,
		price, start, end, cut("1797604200", "1797863400", "1797949800", "1798036200"),
		cut("91.72", "96.2", "null", "102.46"), cut("98.8", "102.59", "null", "102.96"), cut("86.33", "96", "null", "100.38"),
		closes, cut("2400000", "1200000", "null", "300000"), closes)
}

func TestParseChartTellsMissingDays(t *testing.T) {
	const session = 23400
	for name, x := range map[string]struct {
		body []byte
		want []int64
	}{
		"the next day trades":          {gapAnswer(1798041815, gapToday, gapToday+session, 4), []int64{gapDay * 1000}},
		"in the evening":               {gapAnswer(gapDay+session, gapDay, gapDay+session, 3), []int64{gapDay * 1000}},
		"before the next open":         {gapAnswer(gapDay+session, gapToday, gapToday+session, 3), []int64{gapDay * 1000}},
		"while it trades":              {gapAnswer(gapDay+600, gapDay, gapDay+session, 3), nil},
		"before its open":              {gapAnswer(gapMonday+session, gapDay, gapDay+session, 3), nil},
		"in the middle of the history": {gapAnswer(gapToday+20*86400, gapToday, gapToday+session, 4), nil},
	} {
		c, err := parseChart(x.body, "1d")
		if err != nil || !slices.Equal(c.missing, x.want) {
			t.Errorf("%s: missing %v, %v", name, c.missing, err)
		}
		for _, b := range c.Bars {
			if b.T == gapDay*1000 {
				t.Errorf("%s: a bar without prices: %+v", name, b)
			}
		}
	}
}

// gapBackup has days for a Yahoo that has a hole in its own.
type gapBackup struct {
	yahooBackup
	days  []Bar
	err   error
	asked int
}

func (b *gapBackup) Has(string) bool { return true }
func (b *gapBackup) Klines(context.Context, string, string, int64, int) ([]Bar, error) {
	b.asked++
	return b.days, b.err
}

func TestYahooFillsAMissingDay(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Write(gapAnswer(1798041815, gapToday, gapToday+23400, 4))
	}))
	defer srv.Close()
	at := func(day int) int64 { return time.Date(2026, 12, day, 0, 0, 0, 0, newYork).UnixMilli() }
	monday := Bar{T: at(21), O: 96.2, H: 102.59, L: 96, C: 102.01, V: 1200000}
	tuesday := Bar{T: at(22), O: 102.5, H: 102.9, L: 100.72, C: 101.54, V: 1100000}
	filled := tuesday
	filled.T = gapDay * 1000
	thousands, noVolume := monday, filled
	thousands.V, noVolume.V = 39083.8, 0
	fewer := monday
	fewer.V *= 0.6
	split := monday
	split.C /= 2
	for name, x := range map[string]struct {
		backup *gapBackup
		want   []Bar
	}{
		"the backup has it":        {&gapBackup{days: []Bar{monday, tuesday}}, []Bar{filled}},
		"it counts in thousands":   {&gapBackup{days: []Bar{thousands, tuesday}}, []Bar{noVolume}},
		"it counts other trades":   {&gapBackup{days: []Bar{fewer, tuesday}}, []Bar{noVolume}},
		"it has not either":        {&gapBackup{days: []Bar{monday}}, nil},
		"it does not answer":       {&gapBackup{err: errors.New("down")}, nil},
		"its prices are of before": {&gapBackup{days: []Bar{split, tuesday}}, nil},
	} {
		y := NewYahoo(srv.Client())
		y.Base, y.Backup = srv.URL, x.backup
		in, _ := InstrumentOf("US:AAPL")
		for range 2 {
			got, err := y.chart(context.Background(), in, yahooInterval{name: "1d", ms: 86_400_000}, 0, gapToday+86400, false)
			if err != nil || len(got) != 3+len(x.want) || got[1].C != 102.01 || len(x.want) > 0 && got[2] != x.want[0] || got[len(got)-1].C != 101.22 {
				t.Errorf("%s: %+v, %v", name, got, err)
			}
		}
		if x.backup.asked != 1 || y.onBackup() {
			t.Errorf("%s: asked %d times, resting %v", name, x.backup.asked, y.onBackup())
		}
	}
}

// An answer may list any number of rows without prices: one counts for each
// day, the newest eight at most, and the backup is asked once.
func TestThousandsOfDaysWithoutPrices(t *testing.T) {
	const rows = 20_000
	times, empty := []byte(fmt.Sprint(gapToday-30*86400)), []byte("300")
	add := func(ts int64) {
		times = fmt.Appendf(times, ",%d", ts)
		empty = append(empty, ",null"...)
	}
	for i := range int64(rows) {
		add(gapToday - 9*86400 + i*9*86400/rows)
	}
	for d := int64(10); d > 0; d-- { // and out of order
		add(gapToday - d*86400)
	}
	body := fmt.Appendf(nil, `{"chart":{"result":[{"meta":{"exchangeTimezoneName":"America/New_York","dataGranularity":"1d","regularMarketPrice":101.22,"regularMarketTime":%d},
		"timestamp":[%s],"indicators":{"quote":[{"open":[%[3]s],"high":[%[3]s],"low":[%[3]s],"close":[%[3]s],"volume":[%[3]s]}]}}],"error":null}}`, gapToday+600, times, empty)
	c, err := parseChart(body, "1d")
	if err != nil || len(c.Bars) != 1 || len(c.missing) == 0 || len(c.missing) > gapsMost {
		t.Fatalf("%d bars, %d days missing, %v", len(c.Bars), len(c.missing), err)
	}
	for i, m := range c.missing {
		if m <= (gapToday+600-gapsBack)*1000 || i > 0 && m-c.missing[i-1] < 20*3_600_000 {
			t.Errorf("missing %v", c.missing)
		}
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write(body) }))
	defer srv.Close()
	b := &gapBackup{err: errors.New("down")}
	y := NewYahoo(srv.Client())
	y.Base, y.Backup = srv.URL, b
	in, _ := InstrumentOf("US:AAPL")
	got, err := y.chart(context.Background(), in, yahooInterval{name: "1d", ms: 86_400_000}, 0, gapToday+86400, false)
	if err != nil || len(got) != 1 || b.asked != 1 || len(y.gaps.days) > gapsMost {
		t.Errorf("%d bars, asked %d times, %d kept, %v", len(got), b.asked, len(y.gaps.days), err)
	}
}
