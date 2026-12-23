package indicators

import (
	"context"
	"fmt"
	"slices"
	"sync"
	"time"

	"candle/market"
	"candle/pine"

	"chartwick/internal/provider"
)

// scanData is what a script gets that asks for more than its bars, during a
// scan. A request for each of a thousand symbols is not made: longer bars of
// the symbol come out of its days, and other symbols, which are the same for
// all, are kept until the scan ends.
type scanData struct {
	e       *Engine
	sparing sparing

	mu     sync.Mutex
	series provider.Series
	days   []market.Bar // nil for a symbol whose bars come from the store
	others map[string]scanOther
	missed map[string]bool
}

type scanOther struct {
	from int64
	memoBars
}

func newScanData(e *Engine) *scanData {
	return &scanData{e: e, others: map[string]scanOther{}, missed: map[string]bool{}}
}

// of sets the symbol the script runs on next.
func (d *scanData) of(series provider.Series, days []market.Bar) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.series, d.days = series, days
}

func (d *scanData) notes() []string {
	d.mu.Lock()
	defer d.mu.Unlock()
	var out []string
	for code := range d.missed {
		out = append(out, code)
	}
	slices.Sort(out)
	return out
}

// lacks is what a script that failed had asked for in vain: bars within the
// day, or too many other symbols.
func (d *scanData) lacks() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, code := range []string{"intraday", "symbols"} {
		if d.missed[code] {
			return code
		}
	}
	return ""
}

func (d *scanData) miss(code string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.missed[code] = true
}

func (d *scanData) Bars(ctx context.Context, symbol, interval string, from, to int64, opt pine.BarOptions) ([]market.Bar, pine.SymbolInfo, error) {
	d.mu.Lock()
	chart, days := d.series, d.days
	d.mu.Unlock()
	store := storeData{e: d.e, chart: chart}
	series, err := store.series(symbol, interval, opt.Session)
	if err == nil && series.Symbol == chart.Symbol {
		size, _ := provider.SplitInterval(series.Interval)
		if provider.IntervalMs(size) < 86_400_000 {
			d.miss("intraday")
			return nil, *d.e.infoOf(series.Symbol, series.Interval), nil
		}
		if days != nil {
			return between(longer(days, interval), from, to), *d.e.infoOf(series.Symbol, series.Interval), nil
		}
		return d.sparing.bars(ctx, store, symbol, interval, from, to, opt)
	}

	key := fmt.Sprint(symbol, "|", interval, "|", opt.Session, "|", opt.Adjustment, "|", opt.BackAdjustment, "|", opt.Settlement)
	d.mu.Lock()
	have, ok := d.others[key]
	full := len(d.others) >= maxScanWants
	d.mu.Unlock()
	if ok && have.from <= from {
		return between(have.list, from, to), have.info, nil
	}
	if !ok && full {
		d.miss("symbols")
		return nil, pine.SymbolInfo{}, nil
	}
	list, info, err := d.sparing.bars(ctx, store, symbol, interval, from, to, opt)
	if err != nil {
		return nil, info, err
	}
	d.mu.Lock()
	d.others[key] = scanOther{from, memoBars{list, info}}
	d.mu.Unlock()
	return list, info, nil
}

// longer makes weeks and the like of days, whose opening has the same date in
// UTC as in New York.
func longer(days []market.Bar, interval string) []market.Bar {
	return pine.AggregateBars(days, interval, pine.Env{Loc: time.UTC, Info: &pine.SymbolInfo{Weekdays: true}})
}

func between(list []market.Bar, from, to int64) []market.Bar {
	a := 0
	for a < len(list) && list[a].T < from {
		a++
	}
	b := len(list)
	for b > a && list[b-1].T >= to {
		b--
	}
	return list[a:b]
}

// Values are of one company each, but for those of countries and currencies.
func (d *scanData) Values(ctx context.Context, q pine.ValueQuery) ([]pine.Value, error) {
	if q.Kind == "economic" || q.Kind == "currency_rate" {
		return d.sparing.values(ctx, storeData{e: d.e}, q)
	}
	d.miss("events")
	return nil, pine.ErrNoSource
}
