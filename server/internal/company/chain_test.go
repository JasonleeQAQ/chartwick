package company

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// chainSites are both sources with made-up answers: values of ten days that
// have ended, and one of today.
func chainSites(t *testing.T, refuse func(path string) int) (*Web, func() []string) {
	t.Helper()
	today := time.Now().Unix() / 86_400
	var mu sync.Mutex
	var asked []string
	days := func(form string, times float64) string {
		var list []string
		for i := range 11 {
			list = append(list, fmt.Sprintf(form, (today-10+int64(i))*86_400, times*float64(i+1)))
		}
		return "[" + strings.Join(list, ",") + "]"
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		asked = append(asked, r.URL.String())
		mu.Unlock()
		if r.UserAgent() != userAgent || r.Header.Get("Cookie") != "" || r.Header.Get("Referer") != "" {
			t.Errorf("asked as %v", r.Header)
		}
		if s := refuse(r.URL.Path); s != 0 {
			w.WriteHeader(s)
			return
		}
		switch {
		case strings.HasPrefix(r.URL.Path, "/summary/fees/"):
			times := 10.0
			if r.URL.Query().Get("dataType") == "dailyRevenue" {
				times = 4
			}
			fmt.Fprintf(w, `{"name":"x","chains":["a",{"b":[1]}],"totalDataChart":%s,"totalDataChartBreakdown":[[1,{"x":2}]]}`, days("[%d,%g]", times))
		case strings.HasPrefix(r.URL.Path, "/v2/historicalChainTvl/"):
			fmt.Fprint(w, days(`{"date":%d,"tvl":%g}`, 1000))
		case strings.HasPrefix(r.URL.Path, "/protocol/"):
			fmt.Fprintf(w, `{"chainTvls":{"Ethereum":{"tvl":[{"date":1,"totalLiquidityUSD":7}]}},"tvl":%s}`, days(`{"date":%d,"totalLiquidityUSD":%g}`, 500))
		case r.URL.Path == "/v4/timeseries/asset-metrics":
			var list []string
			for i := range 10 {
				list = append(list, fmt.Sprintf(`{"asset":"btc","time":"%sT00:00:00.000000000Z","SplyCur":"%d.5","AdrBalCnt":null,"TxCnt":"NaN"}`, time.Unix((today-10+int64(i))*86_400, 0).UTC().Format(time.DateOnly), 100+i))
			}
			fmt.Fprintf(w, `{"data":[%s]}`, strings.Join(list, ","))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	web := NewWeb()
	web.Llama, web.CoinMetrics = srv.URL, srv.URL
	return web, func() []string { mu.Lock(); defer mu.Unlock(); return append([]string(nil), asked...) }
}

func answer(string) int { return 0 }

func TestFiguresOfANetwork(t *testing.T) {
	w, asked := chainSites(t, answer)
	c, err := w.Chain(context.Background(), "BTC")
	if err != nil || c.Protocol || strings.Join(c.Sources, ",") != "Coin Metrics,DefiLlama" {
		t.Fatalf("%+v %v", c, err)
	}
	today := time.Now().Unix() / 86_400
	for id, want := range map[string]float64{"fees": 100, "revenue": 40, "tvl": 10_000, "supply": 109.5} { // not that of today, which is not over
		d := c.Series[id]
		if len(d.V) != 10 || d.First != today-10 || d.V[9] != want {
			t.Errorf("%s: %+v", id, d)
		}
	}
	for _, id := range []string{"addresses", "transactions", "hashrate"} {
		if _, ok := c.Series[id]; ok {
			t.Errorf("%s from nothing", id)
		}
	}
	if len(asked()) != 4 {
		t.Errorf("asked %q", asked())
	}

	if c, err = w.Chain(context.Background(), "UNI"); err != nil || !c.Protocol || c.Series["tvl"].V[9] != 5000 {
		t.Errorf("a protocol: %+v %v", c, err)
	}
	if _, err = w.Chain(context.Background(), "../X"); !errors.Is(err, ErrNone) || len(asked()) != 8 {
		t.Errorf("%v, asked %q", err, asked())
	}
	// Every address is made of the fixed names alone.
	for code, p := range places {
		if strings.ContainsAny(p.metrics+p.network+p.fees+p.protocol, "/?&#%.") || p.metrics+p.network+p.fees+p.protocol == "" || (p.network == "") != (p.fees == "") || p.protocol != "" && p.network != "" {
			t.Errorf("%s: %+v", code, p)
		}
	}
}

// One source that refuses is left alone, and what the other tells is shown.
func TestARefusalOfOneSource(t *testing.T) {
	w, asked := chainSites(t, func(path string) int {
		if strings.HasPrefix(path, "/v4/") {
			return http.StatusTooManyRequests
		}
		return 0
	})
	w.CoinMetrics = strings.Replace(w.CoinMetrics, "127.0.0.1", "localhost", 1) // another host
	c, err := w.Chain(context.Background(), "BTC")
	var part partError
	if !errors.As(err, &part) || !errors.Is(err, ErrRefused) || len(c.Series) != 3 {
		t.Fatalf("%+v %v", c, err)
	}
	n := len(asked())
	if _, err = w.Chain(context.Background(), "BTC"); !errors.Is(err, errResting) || len(asked()) != n+3 {
		t.Errorf("%v, asked %q", err, asked()[n:])
	}
	if h := w.host(w.CoinMetrics); time.Until(h.until) < 59*time.Minute {
		t.Errorf("rests until %v", h.until)
	}
}

func TestDaysOutOfOrder(t *testing.T) {
	day := func(n int64) int64 { return (20_000 + n) * 86_400 }
	var l line
	for _, x := range []struct {
		n int64
		v float64
	}{{0, 0}, {1, 5}, {3, 7}, {3, 8}} { // a zero before it began, a gap, a day told twice
		if err := l.add(day(x.n), x.v); err != nil {
			t.Fatal(err)
		}
	}
	if len(l.V) != 3 || l.First != 20_001 || l.V[0] != 5 || !math.IsNaN(l.V[1]) || l.V[2] != 8 {
		t.Errorf("%+v", l)
	}
	if l.add(day(0), 1) == nil || l.add(day(mostDays+5), 1) == nil || len(l.V) != 3 {
		t.Errorf("%+v", l)
	}
	if d := l.before(20_003); len(d.V) != 1 {
		t.Errorf("%+v", d)
	}
	if d := l.before(3); len(d.V) != 0 {
		t.Errorf("%+v", d)
	}
}

// Answers that are no such thing, or far too long, are errors and small ones.
func TestStrangeAnswersOfTheChains(t *testing.T) {
	for name, body := range map[string]string{
		"no list": `{"totalDataChart":{"a":1}}`, "nothing": `{}`, "a page": `<html>`, "no date": `{"totalDataChart":[[null,1]]}`,
		"cut":  `{"totalDataChart":[[1700000000,1],`,
		"back": `{"totalDataChart":[[1700000000,1],[1600000000,1]]}`,
		"many": `{"totalDataChart":[` + strings.Repeat(`[1700000000,1],`, mostDays) + `[1700000000,1]]}`,
		"long": `{"name":"` + strings.Repeat("x", maxSummary) + `"}`,
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, body) }))
		w := NewWeb()
		w.Llama = srv.URL
		if d, err := w.summary(context.Background(), "x", "dailyFees"); err == nil {
			t.Errorf("%s: %+v", name, d)
		} else if len(err.Error()) > 200 {
			t.Errorf("%s: %d bytes of error", name, len(err.Error()))
		}
		srv.Close()
	}
}

func TestTheFiguresOfAPage(t *testing.T) {
	fees, tvl := Days{First: 20_000}, Days{First: 20_000}
	for i := range 400 {
		fees.V, tvl.V = append(fees.V, 1), append(tvl.V, float64(i+1))
	}
	for i := 370; i < 400; i++ {
		fees.V[i] = 1.23456789
	}
	c := Chain{Code: "BTC", Series: map[string]Days{"fees": fees, "tvl": tvl}, Sources: []string{llama}}
	n := c.network()
	if len(n.Figures) != 2 || n.Figures[0].ID != "fees" || n.Figures[1].ID != "tvl" {
		t.Fatalf("%+v", n)
	}
	f, v := n.Figures[0], n.Figures[1]
	if f.Value != 1.23457 || f.Sum == nil || *f.Sum != 37.037 || f.Change == nil || *f.Change != 23.46 || len(f.Days) != paneDays || f.Date != "2025-11-07" {
		t.Errorf("%+v sum %v change %v", f, *f.Sum, *f.Change)
	}
	if v.Sum != nil || v.Change == nil || *v.Change != 8.11 { // 400 to 370
		t.Errorf("%+v", v)
	}
	// Without a day there is no sum of 30.
	fees.V[380] = math.NaN()
	if f := c.network().Figures[0]; f.Sum != nil || f.Change != nil || f.Days[len(f.Days)-20] != nil {
		t.Errorf("%+v", f)
	}

	// A value counts six hours after its day, or from when it was read.
	first := int64(20_001) * 86_400
	list, ok := c.Points("COIN_TVL", first+400*86_400)
	if !ok || len(list) != 400 || list[0] != (Point{T: (first + 6*3600) * 1000, V: 1}) {
		t.Errorf("%+v", list[:1])
	}
	if list, _ = c.Points("COIN_TVL", first+399*86_400+3600); list[399].T != (first+399*86_400+3600)*1000 {
		t.Errorf("%+v", list[399])
	}
	if list, _ = c.Points("COIN_FEES", first); len(list) != 399 {
		t.Errorf("%d", len(list))
	}
	if _, ok = c.Points("COIN_NOTHING", first); ok {
		t.Error("a figure nobody has")
	}
}
