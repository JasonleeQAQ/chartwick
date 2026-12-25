package market

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"
)

// Naver has no index of the NSE, and Sina's stands still.
func TestIndicesWithoutABackup(t *testing.T) {
	for _, id := range []string{"NSE:NIFTY", "NSE:BANKNIFTY"} {
		if (Backup{}).Has(id) {
			t.Error(id)
		}
	}
}

// The S&P 500 and the VIX share a request when both are wanted, with the other
// indices too; one that the shared answer lacks is asked for as before.
func TestOneRequestForTheIndices(t *testing.T) {
	const spx = `{"reutersCode":".INX","closePriceRaw":"7010.5","closePrice":"7,010.50","compareToPreviousClosePriceRaw":"20.5","compareToPreviousClosePrice":"20.5","localTradedAt":"2026-12-24T10:45:09-05:00","openPriceRaw":"6995","highPriceRaw":"7012.25","lowPriceRaw":"6990.75","accumulatedTradingVolumeRaw":"350000000"}`
	const vix = `{"reutersCode":".VIX","closePriceRaw":"16.2","closePrice":"16.2","compareToPreviousClosePriceRaw":"-0.4","compareToPreviousClosePrice":"-0.4","localTradedAt":"2026-12-24T10:30:09-05:00","openPriceRaw":"16.6","highPriceRaw":"16.7","lowPriceRaw":"16.1"}`
	for name, c := range map[string]struct {
		ids    []string
		shared string // the answer, "" for none
		asked  []string
		prices []float64
	}{
		"both":           {[]string{"CBOE:VIX", "TVC:SPX"}, spx + "," + vix, []string{"/worldstock/index/.INX,.VIX"}, []float64{16.2, 7010.5}},
		"one alone":      {[]string{"TVC:SPX"}, spx, []string{"/index/.INX/basic"}, []float64{7010.5}},
		"without one":    {[]string{"CBOE:VIX", "TVC:SPX"}, spx, []string{"/worldstock/index/.INX,.VIX", "/index/.VIX/basic"}, []float64{16.2, 7010.5}},
		"without either": {[]string{"CBOE:VIX", "TVC:SPX"}, "", []string{"/worldstock/index/.INX,.VIX", "/index/.VIX/basic", "hq.sinajs.cn"}, []float64{16.2}},
	} {
		var asked []string
		b := NewBackup(backupClient(t, func(r *http.Request) (*http.Response, error) {
			u := r.URL.String()
			asked = append(asked, u)
			switch {
			case strings.Contains(u, "/worldstock/index/") && c.shared != "":
				return backupReply(200, []byte(`{"datas":[`+c.shared+`]}`)), nil
			case strings.Contains(u, "/index/.INX/basic"):
				return backupReply(200, []byte(spx)), nil
			case strings.Contains(u, "/index/.VIX/basic"):
				return backupReply(200, []byte(vix)), nil
			}
			return backupReply(503, []byte("down")), nil
		}))
		b.Clock = func() time.Time { return time.Date(2026, 12, 24, 10, 45, 10, 0, newYork) }
		got, _ := b.Quotes(context.Background(), c.ids)
		var prices []float64
		for _, q := range got {
			prices = append(prices, q.Last)
		}
		if !slices.Equal(prices, c.prices) {
			t.Errorf("%s: %v, want %v", name, prices, c.prices)
		}
		if len(asked) != len(c.asked) {
			t.Errorf("%s: asked %v", name, asked)
			continue
		}
		for _, part := range c.asked {
			if !slices.ContainsFunc(asked, func(u string) bool { return strings.Contains(u, part) }) {
				t.Errorf("%s: asked %v, not %s", name, asked, part)
			}
		}
	}
}
