package server_test

import (
	"context"
	"net/http"
	"testing"

	"candle/market"
)

func (threeStocks) AbroadQuotes(_ context.Context, symbols []string) ([]market.AbroadQuote, error) {
	var out []market.AbroadQuote
	for _, s := range symbols {
		if s == "HKEX:00700" || s == "TSE:7203" {
			out = append(out, market.AbroadQuote{Symbol: s, Name: "One", NameZh: "一", Price: 11, Prev: 10, Cap: 1e12, At: 1})
		}
	}
	return out, nil
}

func TestStocksOfOtherCountries(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	type reply struct {
		State, Market, Currency string
		Total                   int
		Hours                   struct{ Tz string }
		Rows                    []struct{ Symbol, Name, NameZh string }
		Breadth                 struct{ Up int }
	}
	for path, currency := range map[string]string{"stocks?market=hk": "HKD", "stocks?market=jp&sort=pct&f=price:gt:open": "JPY", "lists?market=hk&by=industry": "HKD", "stocks?market=cn&cols=rsi,ema.21&f=price:up:sma.50:3": "CNY"} {
		var got reply
		if s := env.call(t, cookie, "GET", "/api/markets/"+path, "", &got); s != 200 || got.Currency != currency || got.Hours.Tz == "" {
			t.Errorf("%s = %d %+v", path, s, got)
		}
	}
	var got reply
	if s := env.call(t, cookie, "GET", "/api/markets/stocks?market=hk&q=%E4%B8%80", "", &got); s != 200 || got.Total != 1 || got.Rows[0].Symbol != "HKEX:00700" || got.Rows[0].NameZh != "一" {
		t.Errorf("%d %+v", s, got)
	}
	for _, q := range []string{"stocks?market=moon", "stocks?market=funds", "stocks?market=hk&cols=revenue.t", "stocks?market=hk&cols=beta", "stocks?market=hk&sort=beta", "stocks?market=hk&country=US", "stocks?market=hk&index=hsi", "lists?market=cn&index=csi300", "stocks?market=jp&index=topix100",
		"stocks?sort=pct5", "stocks?market=us&f=yield:1:", "funds?sort=pct5", "coins?f=yield:1:", "lists?f=pct5:1:", "lists?market=moon"} {
		if s := env.call(t, cookie, "GET", "/api/markets/"+q, "", nil); s != 400 {
			t.Errorf("%s = %d", q, s)
		}
	}
	// No list of shares: the page offers none of these markets.
	var offers struct{ Markets []struct{ Market string } }
	if s := env.call(t, cookie, "GET", "/api/markets/abroad", "", &offers); s != 200 || offers.Markets == nil || len(offers.Markets) != 0 {
		t.Errorf("%d %+v", s, offers)
	}
	if s := env.call(t, &http.Cookie{Name: "other", Value: "none"}, "GET", "/api/markets/abroad", "", nil); s != 401 {
		t.Errorf("without a login: %d", s)
	}
}
