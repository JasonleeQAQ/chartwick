package markets

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"candle/market"
)

// Each question may name lines of other lengths, while the quotes stay the same
// for a night or a weekend: a stock keeps those that were asked for last.
func TestLinesDoNotPileUp(t *testing.T) {
	s, _ := tableOfDays(t, 3)
	for n := 2; n < 193; n += 8 {
		var cols []string
		for i := range 8 {
			cols = append(cols, fmt.Sprintf("sma.%d", n+i))
		}
		r := s.Stocks(context.Background(), Query{Limit: 9, Cols: cols})
		if len(r.Rows) != 3 || r.Rows[0].Tech[cols[7]] == 0 {
			t.Fatalf("no %s in %d rows", cols[7], len(r.Rows))
		}
	}
	s.days.mu.Lock()
	defer s.days.mu.Unlock()
	for symbol, f := range s.days.figures {
		if len(f.lines) > linesKept+8 {
			t.Errorf("%s keeps %d lines", symbol, len(f.lines))
		}
	}
}

// halfway answers the first request of a round and refuses the second.
type halfway struct {
	*abroadFake
	n int
}

func (h *halfway) AbroadQuotes(ctx context.Context, symbols []string) ([]market.AbroadQuote, error) {
	if h.n++; h.n%2 == 0 {
		return nil, errors.New("403")
	}
	return h.abroadFake.AbroadQuotes(ctx, symbols)
}

func TestARestGrowsAlsoAfterHalfARound(t *testing.T) {
	f, c := &halfway{abroadFake: &abroadFake{}}, noon()
	a, err := OpenAbroad(AbroadConfig{Source: f, Dir: t.TempDir(), Now: c.now, Pause: -1})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(a.Close)
	for i, want := range []time.Duration{rest, 2 * rest, 4 * rest} {
		a.List(context.Background(), "hk", Query{Limit: 1})
		a.settle(t)
		a.mu.Lock()
		down := a.kept.Down
		a.mu.Unlock()
		if got := time.UnixMilli(down.Until).Sub(c.now()); got != want {
			t.Errorf("refusal %d: rests %v, not %v", i+1, got, want)
		}
		c.add(want + time.Minute)
	}
}

// halfQuotes does the same with the table of the US.
type halfQuotes struct {
	*fakeSource
	n int
}

func (h *halfQuotes) Quotes(ctx context.Context, symbols []string) ([]market.StockQuote, error) {
	if h.n++; h.n%2 == 0 {
		return nil, errors.New("403")
	}
	return h.fakeSource.Quotes(ctx, symbols)
}

func TestARestOfTheStocksGrowsAlsoAfterHalfARound(t *testing.T) {
	c := noon()
	f := &halfQuotes{fakeSource: &fakeSource{n: 2 * market.StockBatch}}
	s, err := Open(Config{Source: f, Dir: t.TempDir(), Now: c.now, Pause: -1})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	s.mu.Lock() // as in a week without a comparison, which would go on where it ended
	s.kept.RankAt = c.now().UnixMilli()
	s.mu.Unlock()
	if err := s.readList(); err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	s.kept.Ranked = append([]string(nil), s.order...)
	s.mu.Unlock()
	for i, want := range []time.Duration{rest, 2 * rest, 4 * rest} {
		if err := s.refresh(false); err == nil {
			t.Fatal("nothing was refused")
		} else {
			s.failed(quotesDown, err)
		}
		s.mu.Lock()
		down := s.kept.Down[quotesDown]
		s.mu.Unlock()
		if got := time.UnixMilli(down.Until).Sub(c.now()); got != want {
			t.Errorf("refusal %d: rests %v, not %v", i+1, got, want)
		}
		c.add(want + time.Minute)
	}
}

func TestAnAbsurdPriceOutsideTheHoursIsNone(t *testing.T) {
	now := nyTime(22, 17, 0)
	q := Quote{StockQuote: market.StockQuote{Symbol: "US:A", Price: 10, ExtPrice: 11, ExtAt: nyTime(22, 16, 30).UnixMilli()}, ExtBase: 10}
	if x := q.ext(now); x == nil || x.Pct != 10 {
		t.Fatalf("%+v", x)
	}
	for _, price := range []float64{1e306, 1e308} {
		q.ExtPrice = price
		if _, err := json.Marshal(Row{Ext: q.ext(now)}); err != nil {
			t.Errorf("%g: %v", price, err)
		}
	}
	// Nor a quote of another country, whatever is in it.
	row := abroadRow(&abroadMarket{}, abroadPlace{symbol: "HKEX:00001"}, market.AbroadQuote{Price: 1e308, Prev: 1e-300, Open: 1e308, High: 1e308, Low: 1e-300, High52: 1e308, Low52: 1e-300, Cap: 1e308})
	if _, err := json.Marshal(listsOf(abroadTops, Reply{Rows: []Row{row, row}}, 3, false)); err != nil {
		t.Error(err)
	}
}
