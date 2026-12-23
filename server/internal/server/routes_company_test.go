package server_test

import (
	"context"
	"testing"

	"chartwick/internal/company"
)

type companies struct{}

func (companies) Profile(_ context.Context, code string) (company.Profile, error) {
	return company.Profile{Name: code}, nil
}
func (companies) Financials(context.Context, string) (company.Financials, error) {
	return company.Financials{Currency: "USD"}, nil
}
func (companies) Statements(context.Context, string) (company.Statements, error) {
	return company.Statements{Currency: "USD"}, nil
}
func (companies) Filings(context.Context, string) ([]company.Filing, error) {
	return []company.Filing{{Form: "10-K"}}, nil
}
func (companies) Coins(context.Context) ([]company.Coin, error) {
	return []company.Coin{{Code: "BTC", Name: "Bitcoin"}}, nil
}
func (companies) Chain(_ context.Context, code string) (company.Chain, error) {
	return company.Chain{Code: code, Series: map[string]company.Days{"fees": {First: 20000, V: []float64{1, 2}}}}, nil
}
func (companies) News(_ context.Context, q company.Query) ([]company.Headline, error) {
	return []company.Headline{{Title: q.Words}}, nil
}

func TestCompanyRoutes(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	var got struct {
		Symbol, Status string
		Data           struct{ Name, Currency string }
	}
	for path, want := range map[string]string{
		"/api/company/profile?symbol=US:MU": "US:MU ok MU ", "/api/company/financials?symbol=US:MU": "US:MU ok  USD",
		"/api/company/coin?symbol=BITSTAMP:BTCUSD": "BITSTAMP:BTCUSD ok Bitcoin ", "/api/company/coin?symbol=US:MU": "US:MU none  ",
		"/api/company/chain?symbol=BITSTAMP:BTCUSD": "BITSTAMP:BTCUSD ok  ", "/api/company/chain?symbol=US:MU": "US:MU none  ",
		"/api/company/statements?symbol=US:MU&period=TTM": "US:MU ok  USD", "/api/company/statements?symbol=US:MU&period=FH": "US:MU none  ",
		"/api/company/profile?symbol=BITSTAMP:BTCUSD": "BITSTAMP:BTCUSD none  ",
		"/api/company/segments?symbol=US:MU&all=1":    "US:MU off  ", "/api/company/segments": " off  ",
	} {
		got.Symbol, got.Status, got.Data.Name, got.Data.Currency = "", "", "", ""
		if s := env.call(t, cookie, "GET", path, "", &got); s != 200 || got.Symbol+" "+got.Status+" "+got.Data.Name+" "+got.Data.Currency != want {
			t.Errorf("%s = %d %+v", path, s, got)
		}
	}
	var news struct{ Data []struct{ Title string } }
	if s := env.call(t, cookie, "GET", "/api/news?symbol=BITSTAMP:BTCUSD&lang=zh", "", &news); s != 200 || len(news.Data) != 1 || news.Data[0].Title != "比特币" {
		t.Errorf("%d %+v", s, news)
	}
	for _, p := range []string{"/api/company/profile", "/api/company/financials", "/api/company/statements", "/api/company/filings", "/api/company/segments", "/api/company/coin", "/api/company/chain", "/api/news"} {
		if s := env.call(t, cookie, "GET", p+"?symbol=../x", "", nil); s != 400 {
			t.Errorf("%s = %d", p, s)
		}
	}
}
