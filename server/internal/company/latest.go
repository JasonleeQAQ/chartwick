package company

import (
	"context"
	"maps"
	"math"
	"slices"

	"chartwick/internal/events"
)

// Latest are the newest figures of a company: of each kind of period, "FQ",
// "FY" and "TTM", what the page of its statements has in the last column.
type Latest struct {
	Currency string
	// Quarterly is false for a company that reports once a year: its last
	// twelve months are its last year.
	Quarterly     bool
	SplitsUnknown bool
	Periods       map[string]Column
}

// Column is a period with the figures it has, by their ids in formulas.
type Column struct {
	End, Filed string
	Values     map[string]float64
}

// Latest are the newest figures of s.
func (s Statements) Latest() Latest {
	now, first := s.book(true), s.book(false)
	out := Latest{Currency: s.Currency, Quarterly: len(now.quarters) > 0, SplitsUnknown: s.SplitsUnknown, Periods: map[string]Column{}}
	for _, period := range []string{"FQ", "FY", "TTM"} {
		// The page works out all periods, which takes twenty times as long. The
		// last one it has may have some after it without figures.
		n := 8
		filed := first.filed(period, n)
		if len(filed) == 0 {
			n = math.MaxInt
			filed = first.filed(period, n)
		}
		if len(filed) == 0 {
			continue
		}
		end := slices.Max(slices.Collect(maps.Keys(filed)))
		c := Column{End: end, Filed: filed[end], Values: map[string]float64{}}
		add := func(id string) {
			list, _ := now.last(id, period, n)
			if i := slices.IndexFunc(list, func(d Dated) bool { return d.End == end }); i >= 0 {
				c.Values[id] = round(list[i].V)
			}
		}
		for id := range formulas {
			add(id)
		}
		for id := range growths {
			add(id)
		}
		out.Periods[period] = c
	}
	return out
}

// Latest asks the source for the newest figures of a stock with these splits,
// known or not, and keeps nothing: a table of all stocks has a place of its own
// for them, and the pages somebody reads would lose theirs.
func (s *Service) Latest(ctx context.Context, symbol string, splits []events.Division, known bool) (Latest, error) {
	code := codeOf(symbol)
	if code == "" {
		return Latest{}, ErrNone
	}
	r, err := s.src.Statements(ctx, code)
	if err != nil {
		return Latest{}, err
	}
	return r.in(splits, known).Latest(), nil
}

// in is s with its figures a share in the shares after the splits; s stays as
// it was filed.
func (s Statements) in(splits []events.Division, known bool) Statements {
	s.splits, s.SplitsUnknown = stepsOf(splits, s.Restated), !known
	return s
}
