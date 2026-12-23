package stats

import (
	"context"
	"math"
	"slices"
	"time"

	"chartwick/internal/provider"
)

// Beta is how much the symbol moved with the market.
type Beta struct {
	Years int     `json:"years"`
	Value float64 `json:"value"`
	Every string  `json:"every"` // "day" or "week": the length of the returns
	Count int     `json:"count"` // of returns
}

// slack is how much later than its span a history may begin: a listing or a
// holiday in the first days.
const slack = 14 * 24 * time.Hour

// betas are those of 1, 3 and 5 years, as far back as both go.
func betas(h, m *history, weekly bool) []Beta {
	var dates []time.Time
	var own, market []float64
	for i, j := 0, 0; i < h.finished() && j < m.finished(); {
		switch a, b := h.dates[i], m.dates[j]; {
		case a.Before(b):
			i++
		case b.Before(a):
			j++
		default:
			if h.bars[i].C > 0 && m.bars[j].C > 0 {
				dates, own, market = append(dates, a), append(own, h.bars[i].C), append(market, m.bars[j].C)
			}
			i, j = i+1, j+1
		}
	}
	every := "day"
	if weekly {
		every = "week"
		n := 0
		for i := range dates {
			y, w := dates[i].ISOWeek()
			if i+1 < len(dates) {
				if y2, w2 := dates[i+1].ISOWeek(); y == y2 && w == w2 {
					continue
				}
			}
			dates[n], own[n], market[n] = dates[i], own[i], market[i]
			n++
		}
		dates, own, market = dates[:n], own[:n], market[:n]
	}
	out := []Beta{}
	if len(dates) == 0 {
		return out
	}
	last := dates[len(dates)-1]
	for _, years := range []int{1, 3, 5} {
		from := before(last, 12*years, 0)
		if dates[0].After(from.Add(slack)) {
			break
		}
		first := 0
		for dates[first].Before(from) {
			first++
		}
		if v, n := beta(own[first:], market[first:]); n >= 20 && !math.IsNaN(v) {
			out = append(out, Beta{years, v, every, n})
		}
	}
	return out
}

// MarketDays are the days of the index that are over, T the midnight UTC of
// each date: what YearBeta takes.
func (s *Service) MarketDays(ctx context.Context) ([]provider.Bar, error) {
	h, err := s.daily(ctx, Market)
	if err != nil {
		return nil, err
	}
	out := slices.Clone(h.bars[:h.finished()])
	for i := range out {
		out[i].T = h.dates[i].UnixMilli()
	}
	return out, nil
}

// YearBeta is the beta of one year of a stock of New York, as Summary has it:
// of the daily returns up to the last day that is over. NaN when its days do
// not go back so far. The T of both are midnights UTC; over is whether the
// last session of the stock has ended.
func YearBeta(own, market []provider.Bar, over bool) float64 {
	of := func(list []provider.Bar, over bool) *history {
		h := &history{bars: list, over: over, dates: make([]time.Time, len(list))}
		for i, b := range list {
			h.dates[i] = time.UnixMilli(b.T).UTC()
		}
		return h
	}
	for _, b := range betas(of(own, over), of(market, true), false) {
		if b.Years == 1 {
			return b.Value
		}
	}
	return nan
}

// beta is cov(r, m)/var(m) of the returns between prices.
func beta(own, market []float64) (float64, int) {
	n := len(own) - 1
	if n < 2 {
		return nan, 0
	}
	r, m := make([]float64, n), make([]float64, n)
	for i := range n {
		r[i], m[i] = own[i+1]/own[i]-1, market[i+1]/market[i]-1
	}
	mr, mm, cov, vary := mean(r), mean(m), 0.0, 0.0
	for i := range n {
		cov += (r[i] - mr) * (m[i] - mm)
		vary += (m[i] - mm) * (m[i] - mm)
	}
	if vary == 0 {
		return nan, 0
	}
	return cov / vary, n
}

// Swings are how far the price goes, as fractions.
type Swings struct {
	Day   *float64 `json:"day"` // mean true range of the last day, 5 and 21 days
	Week  *float64 `json:"week"`
	Month *float64 `json:"month"`
	Year  *float64 `json:"year"` // deviation of the daily returns, made annual
}

func (h *history) swings() Swings {
	n := len(h.bars)
	of := func(days int) *float64 {
		if n < days+1 {
			return nil
		}
		s := 0.0
		for i := n - days; i < n; i++ {
			c := h.bars[i-1].C
			if c <= 0 { // a spread
				return nil
			}
			s += (max(h.bars[i].H, c) - min(h.bars[i].L, c)) / c
		}
		return number(s / float64(days))
	}
	out := Swings{Day: of(1), Week: of(5), Month: of(21)}
	end := h.finished()
	if end == 0 {
		return out
	}
	from := before(h.dates[end-1], 12, 0)
	if h.dates[0].After(from.Add(slack)) {
		return out
	}
	var r []float64
	for i := max(h.upTo(from), 1); i < end; i++ {
		r = append(r, math.Log(h.bars[i].C/h.bars[i-1].C))
	}
	if len(r) < 20 {
		return out
	}
	m, s := mean(r), 0.0
	for _, v := range r {
		s += (v - m) * (v - m)
	}
	out.Year = number(math.Sqrt(s / float64(len(r)) * float64(len(r))))
	return out
}
