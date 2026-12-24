package fixture

import (
	"context"
	"fmt"
	"hash/fnv"
	"math"

	"chartwick/internal/economy"
	"chartwick/internal/fetch"
)

// WorldSource makes up the economies of all countries, the same ones on every
// run. One table is never given out, one of the central banks never answers, and
// some countries lack some figures, as in life.
type WorldSource struct{ P *Provider }

func (s WorldSource) Read(_ context.Context, x economy.Indicator) (economy.Table, error) {
	if x.ID == "overnight" {
		return economy.Table{}, fmt.Errorf("made up: %w", fetch.ErrNotFound) // the other tables of that office are there
	}
	now := s.P.Now()
	perYear, first, last := 1, 1990, now.Year()-1
	switch x.Step {
	case economy.Month:
		perYear, first, last = 12, 2000*12, now.Year()*12+int(now.Month())-2
	case economy.Quarter:
		perYear, first, last = 4, 2000*4, now.Year()*4+(int(now.Month())-1)/3-1
	}
	out := economy.Table{First: first, Areas: map[string]economy.Series{}, Updated: "2026-12-10"}
	names := map[string]string{} // of the banks that answer
	if x.Source == economy.CentralBanks {
		names = economy.BankNames()
		names["DE"], names["FR"] = names["EA"], names["EA"]
		delete(names, "SE")
	}
	for _, code := range economy.Codes() {
		n := number(code)
		whole := main[code] || names[code] != ""
		if (x.Step != economy.Year && n%4 != 0 && !whole) || (n%17 == 3 && !whole) {
			continue
		}
		r := float64(number(code+x.ID)%1000) / 1000 // of this country and figure
		size := math.Pow(10, 5+float64(n%40)/10)    // people
		rich := 800 * math.Pow(100, float64(n%97)/97)
		end := last - int(n%3)*boolInt(!whole)
		v := make(economy.Values, end-first+1)
		for i := range v {
			t := float64(first+i) / float64(perYear)
			wave := math.Sin(t/1.7+6*r) + 0.4*math.Sin(t*2.9+9*r)
			grown := math.Pow(1.02+0.03*r, t-1990)
			switch x.Unit {
			case "people":
				v[i] = size * math.Pow(1+0.02*r, t-1990)
			case "usd", "intl":
				v[i] = rich * grown
				if x.ID != "gdp-head" && x.ID != "gdp-head-ppp" {
					v[i] *= size
				}
			case "gdp":
				v[i] = 25 + 40*r + 5*wave
				if x.ID == "account" || x.ID == "budget" {
					v[i] = 10*(r-0.6) + 2*wave
				}
			case "years":
				v[i] = 55 + 25*r + 0.15*(t-1990)
			case "children":
				v[i] = 1.2 + 4*r - 0.02*(t-1990)
			default:
				v[i] = 1 + 6*r + 2*wave
			}
			v[i] = short(v[i])
		}
		if len(v) > 9 && n%5 == 0 {
			v[len(v)-2] = math.NaN()
		}
		a := economy.Series{V: v}
		if x.ID == "inflation-m" && (code == "DE" || code == "FR") {
			a.From = economy.Eurostat
		}
		out.Areas[code] = a
	}
	if x.Source == economy.CentralBanks {
		some := map[string]economy.Series{}
		for code, name := range names {
			if a, ok := out.Areas[code]; ok {
				a.From = name
				some[code] = a
			}
		}
		out.Areas, out.Missing = some, []string{"SE"}
	}
	return out, nil
}

// main are countries that have every figure up to the last period.
var main = map[string]bool{"US": true, "CN": true, "DE": true, "JP": true, "GB": true, "FR": true, "IN": true, "BR": true, "CA": true, "1W": true, "EA": true, "EU": true}

func number(text string) uint32 {
	h := fnv.New32a()
	_, _ = fmt.Fprint(h, text)
	return h.Sum32() >> 7
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func short(v float64) float64 {
	digits := math.Pow(10, 5-math.Floor(math.Log10(math.Abs(v)+1e-9)))
	return math.Round(v*digits) / digits
}
