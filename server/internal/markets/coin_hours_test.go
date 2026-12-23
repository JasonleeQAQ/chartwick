package markets

import (
	"context"
	"errors"
	"slices"
	"testing"

	"candle/market"
)

type hourly struct {
	pairs [][]string
	fail  error
}

func (h *hourly) Coins(_ context.Context, page int) ([]Coin, error) {
	if page > 1 {
		return nil, nil
	}
	return []Coin{{ID: "bitcoin", Code: "btc", Price: 47000, Cap: 9e11}, {ID: "hype", Code: "hype", Price: 25, Cap: 8e9}, {ID: "ether", Code: "eth", Price: 1500, Cap: 1e11}}, nil
}

func (h *hourly) FourHours(_ context.Context, pairs []string) (map[string]float64, error) {
	h.pairs = append(h.pairs, slices.Clone(pairs))
	return map[string]float64{"BTCUSDT": 0.15, "OTHERUSDT": 9}, h.fail
}

func TestFourHoursOfCoins(t *testing.T) {
	src, c := &hourly{}, noon()
	pairs := []market.Ticker{{Symbol: "BTCUSDT", Last: 47010, QuoteVolume: 5}, {Symbol: "BYBIT:BTCUSDT", Last: 47010, QuoteVolume: 9}, {Symbol: "HYPERLIQUID:HYPEUSDC", Last: 25, QuoteVolume: 9},
		{Symbol: "ETHUSDT", Last: 3000, QuoteVolume: 9}} // of another price: not that coin
	a := OpenCoins(CoinConfig{Source: src, Hours: src, Dir: t.TempDir(), Now: c.now, Pairs: func() []market.Ticker { return pairs }, Pause: -1})
	t.Cleanup(a.Close)
	look := func() Reply {
		a.look()
		a.wg.Wait()
		return a.List(context.Background(), Query{Limit: 9, Sort: "cap"})
	}
	r := look()
	if len(src.pairs) != 1 || !slices.Equal(src.pairs[0], []string{"BTCUSDT"}) {
		t.Fatalf("asked for %v", src.pairs)
	}
	if r.Rows[0].Four == nil || *r.Rows[0].Four != 0.15 || r.Rows[1].Four != nil || r.Rows[2].Four != nil || !slices.Contains(r.Sources, "Binance") {
		t.Errorf("%+v of %v", r.Rows[0].CoinNumbers, r.Sources)
	}
	// A refusal leaves the column empty and the table as it is.
	src.fail = errors.New("418")
	c.add(coinsAge)
	if r = look(); r.State != "ok" || r.Rows[0].Price == nil || r.Rows[0].Four != nil || len(src.pairs) != 2 {
		t.Errorf("%s, %+v", r.State, r.Rows[0].CoinNumbers)
	}
	c.add(coinsAge)
	if look(); len(src.pairs) != 2 {
		t.Error("asked again soon after a refusal")
	}
	src.fail = nil
	c.add(rest)
	if r = look(); r.Rows[0].Four == nil {
		t.Error("never asked again")
	}
}
