package markets

import (
	"context"
	"testing"

	"candle/market"
)

// At 9:10 in New York the source gives the quotes the date of the day and takes
// out all but the last close, as seen on 23 December 2026: the figures stay
// those of the days before until the first trade.
func TestFiguresStayBeforeTheFirstTrade(t *testing.T) {
	f := newDaySource(3)
	f.c.to(nyTime(22, 18, 30))
	s := openDaily(t, f, t.TempDir())
	s.steps(t, 3)
	ask := func() Reply {
		s.lookAndWait()
		return s.Stocks(context.Background(), Query{Limit: 9, Cols: []string{"perfM", "rsi"}})
	}
	evening := ask()
	if evening.Technical.Stocks != 3 || evening.Rows[0].Tech["perfM"] == 0 {
		t.Fatalf("%+v", evening.Technical)
	}
	f.c.to(nyTime(23, 9, 30))
	f.quote = func(q *market.StockQuote) {
		*q = market.StockQuote{Symbol: q.Symbol, Price: q.Prev, Prev: q.Prev, Cap: q.Cap, At: nyTime(23, 9, 10).UnixMilli()}
	}
	morning := ask()
	if morning.Rows[0].Open != nil {
		t.Fatal("the quotes are not those of the morning")
	}
	if morning.Technical.Stocks != 3 || morning.Technical.Left != 0 {
		t.Errorf("%+v", morning.Technical)
	}
	for i, r := range morning.Rows {
		if r.Tech["rsi"] == 0 || r.Tech["rsi"] != evening.Rows[i].Tech["rsi"] {
			t.Errorf("%s: %v, in the evening %v", r.Symbol, r.Tech, evening.Rows[i].Tech)
		}
	}
	// With the first trades the day counts.
	f.quote = nil
	f.c.to(nyTime(23, 9, 40))
	if r := ask(); r.Technical.Stocks != 3 || r.Rows[0].Open == nil || r.Rows[0].Tech["rsi"] == morning.Rows[0].Tech["rsi"] {
		t.Errorf("%+v, %v", r.Technical, r.Rows[0].Tech)
	}
}
