package app

import (
	"context"
	"errors"
	"time"

	"chartwick/internal/calendar"
	"chartwick/internal/company"
	"chartwick/internal/events"
	"chartwick/internal/markets"
)

// handing is a source that has what a stock handed out in one short answer.
type handing interface {
	Handed(ctx context.Context, symbol string, now time.Time) (events.Handed, error)
}

// reports puts together what the table of stocks wants of a company: the
// figures as the page of its statements has them, the dividends and the splits.
type reports struct {
	companies *company.Service
	handed    handing // may be nil
	calendar  *calendar.Service
	now       func() time.Time
}

func (r reports) Report(ctx context.Context, symbol string) (markets.Report, error) {
	var out markets.Report
	if events.CIK(company.Code(symbol)) == "" { // no need to ask for its splits
		return out, company.ErrNone
	}
	var splits []events.Division
	if r.handed != nil {
		h, err := r.handed.Handed(ctx, symbol, r.now())
		switch {
		case err == nil:
			out.Handed, splits = &h, h.Splits
		case !errors.Is(err, events.ErrUnknown):
			return out, err
		}
	}
	var err error
	out.Figures, err = r.companies.Latest(ctx, symbol, splits, out.Handed != nil)
	return out, err
}

func (r reports) Dividends(ctx context.Context) []markets.Dividend {
	// No dividend is announced for that day, so this waits for the end of the reading.
	list := r.calendar.Dividends(ctx, "9999-12-31").List
	out := make([]markets.Dividend, 0, len(list))
	for _, d := range list {
		x := markets.Dividend{Symbol: d.Symbol, Ex: d.Ex, Amount: d.Amount}
		if d.Currency != "" && d.Currency != "USD" {
			x.Amount = 0
		}
		out = append(out, x)
	}
	return out
}
