package indicators

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"candle/pine"

	"chartwick/internal/bars"
	"chartwick/internal/company"
	"chartwick/internal/economy"
	"chartwick/internal/events"
	"chartwick/internal/macro"
	"chartwick/internal/provider"
)

// EventSource knows the dividends, splits and earnings of a symbol.
type EventSource interface {
	Get(ctx context.Context, symbol string) events.Reply
}

// StatementSource knows the figures a company filed, with their days.
type StatementSource interface {
	Statements(ctx context.Context, symbol string) company.Reply[company.Statements]
}

// ChainSource knows by the day what a coin's network was used for.
type ChainSource interface {
	Chain(ctx context.Context, symbol, base string) company.Reply[company.Chain]
}

// EconomySource knows monthly figures of countries by the names scripts use.
type EconomySource interface {
	Figure(ctx context.Context, country, name string) ([]macro.Point, error)
}

// Values gives what a script asks for beside bars: rates of exchange out of
// the daily bars, dividends, splits, earnings and figures of statements where
// the server has a source of them; anything else is na.
func (d storeData) Values(ctx context.Context, q pine.ValueQuery) (list []pine.Value, err error) {
	switch {
	case q.Kind == "currency_rate":
		list, err = d.rates(ctx, q)
	case d.e.events != nil && (q.Kind == "dividends" || q.Kind == "splits" || q.Kind == "earnings"):
		list, err = d.events(ctx, q)
	case d.e.chains != nil && q.Kind == "financial" && strings.HasPrefix(q.Field, "COIN_"):
		list, err = d.chain(ctx, q)
	case d.e.company != nil && q.Kind == "financial":
		list, err = d.statements(ctx, q)
	case d.e.economy != nil && q.Kind == "economic":
		list, err = d.economy(ctx, q)
	default:
		return nil, pine.ErrNoSource
	}
	if d.replay {
		list = slices.DeleteFunc(list, func(v pine.Value) bool { return v.T >= d.end })
	}
	return list, err
}

func (d storeData) events(ctx context.Context, q pine.ValueQuery) ([]pine.Value, error) {
	series, err := d.series(q.Symbol, "1D", "")
	if err != nil {
		return nil, err
	}
	r := d.e.events.Get(ctx, series.Symbol)
	if r.Status == "unavailable" {
		return nil, fmt.Errorf("no %s of %s: the source does not answer", q.Kind, series.Symbol)
	}
	loc := zoneOf(series.Symbol)
	var out []pine.Value
	for _, e := range r.Events {
		day, err := time.ParseInLocation(time.DateOnly, e.Date, loc)
		if err != nil {
			continue
		}
		if e.Kind == events.Earnings { // no source tells the hour, and most come after the close
			day = day.AddDate(0, 0, 1)
		}
		if v, ok := eventValue(e, q); ok {
			out = append(out, pine.Value{T: day.UnixMilli(), V: v})
		}
	}
	return out, nil
}

func (d storeData) economy(ctx context.Context, q pine.ValueQuery) ([]pine.Value, error) {
	list, err := d.e.economy.Figure(ctx, q.Symbol, q.Field)
	if errors.Is(err, macro.ErrNone) {
		return nil, pine.ErrNoSource
	}
	if err != nil {
		return nil, fmt.Errorf("no %s of %s: the source does not answer", q.Field, q.Symbol)
	}
	if len(list) > 0 {
		d.banks.note(economy.BankOf(q.Symbol, q.Field))
	}
	out := make([]pine.Value, len(list))
	for i, p := range list {
		out[i] = pine.Value{T: p.T, V: p.V}
	}
	return out, nil
}

func zoneOf(symbol string) *time.Location {
	loc, err := time.LoadLocation(provider.ZoneOf(symbol))
	if err != nil {
		return time.UTC
	}
	return loc
}

// statements are figures of a company's reports, each from the day after its
// filing on: the hour is not known, and many come after the close.
func (d storeData) statements(ctx context.Context, q pine.ValueQuery) ([]pine.Value, error) {
	series, err := d.series(q.Symbol, "1D", "")
	if err != nil {
		return nil, err
	}
	r := d.e.company.Statements(ctx, series.Symbol)
	switch {
	case r.Status == "unavailable":
		return nil, fmt.Errorf("no statements of %s: the source does not answer", series.Symbol)
	case r.Data == nil:
		return nil, nil
	case r.Data.SplitsUnknown && company.AShare(q.Field):
		return nil, fmt.Errorf("no %s of %s: no source tells of its splits now", q.Field, series.Symbol)
	}
	list, ok := r.Data.AsFiled(q.Field, q.Period)
	if !ok || q.Currency != "" && !strings.EqualFold(q.Currency, r.Data.Currency) {
		return nil, pine.ErrNoSource
	}
	loc := zoneOf(series.Symbol)
	out := make([]pine.Value, 0, len(list))
	for _, v := range list {
		if day, err := time.ParseInLocation(time.DateOnly, v.Filed, loc); err == nil {
			out = append(out, pine.Value{T: day.AddDate(0, 0, 1).UnixMilli(), V: v.V})
		}
	}
	return out, nil
}

// chain are figures of a coin by the day, in dollars where they are money, each
// from when its day is taken to be out. The period is the day: "D".
func (d storeData) chain(ctx context.Context, q pine.ValueQuery) ([]pine.Value, error) {
	series, err := d.series(q.Symbol, "1D", "")
	if err != nil {
		return nil, err
	}
	base := provider.CoinOf(series.Symbol)
	if base == "" {
		return nil, nil
	}
	r := d.e.chains.Chain(ctx, series.Symbol, base)
	switch {
	case r.Status == "unavailable":
		return nil, fmt.Errorf("no %s of %s: the source does not answer", q.Field, series.Symbol)
	case r.Data == nil:
		return nil, nil
	}
	list, ok := r.Data.Points(q.Field, r.AsOf)
	if !ok || q.Period != "D" && q.Period != "1D" || q.Currency != "" && !strings.EqualFold(q.Currency, "USD") {
		return nil, pine.ErrNoSource
	}
	out := make([]pine.Value, len(list))
	for i, p := range list {
		out[i] = pine.Value{T: p.T, V: p.V}
	}
	return out, nil
}

// eventValue is the number of e that q asks for, if e is of that kind and has it.
func eventValue(e events.Event, q pine.ValueQuery) (float64, bool) {
	switch {
	case q.Kind == "dividends" && e.Kind == events.Dividend:
		// Sources tell what was declared; what is left after tax depends on the owner.
		return e.Amount, e.Amount > 0 && q.Field != "net" && (q.Currency == "" || e.Currency == "" || strings.EqualFold(q.Currency, e.Currency))
	case q.Kind == "splits" && e.Kind == events.Split:
		num, den, _ := strings.Cut(e.Ratio, ":")
		if q.Field == "denominator" {
			num = den
		}
		v, err := strconv.ParseFloat(strings.TrimSpace(num), 64)
		return v, err == nil && v > 0 && !math.IsInf(v, 0)
	case q.Kind == "earnings" && e.Kind == events.Earnings:
		v := e.EPS // "actual", and "standardized", which no free source tells apart
		if q.Field == "estimate" {
			v = e.Forecast
		}
		if v == nil || e.Expected {
			return 0, false
		}
		return *v, true
	}
	return 0, false
}

// rates are the closes of a currency pair, each known from the end of its day on.
func (d storeData) rates(ctx context.Context, q pine.ValueQuery) ([]pine.Value, error) {
	if q.Symbol == q.Field {
		return []pine.Value{{T: q.From, V: 1}}, nil
	}
	day := provider.IntervalMs("1d")
	limit := min(int((q.To-q.From)/day)+10, bars.MaxLimit)
	var last error = pine.ErrNoSymbol
	for i, pair := range []string{q.Symbol + q.Field, q.Field + q.Symbol} {
		series, err := d.series("FX:"+pair, "1D", "")
		if err != nil {
			continue
		}
		res, err := d.e.bars.Fetch(ctx, bars.Query{Symbol: series.Symbol, Interval: series.Interval, To: q.To, Limit: limit})
		if err != nil || len(res.Bars) == 0 {
			if err != nil {
				last = err
			}
			continue
		}
		out := make([]pine.Value, 0, len(res.Bars))
		for _, b := range res.Bars {
			v := b.C
			if i == 1 {
				v = 1 / v
			}
			if v > 0 && !math.IsInf(v, 0) {
				out = append(out, pine.Value{T: b.T + day, V: v})
			}
		}
		return out, nil
	}
	return nil, last
}
