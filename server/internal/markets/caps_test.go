package markets

import (
	"context"
	"errors"
	"testing"
	"time"

	"candle/market"
)

func TestWorth(t *testing.T) {
	count := func(n, against float64) Count { return Count{Shares: n, Against: against} }
	for name, c := range map[string]struct {
		filed  Filed
		second Count
		want   float64
		from   string
	}{
		"the filing agrees":                      {filed: Filed{Cover: 101}, want: 1000},
		"nothing to hold it against":             {want: 1000, from: capQuoted},
		"a filing of a quarter, alone":           {filed: Filed{Cover: 25}, from: capUnsure},
		"a split since the first page":           {filed: Filed{Cover: 50, Other: []float64{99.8}}, want: 1000},
		"receipts for ten shares":                {filed: Filed{Cover: 1000}, second: count(100, 100), want: 1000},
		"the quote counts a quarter":             {filed: Filed{Cover: 430, Other: []float64{431}}, second: count(431, 100), want: 4300, from: capFiled},
		"three that differ":                      {filed: Filed{Cover: 300}, second: count(30, 100), from: capUnsure},
		"two that differ, one class or all":      {filed: Filed{Other: []float64{39}}, second: count(38, 100), from: capUnsure},
		"the diluted ones bear it out":           {filed: Filed{Other: []float64{101}}, second: count(45, 100), want: 1000},
		"the second one bears it out":            {second: count(98, 100), want: 1000},
		"a split since the second one was asked": {filed: Filed{Cover: 10}, second: count(10, 10), from: capUnsure},
		"the second one knows nothing":           {filed: Filed{Cover: 10}, second: count(0, 100), from: capUnsure},
	} {
		got, from := worth(market.StockQuote{Price: 10, Cap: 1000}, c.filed, c.second)
		if got != c.want || from != c.from {
			t.Errorf("%s: %v %q", name, got, from)
		}
	}
	if got, from := worth(market.StockQuote{Price: 10}, Filed{Cover: 5}, Count{}); got != 0 || from == capFiled {
		t.Errorf("a value that no quote gives is made up: %v %q", got, from)
	}
}

type corSource struct {
	fakeSource
	price float64
}

func (c *corSource) Stocks(context.Context) ([]Listed, error) {
	return []Listed{{Symbol: "US:AAPL"}, {Symbol: "US:COR"}}, nil
}

func (c *corSource) Quotes(context.Context, []string) ([]market.StockQuote, error) {
	return []market.StockQuote{{Symbol: "US:AAPL", Price: 10, Cap: 1000, PE: 20}, {Symbol: "US:COR", Price: c.price, Cap: 500, PE: 20}}, nil
}

func TestCapsAreHeldAgainstTheFilings(t *testing.T) {
	src, c, dir := &corSource{price: 5}, noon(), t.TempDir()
	src.shares = map[int]Filed{CIK("US:AAPL"): {Cover: 100}, CIK("US:COR"): {Cover: 400}}
	src.counting = errors.New("501")
	s := open(t, src, dir, c)
	row := func() Row {
		t.Helper()
		s.lookAndWait()
		s.lookAndWait()
		for _, r := range s.Stocks(context.Background(), Query{Limit: 10}).Rows {
			if r.Symbol == "US:COR" {
				return r
			}
		}
		t.Fatal("not in the table")
		return Row{}
	}
	r := row()
	if r.Cap != nil || r.CapFrom != capUnsure {
		t.Errorf("without a third number: %v %q", r.Cap, r.CapFrom)
	}
	if out := s.Stocks(context.Background(), Query{Limit: 10}); out.State != "ok" || out.CountsNext == 0 || len(src.counted) != 1 {
		t.Errorf("%+v after %d requests", out, len(src.counted))
	}
	if len(src.counted[0]) != 1 || src.counted[0][0] != "US:COR" {
		t.Errorf("asked for %v, Apple's is borne out", src.counted[0])
	}
	c.add(rest + time.Minute)
	src.counting, src.counts = nil, map[string]float64{"US:COR": 401}
	if r = row(); r.Cap == nil || *r.Cap != 2000 || r.CapFrom != capFiled {
		t.Errorf("%v %q", r.Cap, r.CapFrom)
	}
	if f, _ := s.Facts(context.Background(), "US:COR"); f.Cap != 2000 || f.CapFrom != capFiled {
		t.Errorf("facts: %+v", f)
	}
	if a := s.About("US:COR"); a.Shares != 400 || a.Sector != "Health Care" {
		t.Errorf("for scripts: %+v", a)
	}
	if a := s.About("BTCUSDT"); a != (About{}) {
		t.Errorf("of a coin: %+v", a)
	}
	n := len(src.counted)
	row()
	if len(src.counted) != n {
		t.Error("asked again at once")
	}
	// Two for one: until the second source has the new number there is no value.
	c.add(openAge)
	src.price, src.counts = 2.5, nil
	if r = row(); r.Cap != nil || len(src.counted) != n+1 {
		t.Errorf("after a split: %v, asked %d times", r.Cap, len(src.counted)-n)
	}
}

func TestARefusedFilingKeepsTheEarnings(t *testing.T) {
	src, c := &corSource{price: 5}, noon()
	src.sharing = errors.New("403")
	s := open(t, src, t.TempDir(), c)
	s.lookAndWait()
	s.lookAndWait()
	out := s.Stocks(context.Background(), Query{Limit: 10})
	if src.filed != 1 || out.State != "ok" || out.EarningsAt == 0 || out.FilingsNext == 0 || len(out.Rows) != 2 || out.Rows[0].CapFrom != capQuoted {
		t.Errorf("%+v, asked %d times", out, src.filed)
	}
	c.add(rest + time.Minute)
	src.sharing = nil
	s.lookAndWait()
	if out = s.Stocks(context.Background(), Query{Limit: 10}); src.filed != 1 || out.FilingsNext != 0 {
		t.Errorf("%+v, the earnings read %d times", out, src.filed)
	}
}

func TestAnAbsurdPriceDoesNotStopTheFile(t *testing.T) {
	src, c, dir := &corSource{price: 1e-307}, noon(), t.TempDir()
	src.shares = map[int]Filed{CIK("US:AAPL"): {Cover: 100}, CIK("US:COR"): {Cover: 400}}
	s := open(t, src, dir, c)
	for range 3 {
		s.lookAndWait()
	}
	if len(src.counted) != 0 {
		t.Errorf("asked for %v", src.counted)
	}
	if k, err := readKept(dir, stocksFile); err != nil || k.SharesAt == 0 || len(k.Quotes) != 2 {
		t.Errorf("on the disk: %+v %v", k, err)
	}
}
