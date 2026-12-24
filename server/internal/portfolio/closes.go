package portfolio

import (
	"context"
	"errors"
	"math"
	"strconv"
)

// DayClose is what a share was worth when a day ended, in the shares of that
// day: what is offered as the price of a trade of then.
type DayClose struct {
	Symbol string `json:"symbol"`
	Price  string `json:"price"` // "" when it is not known
	On     string `json:"on"`    // the day of the close, before the one asked for on a holiday
	// Why there is no price: "none" on those days, "failed" or "pending" at
	// the source, "splits" when nobody tells them, "adjusted" where prices are
	// only had without the dividends paid since.
	Why string `json:"why,omitempty"`
}

// ErrQuestion is a symbol or a day that is none.
var ErrQuestion = errors.New("a symbol and a day like 2025-03-14 are needed")

// CloseOn finds the close of symbol on date, or the last one before it that a
// weekend or a holiday leaves standing.
func (s *Service) CloseOn(ctx context.Context, symbol, date string) (*DayClose, error) {
	symbol, ok := s.cfg.Normalize(symbol)
	day, isDay := dayOf(date)
	if !ok || !isDay || symbol == "" || day > s.today() {
		return nil, ErrQuestion
	}
	out := &DayClose{Symbol: symbol}
	f := s.cfg.Source.Facts(symbol)
	if f.Kind == "stock" && !f.Dividends {
		out.Why = "adjusted"
		return out, nil
	}
	list := []want{{"closes", symbol}}
	if f.Dividends {
		list = append(list, want{"events", symbol})
	}
	waiting, cancel := context.WithTimeout(ctx, waitFor)
	got := s.load.need(waiting, list, day)
	cancel()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	for _, w := range list {
		switch e, here := got[w]; {
		case !here:
			out.Why = "pending"
			return out, nil
		case e.entry == nil:
			out.Why = "failed"
			return out, nil
		}
	}
	c, factor := &got[list[0]].closes, 1.0
	at := c.upTo(day)
	if at < 0 || day-c.Days[at] >= staleAfter {
		out.Why = "none"
		return out, nil
	}
	if f.Dividends {
		e := &got[list[1]].events
		if !e.Known {
			out.Why = "splits"
			return out, nil
		}
		factor = e.later(day)
	}
	out.Price, out.On = asPaid(c.Price[at]*factor, f.Dividends), dateText(c.Days[at])
	return out, nil
}

// asPaid writes a price without the noise of its last digits. Shares trade in
// cents, below a dollar in hundredths of one; a price that was divided by a
// split and multiplied back is right again only then.
func asPaid(price float64, share bool) string {
	if share {
		unit := 100.0
		if price < 1 {
			unit = 10_000
		}
		if r := math.Round(price*unit) / unit; r > 0 {
			return number(r)
		}
	}
	r, _ := strconv.ParseFloat(strconv.FormatFloat(price, 'g', 9, 64), 64)
	return number(r)
}
