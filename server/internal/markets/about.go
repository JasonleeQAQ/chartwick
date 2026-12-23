package markets

import "math"

// About is what a script can read of a stock without a request being made.
type About struct {
	Name, Sector, Industry string
	Shares                 float64 // in the market, 0 when not known
}

// sectorNames are the ids of the sectors in words.
var sectorNames = map[string]string{
	"tech": "Information Technology", "financials": "Financials", "health": "Health Care", "discretionary": "Consumer Discretionary",
	"communication": "Communication Services", "industrials": "Industrials", "staples": "Consumer Staples", "energy": "Energy",
	"utilities": "Utilities", "materials": "Materials", "realestate": "Real Estate",
}

// About gives what is at hand of symbol; nothing of what is no US stock.
func (s *Store) About(symbol string) About {
	c := classOf(symbol)
	s.mu.Lock()
	defer s.mu.Unlock()
	a := About{Name: s.listed[symbol].Name, Sector: sectorNames[c.Sector], Industry: c.Industry}
	q, ok := s.kept.Quotes[symbol]
	if !ok || !(q.Price > 0) {
		return a
	}
	// A script begins anew when the number changes, so it must not move with
	// every price: it is the filed one, or one of three digits.
	worth, _ := s.worth(q)
	n := worth / q.Price
	filed := s.kept.Shares[c.CIK].Cover
	switch {
	case !(n > 0) || math.IsInf(n, 0):
	case off(n, filed) <= 1.03:
		a.Shares = filed
	default:
		unit := math.Pow(10, math.Floor(math.Log10(n))-2)
		a.Shares = math.Round(n/unit) * unit
	}
	return a
}
