package market

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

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
