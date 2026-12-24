package fixture

import (
	"context"
	"math"
	"math/rand/v2"
	"slices"

	"chartwick/internal/markets"
	"chartwick/internal/provider"
)

var _ markets.DaySource = StockSource{}

// Days are those of the stock's chart, at a scale on which the last one closes
// where its quote says the day before did. One stock in 60 has none.
func (f StockSource) Days(_ context.Context, stock markets.Listed) ([]markets.DayBar, error) {
	s, ok := specOf(stock.Symbol)
	if !ok || seedOf(stock.Symbol)%60 == 0 {
		return nil, markets.ErrNoDays
	}
	today := f.P.Now().Unix() / 86_400
	days := newSeries(s, f.P.Now()).days
	for len(days) > 0 && int64(days[len(days)-1].n) >= today {
		days = days[:len(days)-1]
	}
	days = days[max(len(days)-markets.DaysKept, 0):]
	out := make([]markets.DayBar, len(days))
	for i, d := range days {
		k := s.price / days[len(days)-1].close
		out[i] = markets.DayBar{Day: int32(d.n), O: float32(d.open * k), H: float32(d.high * k), L: float32(d.low * k), C: float32(d.close * k), V: float32(d.dayVolume)}
	}
	return out, nil
}

// Others is nothing: no chart asks the network for anything here.
func (StockSource) Elsewhere(context.Context, markets.Listed) ([]markets.DayBar, error) {
	return nil, markets.ErrNoDays
}

func (StockSource) Others() provider.HostUse { return provider.HostUse{} }

var _ markets.AbroadDaySource = StockSource{}

// AbroadDays are those of a stock of its own making, up to the close that its
// quote tells of the day before.
func (f StockSource) AbroadDays(ctx context.Context, symbol string) ([]markets.DayBar, error) {
	q, err := f.AbroadQuotes(ctx, []string{symbol})
	if err != nil || len(q) == 0 {
		return nil, markets.ErrNoDays
	}
	r, today := rand.New(rand.NewPCG(seedOf(symbol), 12)), f.P.Now().Unix()/86_400
	var out []markets.DayBar
	c := q[0].Prev
	for day := today - 1; len(out) < 520; day-- { // back from the last one
		if w := (day + 4) % 7; w == 0 || w == 6 {
			continue
		}
		o := c / (1 + 0.017*r.NormFloat64())
		h, l := max(o, c)*(1+0.008*r.Float64()), min(o, c)*(1-0.008*r.Float64())
		out = append(out, markets.DayBar{Day: int32(day), O: float32(o), H: float32(h), L: float32(l), C: float32(c), V: float32(math.Round(1e6 * (1 + r.ExpFloat64())))})
		c = o * (1 + 0.004*r.NormFloat64())
	}
	slices.Reverse(out)
	return out, nil
}

func (StockSource) AbroadDaysUse(string) provider.HostUse { return provider.HostUse{} }
