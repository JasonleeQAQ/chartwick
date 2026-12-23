package fixture

import (
	"context"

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
