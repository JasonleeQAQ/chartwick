package fixture

import (
	"context"
	"math"
	"time"
)

// MacroSource makes up monthly figures of the economy: each is out on the
// tenth of the next month.
type MacroSource struct{ P *Provider }

func (s MacroSource) Months(_ context.Context, ids []string, fromYear, toYear int) (map[string]map[string]float64, error) {
	out := map[string]map[string]float64{}
	now := s.P.Now()
	for _, id := range ids {
		months := map[string]float64{}
		for m := time.Date(fromYear, 1, 1, 0, 0, 0, 0, time.UTC); m.Year() <= toYear && !m.AddDate(0, 1, 9).After(now); m = m.AddDate(0, 1, 0) {
			n := float64((m.Year()-2000)*12 + int(m.Month()))
			wave := math.Sin(n / 9)
			v := 0.0
			switch id {
			case "LNS14000000":
				v = 5 + 1.5*wave
			case "LNS11300000":
				v = 62.5 + 0.5*wave
			case "LNS13000000":
				v = 7000 + 2000*wave
			case "CES0000000001":
				v = 130_000 + 90*n + 600*wave
			default: // prices
				v = 170 * math.Exp(0.0022*n+0.008*wave)
			}
			months[m.Format("2006-01")] = math.Round(v*1000) / 1000
		}
		out[id] = months
	}
	return out, nil
}
