package markets

import (
	"context"
	"math"
	"slices"
	"strings"
	"testing"

	"candle/market"
)

type listSource struct {
	fakeSource
	quotes []market.StockQuote
}

func (l *listSource) Stocks(context.Context) ([]Listed, error) {
	var out []Listed
	for _, q := range l.quotes {
		out = append(out, Listed{Symbol: q.Symbol, Name: codeOf(q.Symbol) + " Inc.", Venue: "NYSE"})
	}
	return out, nil
}

func (l *listSource) Quotes(_ context.Context, symbols []string) ([]market.StockQuote, error) {
	var out []market.StockQuote
	for _, q := range l.quotes {
		if slices.Contains(symbols, q.Symbol) {
			out = append(out, q)
		}
	}
	return out, nil
}

func symbolsOf(r Reply) string {
	var out []string
	for _, x := range r.Rows {
		out = append(out, codeOf(x.Symbol))
	}
	return strings.Join(out, " ")
}

func TestQuery(t *testing.T) {
	src := &listSource{quotes: []market.StockQuote{
		{Symbol: "US:AAPL", Price: 102, Prev: 100, Open: 101, High: 104, Low: 100, Volume: 50, AvgVolume: 100, Turnover: 5000, Cap: 5e12, YearHigh: 120, YearLow: 51},
		{Symbol: "US:GOOG", Price: 98, Prev: 100, Cap: 3.6e12, Turnover: 10},
		{Symbol: "US:GOOGL", Price: 97, Prev: 100, Cap: 3.5e12, Turnover: 20},
		{Symbol: "US:JPM", Price: 300, Prev: 300, Cap: 8e11, Turnover: 1},
		{Symbol: "US:ZZZZ", Price: 1, Cap: 7e11}, // neither a sector nor the close before
	}}
	c := noon()
	s := open(t, src, t.TempDir(), c)
	s.lookAndWait()
	ask := func(q Query) Reply {
		if q.Limit == 0 {
			q.Limit = 100
		}
		return s.Stocks(context.Background(), q)
	}
	inf := math.Inf(1)
	for want, q := range map[string]Query{
		"AAPL GOOG GOOGL JPM ZZZZ":  {},
		"AAPL JPM GOOG GOOGL ZZZZ":  {Sort: "pct"},
		"GOOGL GOOG JPM AAPL ZZZZ":  {Sort: "pct", Up: true},
		"GOOG GOOGL":                {Sectors: []string{"communication"}},
		"ZZZZ":                      {Sectors: []string{"other"}},
		"AAPL GOOGL JPM ZZZZ":       {OneClass: true},
		"GOOG":                      {Where: []Between{{"pct", -2, 0}, {"cap", 1e12, inf}}},
		"GOOG GOOGL ":               {Text: "goo"},
		"JPM ":                      {Text: "jpm inc"},
		"GOOGL JPM":                 {Offset: 2, Limit: 2},
		"AAPL JPM GOOG GOOGL ZZZZ ": {Sort: "sector"},
		"":                          {Only: []string{}},
		"AAPL ZZZZ":                 {Only: []string{"US:ZZZZ", "US:AAPL", "TVC:SPX"}},
	} {
		if got := symbolsOf(ask(q)); got != strings.TrimSpace(want) {
			t.Errorf("%+v: %q, want %q", q, got, want)
		}
	}
	r := ask(Query{Limit: 1})
	a := r.Rows[0]
	if r.State != "ok" || r.Total != 5 || r.Count != 5 || r.AsOf != c.now().Unix() {
		t.Errorf("%+v", r)
	}
	if *a.Pct != 2 || *a.Chg != 2 || *a.Gap != 1 || *a.Range != 4 || *a.RelVolume != 0.5 || *a.FromHigh != -15 || *a.FromLow != 100 {
		t.Errorf("%+v", a)
	}
	if z := ask(Query{Text: "ZZZZ"}).Rows[0]; z.Pct != nil || z.Gap != nil || z.PE != nil || z.Volume != nil || z.Sector != "" {
		t.Errorf("a number that is not known: %+v", z)
	}
	if z := ask(Query{Text: "JPM"}).Rows[0]; z.Pct == nil || *z.Pct != 0 {
		t.Error("no change is a number too")
	}
}

func TestReplySaysWhatIsWrong(t *testing.T) {
	c := noon()
	src := &fakeSource{n: 500, failAt: 2}
	s := open(t, src, t.TempDir(), c)
	s.lookAndWait()
	r := s.Stocks(context.Background(), Query{Limit: 10})
	if r.State != "unavailable" || r.Count != 200 || len(r.Rows) != 10 || r.Next != c.now().Add(rest).Unix() || r.AsOf != c.now().Unix() {
		t.Errorf("%+v", r)
	}
	// A stock the source no longer has goes with the next round.
	src = &fakeSource{n: 300}
	s = open(t, src, t.TempDir(), c)
	s.lookAndWait()
	c.add(openAge)
	src.n = 299
	s.lookAndWait()
	if r := s.Stocks(context.Background(), Query{}); r.Count != 299 || r.State != "ok" {
		t.Errorf("%d %s", r.Count, r.State)
	}
}

func TestYearRangeHasToday(t *testing.T) {
	for _, c := range []struct{ price, dayLow, dayHigh, low, high, wantLow, wantHigh float64 }{
		{100, 98, 101, 50, 120, 50, 120},
		{101.45, 99, 102, 50, 100, 50, 102}, // a new high
		{49, 48, 52, 50, 120, 48, 120},
		{49, 0, 0, 50, 0, 49, 0},
		{500, 490, 510, 30, 60, 0, 0}, // ten became one
		{9, 8, 10, 50, 120, 0, 0},     // one became ten
	} {
		low, high := yearRange(Quote{StockQuote: market.StockQuote{Price: c.price, Low: c.dayLow, High: c.dayHigh, YearLow: c.low, YearHigh: c.high}})
		if low != c.wantLow || high != c.wantHigh {
			t.Errorf("%+v: %g to %g", c, low, high)
		}
	}
}
