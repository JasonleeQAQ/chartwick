package market

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"
)

// limitedHosts answers with hours of one market from listed to newest as the
// exchanges do when they are asked for many: Binance's spot, its perpetuals'
// second host and Bybit give 1000 for any more, the perpetuals refuse more
// than 1500, Bitget more than 1000, or 200 of its history. After good
// requests it is out of order.
func limitedHosts(t *testing.T, listed, newest int64, good int) *http.Client {
	const hour = int64(3_600_000)
	return &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		reply := func(status int, body string) (*http.Response, error) {
			return &http.Response{StatusCode: status, Status: fmt.Sprint(status), Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
		}
		if good--; good < 0 {
			return reply(502, "")
		}
		q := r.URL.Query()
		limit, _ := strconv.Atoi(q.Get("limit"))
		num := func(k string, or int64) int64 {
			if v, err := strconv.ParseInt(q.Get(k), 10, 64); err == nil {
				return v
			}
			return or
		}
		rows := func(end, start int64, limit int, newestFirst bool) string {
			var out []string
			for at := newest; at >= max(listed, start) && len(out) < limit; at -= hour {
				if at > end {
					continue
				}
				row := fmt.Sprintf(`["%d","1","2","0.5","1.5","10","0"]`, at)
				if r.URL.Host == "data-api.binance.vision" || r.URL.Host == "fapi.binance.com" {
					row = fmt.Sprintf(`[%d,"1","2","0.5","1.5","10",0]`, at)
				}
				if newestFirst {
					out = append(out, row)
				} else {
					out = append([]string{row}, out...)
				}
			}
			return "[" + strings.Join(out, ",") + "]"
		}
		switch r.URL.Host {
		case "data-api.binance.vision":
			return reply(200, rows(num("endTime", newest), 0, min(limit, 1000), false))
		case "fapi.binance.com":
			if limit > 1500 {
				return reply(400, `{"code":-1130,"msg":"Data sent for parameter 'limit' is not valid."}`)
			}
			return reply(200, rows(num("endTime", newest), 0, limit, false))
		case "api.bybit.com":
			return reply(200, `{"retCode":0,"result":{"list":`+rows(num("end", newest), 0, min(limit, 1000), true)+`}}`)
		case "api.bitget.com":
			most, end, start := 1000, num("endTime", newest), num("startTime", 0)
			if strings.HasSuffix(r.URL.Path, "/history-candles") {
				most, end = 200, end-hour // those that have closed by then
			}
			if limit > most {
				return reply(400, `{"code":"40053","msg":"Value range verification failed: limit should be between (0, 1000]"}`)
			}
			return reply(200, `{"code":"00000","data":`+rows(end, start, limit, false)+`}`)
		}
		t.Errorf("asked %s", r.URL)
		return reply(404, "")
	})}
}

var pagedMarkets = []string{"BTCUSDT", "BTCUSDT.P", "BYBIT:BTCUSDT", "BYBIT:BTCUSDT.P", "BITGET:BTCUSDT", "BITGET:BTCUSDT.P"}

// A strategy and a chart far back ask for thousands of bars at once. Fewer
// than that mean that the history begins there.
func TestManyBarsAtOnce(t *testing.T) {
	const hour = int64(3_600_000)
	newest := time.Now().UnixMilli() / hour * hour
	for _, id := range pagedMarkets {
		ex, _ := ExchangeOf(id)
		f := ex.Feed(limitedHosts(t, newest-4999*hour, newest, 1000), id)
		for _, c := range []struct {
			interval          string
			end               int64
			limit, want, step int
		}{{"1h", 0, 3300, 3300, 1}, {"1h", newest - 100*hour, 2500, 2500, 1}, {"1h", 0, 20_000, 5000, 1}, {"1h", 0, 1000, 1000, 1}, {"1h", 0, 7, 7, 1}} {
			bars, err := f.Klines(context.Background(), id, c.interval, c.end, c.limit)
			if err != nil || len(bars) != c.want {
				t.Errorf("%s: %d bars asked for, %d came, want %d: %v", id, c.limit, len(bars), c.want, err)
				continue
			}
			if last := bars[len(bars)-1].T; c.end == 0 && last != newest || c.end > 0 && last != c.end {
				t.Errorf("%s: %d bars end at %d", id, c.limit, last)
			}
			for i := 1; i < len(bars); i++ {
				if bars[i].T != bars[i-1].T+hour {
					t.Fatalf("%s: a bar at %d after the one at %d", id, bars[i].T, bars[i-1].T)
				}
			}
		}
	}
}

// Half of what was asked for is an error, not the beginning of the history.
func TestManyBarsHalfWay(t *testing.T) {
	const hour = int64(3_600_000)
	newest := time.Now().UnixMilli() / hour * hour
	for _, id := range pagedMarkets {
		ex, _ := ExchangeOf(id)
		f := ex.Feed(limitedHosts(t, newest-4999*hour, newest, 2), id)
		bars, err := f.Klines(context.Background(), id, "1h", 0, 4000)
		var status *StatusError
		if !errors.As(err, &status) || len(bars) != 0 {
			t.Errorf("%s: %d bars and %v", id, len(bars), err)
		}
	}
}

// What a venue refuses to search for says nothing of its prices.
func TestARefusedSearchIsNoOutage(t *testing.T) {
	status := http.StatusBadRequest
	y := Yahoo{Base: "https://yahoo.test", rest: &yahooRest{}, Backup: &yahooStub{}, HTTP: &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: status, Status: fmt.Sprint(status), Header: http.Header{}, Request: r,
			Body: io.NopCloser(strings.NewReader(`{"finance":{"result":null,"error":{"code":"Bad Request","description":"Invalid Search Query"}}}`))}, nil
	})}}
	for _, q := range []string{"トヨタ", "삼성전자"} {
		if _, err := y.Search(context.Background(), q); err != nil || y.Resting() {
			t.Errorf("%s: %v, resting %v", q, err, y.Resting())
		}
	}
	status = http.StatusBadGateway
	if _, err := y.Search(context.Background(), "apple"); err != nil || !y.Resting() {
		t.Errorf("an outage: %v, resting %v", err, y.Resting())
	}
}

// Sina knows the minutes of a pair by the name of its quote only. Asked for
// EURUSD it says "ticktime is null" (24 December 2026).
func TestSinaMinutesOfAPair(t *testing.T) {
	for id, name := range map[string]string{"FX:EURUSD": "fx_seurusd", "TVC:DXY": "DINIW"} {
		m, ok := backupMarketOf(id)
		if !ok {
			t.Fatalf("no backup of %s", id)
		}
		b := Backup{HTTP: &http.Client{Transport: answering(func(r *http.Request) string {
			if q, _ := url.ParseQuery(r.URL.RawQuery); q.Get("symbol") != name {
				return `/*<script>location.href='//sina.com';</script>*/ var _x=(ticktime is null);`
			}
			return `var _x=([{"d":"2026-12-24 08:00:00","o":"1.1","l":"1.0","h":"1.3","c":"1.2"},{"d":"2026-12-24 08:05:00","o":"1.2","l":"1.15","h":"1.4","c":"1.3"}]);`
		})}}
		iv, _ := ParseInterval("5m")
		_, bars, err := b.sinaFXMinutes(context.Background(), m, iv)
		if err != nil || len(bars) != 2 || bars[1].O != 1.2 || bars[1].L != 1.15 || bars[1].H != 1.4 || bars[1].C != 1.3 {
			t.Errorf("%s: %+v, %v", id, bars, err)
		}
	}
}
