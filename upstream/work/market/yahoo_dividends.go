package market

import (
	"context"
	"math"
	"sort"
	"sync"
	"time"
)

// Yahoo gives days with an adjusted close, minutes without one. So that five
// minutes stand at the prices of the day they are in, they are multiplied by
// that day's ratio of the two. The volumes of its days are in the shares of
// today, those of its minutes in the shares of then: a split among them would be
// a jump (SNDK, NFLX and TQQQ, looked at on 24 December 2026).

// PaysDividends is whether bars of id can be had with and without the
// dividends taken out of the older ones: Yahoo's stocks and funds.
func PaysDividends(id string) bool {
	in, ok := InstrumentOf(id)
	return ok && IsYahoo(id) && !in.FX && !in.Future && !in.Index
}

// dividendSteps are the ratios of a stock's days: ratio[i] is of the prices
// from from[i], Unix ms at midnight on its exchange's clock, up to the next.
type dividendSteps struct {
	at    time.Time
	err   error
	from  []int64
	ratio []float64
	split []shareStep
}

func (s dividendSteps) of(t int64) float64 {
	if len(s.from) == 0 {
		return 1
	}
	return s.ratio[max(sort.Search(len(s.from), func(i int) bool { return s.from[i] > t })-1, 0)]
}

func stepsOf(days Chart, loc *time.Location) dividendSteps {
	var s dividendSteps
	for _, x := range days.splits {
		s.split = append(s.split, shareStep{midnight(time.UnixMilli(x.from), loc), x.n})
	}
	for i, b := range days.Bars {
		r := days.ratios[i]
		// The ratio of two prices with six digits behind the point wobbles.
		if n := len(s.ratio); n > 0 && math.Abs(r/s.ratio[n-1]-1) < 2e-6 {
			continue
		}
		s.from, s.ratio = append(s.from, midnight(time.UnixMilli(b.T), loc)), append(s.ratio, r)
	}
	return s
}

type yahooDividends struct {
	mu   sync.Mutex
	kept map[string]*keptSteps
}

type keptSteps struct {
	mu    sync.Mutex
	steps dividendSteps
}

// withDividends takes the dividends out of in's minutes, and counts their volumes
// in the shares of today. Without the days they stay as they are; it is tried
// again a minute later.
func (y Yahoo) withDividends(ctx context.Context, in Instrument, bars []Bar) {
	if y.dividends == nil || len(bars) == 0 || !PaysDividends(in.ID) {
		return
	}
	y.dividends.mu.Lock()
	k := y.dividends.kept[in.ID]
	if k == nil {
		if len(y.dividends.kept) >= 500 {
			clear(y.dividends.kept)
		}
		k = &keptSteps{}
		y.dividends.kept[in.ID] = k
	}
	y.dividends.mu.Unlock()

	k.mu.Lock()
	now := time.Now()
	age := 4 * time.Hour
	if k.steps.err != nil {
		age = time.Minute
	}
	stale := now.Sub(k.steps.at) >= age || IsUSStock(in.ID) && k.steps.at.UnixMilli() < lastUSOpen(now.UnixMilli())
	if stale {
		// As far back as Yahoo has hours, and some days more.
		body, err := y.chartBody(ctx, in, "1d", now.AddDate(-2, 0, -20).Unix(), now.Add(time.Minute).Unix(), false)
		var days Chart
		if err == nil {
			days, err = parseChart(body, "1d")
		}
		if ctx.Err() == nil {
			if err == nil {
				k.steps = stepsOf(days, in.clock())
			}
			k.steps.at, k.steps.err = now, err
		}
	}
	steps := k.steps
	k.mu.Unlock()
	countShares(bars, steps.split)
	for i := range bars {
		if r := steps.of(bars[i].T); r != 1 && !y.SplitsOnly {
			b := &bars[i]
			b.O, b.H, b.L, b.C = b.O*r, b.H*r, b.L*r, b.C*r
		}
	}
}
