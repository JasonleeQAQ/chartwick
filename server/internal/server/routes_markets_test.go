package server_test

import (
	"context"
	"strings"
	"testing"

	"candle/market"

	"chartwick/internal/markets"
)

type threeStocks struct{}

func (threeStocks) Stocks(context.Context) ([]markets.Listed, error) {
	return []markets.Listed{{Symbol: "US:AAPL", Name: "Apple Inc."}, {Symbol: "US:XOM", Name: "Exxon"}, {Symbol: "US:JPM", Name: "JP Morgan"}}, nil
}

func (threeStocks) Funds(context.Context) ([]markets.Listed, error) {
	return []markets.Listed{{Symbol: "US:SPY", Name: "SPDR S&P 500", Kind: "equity"}, {Symbol: "US:TLT", Name: "Treasury", Kind: "bonds"}}, nil
}

func (threeStocks) Pools(_ context.Context, network string, page int) ([]markets.Pool, error) {
	return []markets.Pool{{Network: "eth", Address: "0x1", Name: "A / B", Price: 1}}, nil
}

func (threeStocks) Coins(_ context.Context, page int) ([]markets.Coin, error) {
	if page > 1 {
		return nil, nil
	}
	return []markets.Coin{{ID: "bitcoin", Code: "btc", Name: "Bitcoin", Price: 90000, Cap: 2e12, Rank: 1, Day: new(-1.0)}, {ID: "ethereum", Code: "eth", Name: "Ethereum", Price: 3000, Cap: 4e11, Rank: 2, Day: new(3.0)}}, nil
}

func (threeStocks) Quotes(_ context.Context, symbols []string) ([]market.StockQuote, error) {
	var out []market.StockQuote
	for _, s := range symbols {
		if c := map[string]float64{"US:AAPL": 5e12, "US:XOM": 6e11, "US:JPM": 8e11, "US:SPY": 7e11, "US:TLT": 5e10}[s]; c > 0 {
			out = append(out, market.StockQuote{Symbol: s, Price: 101, Prev: 100, Cap: c, AvgVolume: c / 1e4})
		}
	}
	return out, nil
}

func (threeStocks) Earnings(context.Context) (map[int]markets.Earned, error) {
	return map[int]markets.Earned{}, nil
}

func (threeStocks) Shares(context.Context) (map[int]markets.Filed, error) { return nil, nil }

func (threeStocks) Counts(context.Context, []string) (map[string]float64, error) { return nil, nil }

func TestMarketRoutes(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	var facts struct {
		Sector string
		Cap    float64
	}
	if s := env.call(t, cookie, "GET", "/api/markets/facts?symbol=NYSE:XOM", "", &facts); s != 200 || facts.Sector != "energy" || facts.Cap != 6e11 {
		t.Errorf("%d %+v", s, facts)
	}
	for path, want := range map[string]int{"?symbol=": 400, "?symbol=TVC:SPX": 404, "?symbol=US:NOSUCHX": 404} {
		if s := env.call(t, cookie, "GET", "/api/markets/facts"+path, "", nil); s != want {
			t.Errorf("facts%s = %d, want %d", path, s, want)
		}
	}
	type reply struct {
		State        string
		Total, Count int
		Rows         []struct{ Symbol string }
	}
	var all reply
	if s := env.call(t, cookie, "GET", "/api/markets/stocks?sort=cap&limit=2", "", &all); s != 200 || all.Total != 3 || all.Count != 3 || len(all.Rows) != 2 || all.Rows[0].Symbol != "US:AAPL" {
		t.Errorf("%d %+v", s, all)
	}
	if s := env.call(t, cookie, "GET", "/api/markets/stocks?symbols=US:XOM,US:NOSUCH", "", &all); s != 200 || all.Total != 1 || all.Rows[0].Symbol != "US:XOM" {
		t.Errorf("%d %+v", s, all)
	}
	var some reply
	if s := env.call(t, cookie, "GET", "/api/markets/stocks?sector=energy,financials&f=cap:7e11:&f=pct:0:2", "", &some); s != 200 || some.Total != 1 || some.Rows[0].Symbol != "US:JPM" {
		t.Errorf("%d %+v", s, some)
	}
	if s := env.call(t, cookie, "GET", "/api/markets/stocks?f=pct:out:-5,0&f=cap:gt:7e11", "", &some); s != 200 || some.Total == 0 {
		t.Errorf("%d %+v", s, some)
	}
	if s := env.call(t, cookie, "GET", "/api/markets/stocks?f=price:up:ema.50:5&cols=rsi.21&sort=sma.100", "", &some); s != 200 || some.Total != 0 { // no days are kept here
		t.Errorf("%d %+v", s, some)
	}
	if s := env.call(t, cookie, "GET", "/api/markets/stocks?country=US&index=ndx&sort=country", "", &some); s != 200 || some.Total == 0 {
		t.Errorf("%d %+v", s, some)
	}
	if s := env.call(t, cookie, "GET", "/api/markets/stocks?country=NL&index=ndx", "", &some); s != 200 || some.Total != 0 {
		t.Errorf("%d %+v", s, some)
	}
	for _, q := range []string{"f=price:above:3", "f=price:gt:rsi", "f=price:up:ema.50:11", "cols=rsi.1", "sort=ema.201", "cols=sma.2,sma.3,sma.4,sma.5,sma.6,sma.7,sma.8&sort=ema.2&f=rsi.9:gt:50"} {
		if s := env.call(t, cookie, "GET", "/api/markets/stocks?"+q, "", nil); s != 400 {
			t.Errorf("%s = %d", q, s)
		}
	}
	for _, q := range []string{"sort=secret", "limit=-1", "symbols=" + strings.Repeat(",", 100), "offset=x", "f=cap", "f=name:1:2", "f=cap:a:", "f=cap:NaN:", "list=nosuch", "sector=" + strings.Repeat(",", 100), "index=" + strings.Repeat(",", 100)} {
		if s := env.call(t, cookie, "GET", "/api/markets/stocks?"+q, "", nil); s != 400 {
			t.Errorf("%s = %d", q, s)
		}
	}
}

func TestFundsCoinsAndLists(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	type reply struct {
		Total int
		Rows  []struct{ Symbol, Sector, Code string }
		Tops  []struct {
			ID   string
			Rows []struct{ Symbol string }
		}
		Groups []struct {
			ID    string
			Count int
		}
		Breadth struct{ Up, Down int }
	}
	var funds reply
	if s := env.call(t, cookie, "GET", "/api/markets/funds?sector=bonds", "", &funds); s != 200 || funds.Total != 1 || funds.Rows[0].Symbol != "US:TLT" {
		t.Errorf("%d %+v", s, funds)
	}
	// Funds and coins report nothing, and an empty answer would hide the mistake.
	for _, q := range []string{"funds?cols=roe.t", "funds?sort=roe.t", "coins?f=roe.t:1:", "funds?f=roe.t:gt:1", "coins?cols=rsi.21", "funds?country=US", "coins?cols=extPct", "coins?sort=extPct", "lists?market=coins&cols=extPct", "coins?sort=country", "coins?f=price:gt:open", "coins?f=price:up:3", "lists?market=coins&f=price:up:3"} {
		if s := env.call(t, cookie, "GET", "/api/markets/"+q, "", nil); s != 400 {
			t.Errorf("%s = %d", q, s)
		}
	}
	for _, path := range []string{"stocks?cols=extPct,extVolume&sort=extChg", "funds?f=extPct:gt:1", "lists?cols=extPct", "lists?market=funds&cols=extPct"} {
		var out struct{ Extended *struct{ Session string } }
		if s := env.call(t, cookie, "GET", "/api/markets/"+path, "", &out); s != 200 || out.Extended == nil {
			t.Errorf("%s = %d %+v", path, s, out)
		}
	}
	var above reply
	if s := env.call(t, cookie, "GET", "/api/markets/funds?f=price:gt:0", "", &above); s != 200 || above.Total == 0 {
		t.Errorf("%d %+v", s, above)
	}
	var coins reply
	if s := env.call(t, cookie, "GET", "/api/markets/coins?sort=rank&dir=asc&q=bt", "", &coins); s != 200 || coins.Total != 1 || coins.Rows[0].Code != "BTC" || coins.Rows[0].Symbol != "COIN:bitcoin" {
		t.Errorf("%d %+v", s, coins)
	}
	for path, want := range map[string]int{"pairs": 404, "pools": 200, "lists?market=pools": 400} { // no pairs are given to this server
		if s := env.call(t, cookie, "GET", "/api/markets/"+path, "", nil); s != want {
			t.Errorf("%s = %d", path, s)
		}
	}
	var lists reply
	if s := env.call(t, cookie, "GET", "/api/markets/lists?market=coins&n=1", "", &lists); s != 200 || lists.Breadth.Up != 1 || lists.Breadth.Down != 1 || lists.Tops[0].ID != "gainers" || lists.Tops[0].Rows[0].Symbol != "COIN:ethereum" {
		t.Errorf("%d %+v", s, lists)
	}
	var stocks reply
	if s := env.call(t, cookie, "GET", "/api/markets/lists?f=cap:7e11:", "", &stocks); s != 200 || stocks.Breadth.Up != 2 || len(stocks.Groups) != 2 || len(stocks.Tops) != 11 {
		t.Errorf("%d %+v", s, stocks)
	}
	if s := env.call(t, cookie, "GET", "/api/markets/lists?by=industry&industry=Systems+Software&industry=Integrated+Oil+%26+Gas&venue=", "", &stocks); s != 200 || len(stocks.Groups) != 1 || stocks.Groups[0].ID != "Integrated Oil & Gas" {
		t.Errorf("%d %+v", s, stocks.Groups)
	}
	for path, want := range map[string]int{"": 200, "?group=500": 200, "?group=realestate": 200, "?group=501": 400, "?group=../x": 400} {
		var breadth struct {
			State  string
			Groups []struct{ ID string }
		}
		if s := env.call(t, cookie, "GET", "/api/markets/breadth"+path, "", &breadth); s != want || s == 200 && (breadth.State != "ok" || breadth.Groups == nil) {
			t.Errorf("breadth%s = %d %+v", path, s, breadth)
		}
	}
	for path, want := range map[string]int{"": 400, "?symbol=US:AAPL": 404, "?symbol=TVC:SPX": 404} { // no days are kept here
		if s := env.call(t, cookie, "GET", "/api/markets/line"+path, "", nil); s != want {
			t.Errorf("line%s = %d", path, s)
		}
	}
	for q, want := range map[string]int{"symbols=US:AAPL,US:MSFT&days=63": 200, "symbols=US:AAPL&days=252&tf=1W&candles=1": 200, "symbols=US:AAPL": 400, "symbols=US:AAPL&days=4": 400,
		"symbols=US:AAPL&days=505": 400, "symbols=US:AAPL&days=63&tf=1h": 400, "symbols=&days=63": 400, "days=63&symbols=US:A" + strings.Repeat(",US:A", 60): 400} {
		if s := env.call(t, cookie, "GET", "/api/markets/charts?"+q, "", nil); s != want {
			t.Errorf("charts?%.60s = %d", q, s)
		}
	}
	for _, q := range []string{"market=moon", "n=0", "n=x", "f=cap"} {
		if s := env.call(t, cookie, "GET", "/api/markets/lists?"+q, "", nil); s != 400 {
			t.Errorf("%s: %d", q, s)
		}
	}
}
