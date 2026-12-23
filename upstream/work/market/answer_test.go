package market

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
)

// Four megabytes of nothing were up to 563 MB in memory.
func TestBarsOfEmptyPartsTakeLittleMemory(t *testing.T) {
	const size = 4 << 20
	of := func(head, part, tail string) string {
		return head + strings.Repeat(part+",", size/(len(part)+1)) + part + tail
	}
	try := func(name string, f Feed, symbol string) {
		var err error
		used := allocated(func() { _, err = f.Klines(context.Background(), symbol, "1h", 0, 500) })
		if err == nil || used > 40 {
			t.Errorf("%s: %d MB, %v", name, used, err)
		}
	}
	client := func(body string) *http.Client {
		return &http.Client{Transport: answering(func(*http.Request) string { return body })}
	}
	for name, body := range map[string]string{
		"results": of(`{"chart":{"result":[`, `{}`, `]}}`), "quotes": of(`{"chart":{"result":[{"indicators":{"quote":[`, `{}`, `]}}]}}`),
		"adjusted": of(`{"chart":{"result":[{"indicators":{"adjclose":[`, `{}`, `]}}]}}`), "closes": of(`{"chart":{"result":[{"indicators":{"quote":[{"close":[`, `1`, `]}]}}]}}`),
		"splits": of(`{"chart":{"result":[{"events":{"splits":{"a":[`, `[]`, `]}}}]}}`),
	} {
		y := NewYahoo(client(body))
		try("Yahoo's "+name, y, "US:AAPL")
	}
	for _, part := range []string{`{}`, `[]`, `[""]`, `1`} {
		for _, form := range [][2]string{{`[`, `]`}, {`{"code":"00000","data":[`, `]}`}, {`{"retCode":0,"result":{"list":[`, `]}}`}, {`{"data":{"ohlc":[`, `]}}`}, {`{"bars":[`, `]}`}, {`{"success":true,"data":{"time":[`, `]}}`}} {
			body := of(form[0], part, form[1])
			for _, ex := range Exchanges {
				if ex.Spot != nil {
					try(fmt.Sprintf("%s %s%s", ex.Name, form[0], part), ex.Spot(client(body)), "X:BTCUSDT")
				}
				if ex.Perp != nil {
					try(fmt.Sprintf("%s perpetuals %s%s", ex.Name, form[0], part), ex.Perp(client(body)), "X:BTCUSDT.P")
				}
			}
		}
	}
}

// The longest answer there is: 20,000 bars.
func TestTheLongestChartIsRead(t *testing.T) {
	const n = 20_000
	at := make([]int64, n)
	prices, volumes := make([]float64, n), make([]int, n)
	for i := range at {
		at[i], prices[i], volumes[i] = 1_600_000_000+int64(i)*60, 123.45000457763672, 12_345_678
	}
	body, err := json.Marshal(map[string]any{"chart": map[string]any{"result": []any{map[string]any{
		"meta": map[string]any{"exchangeTimezoneName": "America/New_York", "dataGranularity": "1m"}, "timestamp": at,
		"indicators": map[string]any{"quote": []any{map[string]any{"open": prices, "high": prices, "low": prices, "close": prices, "volume": volumes}}, "adjclose": []any{map[string]any{"adjclose": prices}}},
	}}}})
	if err != nil {
		t.Fatal(err)
	}
	read, err := readAnswer(strings.NewReader(string(body)), "https://query1.finance.yahoo.com/v8/finance/chart/X?interval=1m")
	if err != nil {
		t.Fatal(err)
	}
	if c, err := parseChart(read, "1m"); err != nil || len(c.Bars) < n-1 {
		t.Errorf("%d bars of %d bytes, %v", len(c.Bars), len(body), err)
	}
}

func TestHowLongAnAnswerMayBe(t *testing.T) {
	long := `"` + strings.Repeat("x", mostAnswer) + `"`
	if _, err := readAnswer(strings.NewReader(long), "https://x/api/v3/klines?a=b"); err == nil {
		t.Error("bars of more than 8 MB are read")
	}
	if _, err := readAnswer(strings.NewReader(long), "https://x/fapi/v1/exchangeInfo"); err != nil {
		t.Error(err)
	}
}
