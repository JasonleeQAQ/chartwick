package derivs

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"candle/market"
	"candle/pine"
)

const hour = int64(3_600_000)

func testSource(t *testing.T, now time.Time) (*Source, *[]string) {
	t.Helper()
	var asked []string
	mux := http.NewServeMux()
	mux.HandleFunc("/futures/data/openInterestHist", func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.Query().Get("period"))
		end, _ := strconv.ParseInt(r.URL.Query().Get("endTime"), 10, 64)
		var rows []map[string]any
		for t := end/hour*hour - 499*hour; t <= end; t += hour {
			if t >= now.UnixMilli()-30*day {
				rows = append(rows, map[string]any{"timestamp": t, "sumOpenInterest": strconv.FormatInt(t/hour, 10)})
			}
		}
		_ = json.NewEncoder(w).Encode(rows)
	})
	mux.HandleFunc("/fapi/v1/fundingRate", func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, "funding")
		end, _ := strconv.ParseInt(r.URL.Query().Get("endTime"), 10, 64)
		var rows []map[string]any
		for t := end/(8*hour)*8*hour - 999*8*hour; t <= end; t += 8 * hour {
			rows = append(rows, map[string]any{"fundingTime": t + 3, "fundingRate": strconv.FormatInt(t/hour%24, 10)})
		}
		_ = json.NewEncoder(w).Encode(rows)
	})
	mux.HandleFunc("/fapi/v1/markPriceKlines", func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, "mark")
		http.Error(w, "slow down", http.StatusTooManyRequests)
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	s := New()
	s.HTTP, s.Futures, s.CFTC = srv.Client(), srv.URL, srv.URL
	s.Now = func() time.Time { return now }
	return s, &asked
}

func TestHas(t *testing.T) {
	s := New()
	for id, want := range map[string]bool{
		"BTCUSDT.P_OI": true, "BINANCE:BTCUSDT_LSR_TAKER": true, "COT:13874A_COMMERCIAL_NET": true,
		"US:AAPL_OI": false, "BTCUSDT": false, "BTCUSDT_NOPE": false, "COT:1' or 1=1_COMMERCIAL_NET": false, "BYBIT:BTCUSDT_OI": false,
	} {
		if s.Has(id) != want {
			t.Errorf("%s: %v", id, !want)
		}
	}
	if _, err := s.Bars(context.Background(), "US:AAPL_OI", hour, 0, hour); !errors.Is(err, pine.ErrNoSymbol) {
		t.Errorf("another symbol: %v", err)
	}
}

func TestLevelsAndSteps(t *testing.T) {
	now := time.Date(2026, 3, 10, 12, 30, 0, 0, time.UTC)
	s, asked := testSource(t, now)
	to := now.UnixMilli()
	list, err := s.Bars(context.Background(), "BINANCE:BTCUSDT.P_OI", 4*hour, to-10*day, to)
	if err != nil || len(list) == 0 {
		t.Fatal(list, err)
	}
	for _, b := range list {
		if b.T%(4*hour) != 0 || b.O != float64(b.T/hour) || b.T+4*hour < to && b.C != b.O+4 {
			t.Fatalf("%+v", b)
		}
	}
	if newest := list[len(list)-1]; newest.C != float64(to/hour) {
		t.Errorf("the newest: %+v", newest)
	}
	n := len(*asked)
	for range 5 { // kept
		if _, err := s.Bars(context.Background(), "BTCUSDT_OI", 4*hour, to-10*day, to); err != nil {
			t.Fatal(err)
		}
	}
	if len(*asked) != n || (*asked)[0] != "4h" {
		t.Errorf("asked %v", *asked)
	}
	// Older than the exchange keeps: not asked for without end.
	if list, err = s.Bars(context.Background(), "BTCUSDT_OI", day, to-900*day, to); err != nil || len(list) < 28 || len(list) > 31 {
		t.Errorf("%d days, %v", len(list), err)
	}

	list, err = s.Bars(context.Background(), "BTCUSDT_FUNDING", hour, to-3*day, to)
	if err != nil || len(list) != 72 {
		t.Fatal(len(list), err)
	}
	for _, b := range list {
		if want := float64(b.T / hour % 24 / 8 * 8); b.C != want {
			t.Fatalf("at %d h: %v", b.T/hour%24, b.C)
		}
	}
}

func TestAFailingSourceRests(t *testing.T) {
	now := time.Date(2026, 3, 10, 12, 30, 0, 0, time.UTC)
	s, asked := testSource(t, now)
	for range 5 {
		if _, err := s.Bars(context.Background(), "BTCUSDT_MARK", hour, now.UnixMilli()-day, now.UnixMilli()); err == nil || !strings.Contains(err.Error(), "429") {
			t.Fatal(err)
		}
	}
	if len(*asked) != 1 {
		t.Errorf("asked %d times", len(*asked))
	}
}

func TestForcedOrdersAreGathered(t *testing.T) {
	now := time.Date(2026, 3, 10, 12, 30, 0, 0, time.UTC)
	s, _ := testSource(t, now)
	told := make(chan struct{})
	s.Orders = func(ctx context.Context, symbol string, fn func(market.ForceOrder)) error {
		if symbol != "BTCUSDT.P" {
			t.Errorf("followed %s", symbol)
		}
		fn(market.ForceOrder{T: now.UnixMilli(), Sell: true, Price: 10, Qty: 2})
		fn(market.ForceOrder{T: now.UnixMilli() + 1000, Price: 10, Qty: 1})
		close(told)
		<-ctx.Done()
		return ctx.Err()
	}
	ask := func(side string) []market.Bar {
		list, err := s.Bars(context.Background(), "BTCUSDT.P_LIQ_"+side, hour, now.UnixMilli()-day, now.UnixMilli()+1)
		if err != nil {
			t.Fatal(err)
		}
		return list
	}
	ask("LONG")
	<-told
	long, short := ask("LONG"), ask("SHORT")
	if len(long) != 1 || long[0].C != 20 || short[0].C != 10 {
		t.Errorf("%+v %+v", long, short)
	}
	s.Close()
}

func TestOpens(t *testing.T) {
	at := func(m time.Month, d int) int64 { return time.Date(2026, m, d, 0, 0, 0, 0, time.UTC).UnixMilli() }
	if w := opens(7*day, at(1, 1), at(1, 20)); len(w) != 3 || w[0] != at(1, 5) {
		t.Errorf("weeks: %v", w)
	}
	if m := opens(30*day, at(1, 2), at(4, 1)); len(m) != 2 || m[0] != at(2, 1) || m[1] != at(3, 1) {
		t.Errorf("months: %v", m)
	}
}

// The real addresses, asked only on demand: CHARTWICK_LIVE=1.
func TestLive(t *testing.T) {
	if os.Getenv("CHARTWICK_LIVE") == "" {
		t.Skip("asks the network")
	}
	s := New()
	now := time.Now().UnixMilli()
	for _, id := range []string{"BTCUSDT.P_OI", "BTCUSDT_FUNDING", "BTCUSDT_LSR_ACCOUNTS", "BTCUSDT_LSR_TOP_ACCOUNTS", "BTCUSDT_LSR_TOP_POSITIONS",
		"BTCUSDT_LSR_TAKER", "BTCUSDT_MARK", "BTCUSDT_INDEX", "COT:133741_NONCOMMERCIAL_NET", "COT:088691_COMMERCIAL_NET", "COT:13874A_NONREPORTABLE_NET"} {
		list, err := s.Bars(context.Background(), id, 4*hour, now-20*day, now)
		if err != nil || len(list) < 100 {
			t.Errorf("%s: %d bars, %v", id, len(list), err)
			continue
		}
		t.Logf("%s: %d bars, %+v", id, len(list), list[len(list)-1])
	}
}
