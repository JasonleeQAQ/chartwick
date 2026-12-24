package economy

import (
	"cmp"
	"context"
	"errors"
	"math"
	"slices"
	"strings"
	"time"

	"chartwick/internal/macro"
)

// Figures is what request.economic has: the monthly ones of the US from their
// bureau, whose days are known, the breadth of the US stocks, and all others from
// the tables of the page.
type Figures struct {
	US     *macro.Store
	World  *Store
	Stocks interface { // nil for none
		Figure(ctx context.Context, country, name string) ([]macro.Point, error)
	}
}

// Figure is a figure of a country, oldest first; macro.ErrNone when nobody here has it.
func (f Figures) Figure(ctx context.Context, country, name string) ([]macro.Point, error) {
	list, err := f.US.Figure(ctx, country, name)
	if errors.Is(err, macro.ErrNone) && f.Stocks != nil {
		list, err = f.Stocks.Figure(ctx, country, name)
	}
	if errors.Is(err, macro.ErrNone) {
		return f.World.Figure(ctx, country, name)
	}
	return list, err
}

// scriptNames are the names scripts have for what is here. Those that mean
// something else are left out: GDG is the debt of all of the state, not of the
// central government alone, GDPPC is at constant prices.
var scriptNames = map[string]string{
	"GDP": "gdp", "GDPYY": "growth-q", "IRYY": "inflation-m", "UR": "unemployment-m", "INTR": "policy", "POP": "population", "IPYY": "industry-m",
	"RSYY": "retail-m", "CAG": "account", "FYGDPG": "growth", "INBR": "rate-3m", "LFPR": "participation",
}

// named is the area and the indicator a script means.
func named(country, name string) (area, id string) {
	area, id = strings.ToUpper(strings.TrimSpace(country)), strings.TrimSpace(name)
	if own, ok := scriptNames[strings.ToUpper(id)]; ok {
		id = own
		if area == "EU" { // to scripts that is the euro area
			area = "EA"
		}
	}
	return area, id
}

// BankOf is whose central bank a figure for a script is from, as the area it is
// the bank of: EA for a country with the euro. "" for figures of other offices.
func BankOf(country, name string) string {
	area, id := named(country, name)
	switch x := byID[id]; {
	case x == nil || x.Source != CentralBanks:
		return ""
	case euro[area] != "":
		return "EA"
	}
	return area
}

var errReading = errors.New("economy: the figures are being read")

// Figure is an indicator of a country, by its id or by the name scripts have
// for it. A value counts from the day on which such a one is out in most
// countries, or from when it was read, if that was earlier. It is the value as
// revised since.
func (s *Store) Figure(ctx context.Context, country, name string) ([]macro.Point, error) {
	country, id := named(country, name)
	x := byID[id]
	if x == nil || !IsArea(country) {
		return nil, macro.ErrNone
	}
	k, state := s.get(ctx, *x)
	if k == nil {
		if state.More {
			return nil, errReading
		}
		return nil, errors.New("economy: the source does not answer")
	}
	a, ok := k.Areas[country]
	if !ok {
		return nil, macro.ErrNone
	}
	out := make([]macro.Point, 0, len(a.V))
	for i, v := range a.V {
		if !math.IsNaN(v) {
			out = append(out, macro.Point{T: min(knownAt(*x, k.First+a.At+i), k.AsOf*1000), V: v})
		}
	}
	slices.SortStableFunc(out, func(a, b macro.Point) int { return cmp.Compare(a.T, b.T) })
	return out, nil
}

// knownAt is the moment from which a period is taken to be known, in
// milliseconds: a year from July after it, when the World Bank gives out the
// first figures, a quarter two months after its end, a month one month after its
// end, a rate at its end.
func knownAt(x Indicator, n int) int64 {
	month := 0 // counted from January of the year 0
	switch {
	case x.Step == Year:
		month = (n+1)*12 + 6
	case x.Step == Quarter:
		month = (n+1)*3 + 2
	case x.Topic == "rates":
		month = n + 1
	default:
		month = n + 2
	}
	return time.Date(month/12, time.Month(month%12+1), 1, 0, 0, 0, 0, time.UTC).UnixMilli()
}
