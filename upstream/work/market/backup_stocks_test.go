package market

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

// Lines as they are in the evening and on the next morning; the fields
// 21, 24 and 27 are the price outside the hours, its minute and the volume.
func TestStockQuotesOutsideTheHours(t *testing.T) {
	const line = "Apple,341.0000,-0.15,2026-12-23 20:54:26,-0.5000,340.0000,342.0000,339.0000,360.0000,240.0000,32000000,50000000,5000000000000,9.00,38.500000,0.00,0.00,0.00,0.00,14600000000,63,%s,0.01,0.04,%s,Dec 22 04:00PM EST,341.5000,%s,1,2026,11000000000.0000,342.0000,339.0000,35000000.0000,341.0000,341.0000,57000,1798016398"
	for _, c := range []struct {
		now               time.Time
		price, at, volume string
		want              float64
		minute            time.Time
	}{
		{inNewYork(22, 16, 12), "341.7364", "Dec 22 04:11PM EST", "2543828", 341.7364, inNewYork(22, 16, 11)},
		{inNewYork(22, 23, 0), "341.9", "Dec 22 07:59PM EST", "3543828", 341.9, inNewYork(22, 19, 59)}, // the night has the evening's
		{inNewYork(23, 7, 54), "341.5830", "Dec 23 07:54AM EST", "48310", 341.583, inNewYork(23, 7, 54)},
		{inNewYork(22, 16, 12), "340", "Dec 22 09:29AM EST", "48310", 0, time.Time{}},  // of the morning, before the regular trades
		{inNewYork(23, 7, 54), "0.0000", "", "0", 0, time.Time{}},                      // not traded
		{inNewYork(23, 7, 54), "341.5", "Dec 23 09:54AM EST", "48310", 0, time.Time{}}, // to come
	} {
		b := Backup{Clock: func() time.Time { return c.now }}
		q, ok := b.stockQuote("US:AAPL", strings.Split(fmt.Sprintf(line, c.price, c.at, c.volume), ","))
		at := int64(0)
		if !c.minute.IsZero() {
			at = c.minute.UnixMilli()
		}
		if !ok || q.Price != 341 || q.ExtPrice != c.want || q.ExtAt != at || (q.ExtVolume > 0) != (c.want > 0) {
			t.Errorf("%s %s: %+v", c.now, c.at, q)
		}
	}
}

func TestStockQuotes(t *testing.T) {
	body := readRecording(t, "sina_stocks.txt")
	asked := ""
	b := Backup{Clock: func() time.Time { return inNewYork(22, 13, 48) }, HTTP: &http.Client{Transport: backupTransport(func(r *http.Request) (*http.Response, error) {
		asked = r.URL.String()
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})}}
	got, err := b.StockQuotes(context.Background(), []string{"US:AAPL", "US:BRK-B", "US:TSLA", "TVC:SPX", "US:AAPL"})
	if err != nil || len(got) != 3 {
		t.Fatalf("%d quotes, %v", len(got), err)
	}
	if want := "https://hq.sinajs.cn/list=gb_aapl,gb_brk$b,gb_tsla"; asked != want {
		t.Errorf("asked %s", asked)
	}
	for _, q := range got {
		if q.Symbol != "US:AAPL" {
			continue
		}
		want := StockQuote{
			Symbol: "US:AAPL", Price: 341, Prev: 340.5, Open: 340, High: 342, Low: 339, Volume: 16e6, AvgVolume: 50e6,
			Turnover: 5.44e9, YearHigh: 360, YearLow: 240, Cap: 5e12, PE: 38.5, At: inNewYork(22, 13, 47).UnixMilli(),
		}
		if q != want {
			t.Errorf("got %+v", q)
		}
	}
	body = "<html>who are you</html>"
	if _, err := b.StockQuotes(context.Background(), []string{"US:AAPL"}); !errors.Is(err, ErrNoStocks) {
		t.Errorf("a page: %v", err)
	}
	if _, err := b.StockQuotes(context.Background(), make([]string, StockBatch+1)); err == nil {
		t.Error("too many at once")
	}
}
