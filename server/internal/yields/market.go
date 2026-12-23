package yields

import (
	"fmt"
	"path/filepath"
	"slices"
	"time"
)

// Market is a country, or the euro area, whose yields are published each day.
type Market struct {
	Code   string   `json:"code"`
	Terms  []string `json:"terms"`
	First  int      `json:"first"` // the first year that is shown
	Source string   `json:"source"`
	Link   string   `json:"link"`

	zone     string
	at       time.Duration // of the day, when the newest are out
	lag      int           // working days after their own
	patience time.Duration // between two looks for what is late
	loc      *time.Location
}

// Markets are those that are kept, that of the United States first.
var Markets = func() []Market {
	list := []Market{
		{Code: "US", Terms: Terms, First: FirstYear, Source: "US Treasury", Link: "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve",
			zone: "America/New_York", at: 15*time.Hour + 30*time.Minute, patience: time.Hour},
		{Code: "EA", Terms: []string{"3M", "6M", "1Y", "2Y", "3Y", "5Y", "7Y", "10Y", "15Y", "20Y", "30Y"}, First: 2004, Source: "European Central Bank", Link: "https://www.ecb.europa.eu/stats/financial_markets_and_interest_rates/euro_area_yield_curves/html/index.en.html",
			zone: "Europe/Berlin", at: 12*time.Hour + 30*time.Minute, lag: 1, patience: 3 * time.Hour},
		{Code: "DE", Terms: []string{"1Y", "2Y", "3Y", "5Y", "7Y", "10Y", "15Y", "20Y", "25Y", "30Y"}, First: 1998, Source: "Deutsche Bundesbank", Link: "https://www.bundesbank.de/en/statistics/money-and-capital-markets/interest-rates-and-yields/term-structure-of-interest-rates",
			zone: "Europe/Berlin", at: 13*time.Hour + 30*time.Minute, patience: 3 * time.Hour},
		{Code: "GB", Terms: []string{"1Y", "2Y", "3Y", "5Y", "7Y", "10Y", "15Y", "20Y", "25Y", "30Y", "40Y"}, First: FirstYear, Source: "Bank of England", Link: "https://www.bankofengland.co.uk/statistics/yield-curves",
			zone: "Europe/London", at: 13 * time.Hour, lag: 1, patience: 3 * time.Hour},
		{Code: "JP", Terms: []string{"1Y", "2Y", "3Y", "4Y", "5Y", "6Y", "7Y", "8Y", "9Y", "10Y", "15Y", "20Y", "25Y", "30Y", "40Y"}, First: FirstYear, Source: "Ministry of Finance Japan", Link: "https://www.mof.go.jp/english/policy/jgbs/reference/interest_rate/index.htm",
			zone: "Asia/Tokyo", at: 10 * time.Hour, lag: 1, patience: 3 * time.Hour},
		{Code: "CA", Terms: []string{"2Y", "3Y", "5Y", "7Y", "10Y", "30Y"}, First: 2001, Source: "Bank of Canada", Link: "https://www.bankofcanada.ca/rates/interest-rates/canadian-bonds/",
			zone: "America/Toronto", at: 12 * time.Hour, lag: 1, patience: 3 * time.Hour},
	}
	for i := range list {
		loc, err := time.LoadLocation(list[i].zone)
		if err != nil {
			panic(err)
		}
		list[i].loc = loc
	}
	return list
}()

// source is the real one.
func (m *Market) source() Source {
	switch m.Code {
	case "EA":
		return newECB()
	case "DE":
		return newBundesbank()
	case "GB":
		return newEngland()
	case "JP":
		return newJapan()
	case "CA":
		return newCanada()
	default:
		return NewWeb()
	}
}

// newest is the last day whose yields are out at now, and since when.
func (m *Market) newest(now time.Time) (day string, out time.Time) {
	now = now.In(m.loc)
	midnight := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, m.loc)
	d := midnight
	for {
		out = d.Add(m.at)
		if !weekend(d) && !out.After(now) {
			break
		}
		d = d.AddDate(0, 0, -1)
	}
	for left := m.lag; left > 0; {
		if d = d.AddDate(0, 0, -1); !weekend(d) {
			left--
		}
	}
	return d.Format(time.DateOnly), out
}

func weekend(d time.Time) bool { return d.Weekday() == time.Saturday || d.Weekday() == time.Sunday }

// Book has a store for each market. Each asks its own office, and only when
// somebody looks at that country.
type Book struct{ stores map[string]*Store }

// OpenAll keeps the years of the United States in dir, as it always was, and
// those of the others in folders in it. The source of a market is that of
// sources, or the real one.
func OpenAll(sources func(m Market) Source, dir string, now func() time.Time) (*Book, error) {
	b := &Book{stores: map[string]*Store{}}
	for _, m := range Markets {
		var src Source
		if sources != nil {
			src = sources(m)
		} else {
			src = m.source()
		}
		place := dir
		if m.Code != "US" {
			place = filepath.Join(dir, m.Code)
		}
		s, err := open(m, src, place, now)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", m.Code, err)
		}
		b.stores[m.Code] = s
	}
	return b, nil
}

// Of is the store of a country, nil for one that has none.
func (b *Book) Of(code string) *Store { return b.stores[code] }

// Close ends what is running.
func (b *Book) Close() {
	for _, s := range b.stores {
		s.Close()
	}
}

func placeOf(terms []string) map[string]int {
	out := make(map[string]int, len(terms))
	for i, t := range terms {
		out[t] = i
	}
	return out
}

func (m *Market) sound(d Day) bool {
	return len(d.Values) == len(m.Terms) && len(d.Date) == len(time.DateOnly) && slices.ContainsFunc(d.Values, func(v *float64) bool { return v != nil })
}
