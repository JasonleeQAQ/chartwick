package stats

import (
	"context"
	"fmt"
	"math"
	"slices"
	"time"
)

// maxYears is how far back the seasons go.
const maxYears = 30

// Year is the course of a year, in percent of the last close before it.
type Year struct {
	Year   int          `json:"year"`
	Months [12]*float64 `json:"months"` // each from the last close of the month before
	Total  *float64     `json:"total"`
	Days   [][2]float64 `json:"days"` // day of a leap year from 1, percent
}

// Month is what one month of the calendar did over the years.
type Month struct {
	Mean  *float64 `json:"mean"`
	Up    *float64 `json:"up"` // share of the years it rose in
	Years int      `json:"years"`
}

// Seasons are the last years side by side.
type Seasons struct {
	Symbol string    `json:"symbol"`
	Source string    `json:"source"`
	AsOf   int64     `json:"asOf"`
	Years  []Year    `json:"years"`  // the newest first
	Months [12]Month `json:"months"` // without the running one
	// Running is the month that is not over, "2026-12"; "" when the last is.
	Running string `json:"running"`
}

func percent(v, base float64) float64 { return 100 * (v/base - 1) }

func round(v float64, digits int) float64 {
	p := math.Pow10(digits)
	return math.Round(v*p) / p
}

// leapDay counts the days as in a leap year, so that a date has one number.
func leapDay(d time.Time) int {
	return time.Date(2000, d.Month(), d.Day(), 0, 0, 0, 0, time.UTC).YearDay()
}

func (h *history) seasons(today time.Time) ([]Year, [12]Month, string) {
	years := []Year{}
	n := len(h.bars)
	if n == 0 {
		return years, [12]Month{}, ""
	}
	running := ""
	if last := h.dates[n-1]; last.Year() == today.Year() && last.Month() == today.Month() {
		running = last.Format("2006-01")
	}
	// Base prices: the last close before this year and before this month; 0
	// in the first ones, whose beginning is not known.
	var year, month float64
	for i, b := range h.bars {
		d := h.dates[i]
		newYear := i == 0 || d.Year() != h.dates[i-1].Year()
		if i > 0 {
			if newYear {
				year = h.bars[i-1].C
			}
			if newYear || d.Month() != h.dates[i-1].Month() {
				month = h.bars[i-1].C
			}
		}
		if newYear {
			years = append(years, Year{Year: d.Year(), Days: [][2]float64{}})
		}
		y := &years[len(years)-1]
		if year > 0 {
			y.Days = append(y.Days, [2]float64{float64(leapDay(d)), round(percent(b.C, year), 2)})
			y.Total = number(percent(b.C, year))
		}
		ends := i == n-1 || h.dates[i+1].Month() != d.Month() || h.dates[i+1].Year() != d.Year()
		if month <= 0 || !ends {
			continue
		}
		y.Months[d.Month()-1] = number(percent(b.C, month))
	}
	years = years[max(0, len(years)-maxYears):]
	slices.Reverse(years)
	return years, means(years, running), running
}

func means(years []Year, running string) [12]Month {
	var months [12]Month
	for m := range months {
		s, up, n := 0.0, 0.0, 0
		for _, y := range years {
			v := y.Months[m]
			if v == nil || fmt.Sprintf("%d-%02d", y.Year, m+1) == running {
				continue
			}
			n++
			s += *v
			if *v > 0 {
				up++
			}
		}
		if n > 0 {
			months[m] = Month{number(s / float64(n)), number(up / float64(n)), n}
		}
	}
	return months
}

func (s *Service) Seasons(ctx context.Context, symbol string) (Seasons, error) {
	h, err := s.daily(ctx, symbol)
	if err != nil {
		return Seasons{}, err
	}
	loc, err := time.LoadLocation(s.Prov.Zone(symbol))
	if err != nil {
		loc = time.UTC
	}
	out := Seasons{Symbol: symbol, Source: s.source(ctx, symbol, "1d"), AsOf: s.now().Unix()}
	out.Years, out.Months, out.Running = h.seasons(dateOf(s.now(), loc))
	return out, nil
}
