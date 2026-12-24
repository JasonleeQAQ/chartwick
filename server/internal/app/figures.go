package app

import (
	"slices"
	"sync"
	"time"

	"candle/market"

	"chartwick/internal/alerts"
	"chartwick/internal/calendar"
	"chartwick/internal/company"
	"chartwick/internal/markets"
)

// valuations tells the alerts what companies are worth and report: from the
// table of stocks and from the calendar, which ask their sources by
// themselves.
type valuations struct {
	table *markets.Store
	dates *calendar.Service
	now   func() time.Time

	mu       sync.Mutex
	followed []string             // for alerts
	looked   map[string]time.Time // in the editor, a moment ago
}

const (
	lookedFor  = 10 * time.Minute
	lookedMost = 5
)

func (v *valuations) Covers(symbol string) bool {
	return market.IsUSStock(symbol) && company.Code(symbol) != ""
}

func (v *valuations) Worth(symbol string, price float64, heard time.Time) alerts.Worth {
	w := v.table.Worth(symbol, price, heard)
	return alerts.Worth{Price: w.Price, Figure: func(id string) alerts.Figure {
		x := w.Figure(id)
		return alerts.Figure{Value: x.Value, Why: x.Why, End: x.End, Source: sourceOf(id, x.From)}
	}}
}

// sourceOf is where a figure is from: the filings, the quotes or both.
func sourceOf(id, from string) string {
	switch {
	case id == "fromHigh" || id == "fromLow" || from == "quote" || id == "cap" && from != "filing":
		return "Sina"
	case id == "divYield" || id == "divShare" || id == "divYears" || id == "exDays":
		return "Nasdaq"
	case markets.Fundamental()[id].Figure != "":
		return "SEC"
	}
	return "SEC, Sina"
}

func (v *valuations) Results(symbols []string) map[string]alerts.Results {
	v.dates.Companies(symbols) // has what is old read, one company after the other
	out := make(map[string]alerts.Results, len(symbols))
	for _, symbol := range symbols {
		r := alerts.Results{Read: map[string]bool{}}
		if c, ok := v.dates.Known(symbol); ok {
			r.Read[alerts.ReportEPS] = true
			if len(c.Reports) > 0 {
				e := c.Reports[0]
				r.EPS = &alerts.Report{Date: e.Date, At: e.FiledAt, Period: e.Period, Value: e.EPS, Forecast: e.Forecast, Source: e.Source}
				if e.Source == "" {
					r.EPS.Source = "Nasdaq"
				}
			}
			if n := c.Next; n != nil {
				r.Next = &alerts.Ahead{Date: n.Date, Guessed: n.Guessed, Forecast: n.Forecast}
			}
		}
		if n := v.table.Newest(symbol, "revenue"); n.Known {
			r.Read[alerts.ReportRevenue] = true
			if n.Filed != "" {
				r.Revenue = &alerts.Report{Date: n.Filed, Period: monthOf(n.End), Value: n.Value, Source: "SEC"}
			}
		}
		out[symbol] = r
	}
	return out
}

func monthOf(day string) string {
	t, err := time.Parse(time.DateOnly, day)
	if err != nil {
		return ""
	}
	return t.Format("Jan 2006")
}

func (v *valuations) Follow(symbols []string) {
	v.mu.Lock()
	v.followed = slices.Clone(symbols)
	v.mu.Unlock()
	v.follow()
}

// Look follows a stock for some minutes: somebody makes an alert on it.
func (v *valuations) Look(symbol string) {
	v.look(symbol)
	v.follow()
}

func (v *valuations) look(symbol string) {
	now := v.now()
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.looked == nil {
		v.looked = map[string]time.Time{}
	}
	v.looked[symbol] = now
	for len(v.looked) > lookedMost {
		oldest := symbol
		for s, at := range v.looked {
			if at.Before(v.looked[oldest]) {
				oldest = s
			}
		}
		if oldest == symbol { // all of one moment
			clear(v.looked)
			v.looked[symbol] = now
			break
		}
		delete(v.looked, oldest)
	}
}

func (v *valuations) follow() {
	stocks := map[string]string{}
	now := v.now()
	v.mu.Lock()
	for _, s := range v.followed {
		stocks[s] = ""
	}
	for s, at := range v.looked {
		if now.Sub(at) < lookedFor {
			stocks[s] = ""
		}
	}
	v.mu.Unlock()
	for s := range stocks {
		stocks[s] = v.dates.LastReport(s)
	}
	v.table.Follow(stocks)
}
