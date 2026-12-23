package indicators

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"

	"candle/market"
	"candle/pine"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

var (
	// ErrStrategyProps is about the properties a request gives a strategy.
	ErrStrategyProps = errors.New("invalid strategy properties")
	// ErrNoStrategy is for a report on a script that is not one.
	ErrNoStrategy = errors.New("the script is not a strategy")
)

// StrategyProps are the properties a user has changed; what is nil has the
// script's own value.
type StrategyProps struct {
	InitialCapital   *float64 `json:"initialCapital,omitempty"`
	Currency         *string  `json:"currency,omitempty"`
	QtyType          *string  `json:"qtyType,omitempty"`
	QtyValue         *float64 `json:"qtyValue,omitempty"`
	Pyramiding       *float64 `json:"pyramiding,omitempty"`
	CommissionType   *string  `json:"commissionType,omitempty"`
	CommissionValue  *float64 `json:"commissionValue,omitempty"`
	Slippage         *float64 `json:"slippage,omitempty"`
	FillLimits       *float64 `json:"fillLimits,omitempty"`
	MarginLong       *float64 `json:"marginLong,omitempty"`
	MarginShort      *float64 `json:"marginShort,omitempty"`
	CalcOnOrderFills *bool    `json:"calcOnOrderFills,omitempty"`
	CalcOnEveryTick  *bool    `json:"calcOnEveryTick,omitempty"`
	CalcOnHistory    *bool    `json:"calcOnEveryHistoryTick,omitempty"`
	ProcessOnClose   *bool    `json:"processOnClose,omitempty"`
	BarMagnifier     *bool    `json:"barMagnifier,omitempty"`
	CloseRule        *string  `json:"closeRule,omitempty"`
	RiskFreeRate     *float64 `json:"riskFreeRate,omitempty"`
}

// StrategyNote is something to know about a result. The page has the words
// for each code.
type StrategyNote struct {
	Code string         `json:"code"`
	Vars map[string]any `json:"vars,omitempty"`
}

// AccountCurrencies are what an account can be kept in beside the symbol's
// own currency.
var AccountCurrencies = []string{"USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD", "CNY", "HKD", "SGD", "INR", "KRW"}

// apply puts p over c.
func (p *StrategyProps) apply(c *pine.StrategyConfig) error {
	number := func(name string, from *float64, least, most float64, set func(v float64)) error {
		if from == nil {
			return nil
		}
		if v := *from; !(v >= least && v <= most) {
			return fmt.Errorf("%w: %s must be from %g to %g", ErrStrategyProps, name, least, most)
		}
		set(*from)
		return nil
	}
	choice := func(name string, from *string, to *string, among ...string) error {
		if from == nil {
			return nil
		}
		if !slices.Contains(among, *from) {
			return fmt.Errorf("%w: %s must be one of %s", ErrStrategyProps, name, strings.Join(among, ", "))
		}
		*to = *from
		return nil
	}
	float := func(to *float64) func(float64) { return func(v float64) { *to = v } }
	whole := func(to *int) func(float64) { return func(v float64) { *to = int(math.Round(v)) } }
	flag := func(from, to *bool) {
		if from != nil {
			*to = *from
		}
	}
	flag(p.CalcOnOrderFills, &c.CalcOnOrderFills)
	flag(p.CalcOnEveryTick, &c.CalcOnEveryTick)
	flag(p.CalcOnHistory, &c.CalcOnEveryHistoryTick)
	flag(p.ProcessOnClose, &c.ProcessOnClose)
	flag(p.BarMagnifier, &c.BarMagnifier)
	return errors.Join(
		number("initialCapital", p.InitialCapital, 0.01, 1e15, float(&c.InitialCapital)),
		choice("currency", p.Currency, &c.Currency, append([]string{""}, AccountCurrencies...)...),
		choice("qtyType", p.QtyType, &c.DefaultQtyType, "fixed", "cash", "percent_of_equity"),
		number("qtyValue", p.QtyValue, 0, 1e15, float(&c.DefaultQtyValue)),
		number("pyramiding", p.Pyramiding, 0, 1000, whole(&c.Pyramiding)),
		choice("commissionType", p.CommissionType, &c.CommissionType, "percent", "cash_per_order", "cash_per_contract"),
		number("commissionValue", p.CommissionValue, 0, 1e9, float(&c.CommissionValue)),
		number("slippage", p.Slippage, 0, 1e6, whole(&c.Slippage)),
		number("fillLimits", p.FillLimits, 0, 1e6, whole(&c.FillLimits)),
		number("marginLong", p.MarginLong, 0, 1000, float(&c.MarginLong)),
		number("marginShort", p.MarginShort, 0, 1000, float(&c.MarginShort)),
		choice("closeRule", p.CloseRule, &c.CloseEntriesRule, "FIFO", "ANY"),
		number("riskFreeRate", p.RiskFreeRate, -100, 1000, float(&c.RiskFreeRate)),
	)
}

// Check is whether p can be put over c.
func (p *StrategyProps) Check(c pine.StrategyConfig) error { return p.apply(&c) }

// Key tells runs with different properties apart, "" without any.
func (p *StrategyProps) Key() string {
	if p == nil {
		return ""
	}
	b, _ := json.Marshal(p) // of numbers, texts and flags: it cannot fail
	if string(b) == "{}" {
		return ""
	}
	return "|" + string(b)
}

// broker is how script is traded with the properties of req on list, bars of
// series, and what is to be said of that.
func (e *Engine) broker(ctx context.Context, script *pine.Script, series provider.Series, list []market.Bar, props *StrategyProps) (pine.BrokerOptions, []StrategyNote, error) {
	out := pine.BrokerOptions{Wait: true}
	if !script.IsStrategy {
		return out, nil, nil
	}
	cfg := script.Strategy
	if props != nil {
		if err := props.apply(&cfg); err != nil {
			return out, nil, err
		}
	}
	out.Config = &cfg
	var notes []StrategyNote
	if provider.PaysDividends(series.Symbol) && series.Adj != provider.AdjSplits {
		notes = []StrategyNote{{Code: "adjusted"}}
	}
	own := symbolInfo(series.Symbol, series.Interval).Currency
	if cfg.Currency == "" || cfg.Currency == own || len(list) == 0 {
		return out, notes, nil
	}
	rates, err := e.rates(ctx, own, cfg.Currency, list[0].T, list[len(list)-1].T)
	if ctx.Err() != nil {
		return out, nil, ctx.Err()
	}
	note := StrategyNote{Code: "converted", Vars: map[string]any{"from": own, "to": cfg.Currency}}
	switch {
	case err != nil:
		note.Code, cfg.Currency = "no_rate", ""
	case rates == nil:
		note.Code = "as_dollar"
	}
	out.Rates = rates
	return out, append(notes, note), nil
}

// dollars are coins that stand for a US dollar; they are taken as one.
var dollars = []string{"USDT", "USDC", "FDUSD", "TUSD", "BUSD"}

// rates are the closes of the daily bars of a currency pair, each holding
// from the end of its day. A pair no source has goes by way of the dollar.
func (e *Engine) rates(ctx context.Context, from, to string, first, last int64) ([]pine.Rate, error) {
	usd := func(c string) string {
		if slices.Contains(dollars, c) {
			return "USD"
		}
		return c
	}
	from, to = usd(from), usd(to)
	if from == to {
		return nil, nil
	}
	if from == "" || to == "" {
		return nil, provider.ErrSymbol
	}
	const day = 86_400_000
	pair := func(a, b string) ([]pine.Rate, error) {
		if a == b {
			return []pine.Rate{{V: 1}}, nil
		}
		var err error
		for _, turned := range []bool{false, true} {
			x, y := a, b
			if turned {
				x, y = b, a
			}
			s, err1 := provider.ResolveSeries(e.mapper, "FX:"+x+y, "1D", "")
			if err1 != nil {
				err = err1
				continue
			}
			got, err1 := e.bars.Fetch(ctx, bars.Query{Symbol: s.Symbol, Interval: s.Interval, To: last, Limit: int((last-first)/day) + 10})
			if err1 != nil || len(got.Bars) == 0 {
				err = errors.Join(provider.ErrSymbol, err1)
				continue
			}
			out := make([]pine.Rate, 0, len(got.Bars))
			for _, b := range got.Bars {
				if b.C > 0 {
					v := b.C
					if turned {
						v = 1 / v
					}
					out = append(out, pine.Rate{T: b.T + day, V: v})
				}
			}
			return out, nil
		}
		return nil, err
	}
	if out, err := pair(from, to); err == nil || from == "USD" || to == "USD" {
		return out, err
	}
	a, err := pair(from, "USD")
	if err != nil {
		return nil, err
	}
	b, err := pair("USD", to)
	if err != nil {
		return nil, err
	}
	out := make([]pine.Rate, 0, len(a))
	k := 0
	for _, r := range a {
		for k+1 < len(b) && b[k+1].T <= r.T {
			k++
		}
		out = append(out, pine.Rate{T: r.T, V: r.V * b[k].V})
	}
	return out, nil
}

// pagedData gives requests for more bars than the store hands out at once:
// the bars a strategy's bar magnifier looks into.
type pagedData struct{ storeData }

// forStrategy is d, or with the bar magnifier on one that goes further back.
func (d storeData) forStrategy(env pine.Env) pine.Data {
	if env.Broker.Config != nil && env.Broker.Config.BarMagnifier {
		return pagedData{d}
	}
	return d
}

func (d pagedData) Bars(ctx context.Context, symbol, interval string, from, to int64, opt pine.BarOptions) ([]market.Bar, pine.SymbolInfo, error) {
	list, info, err := d.storeData.Bars(ctx, symbol, interval, from, to, opt)
	if err != nil || len(list) < bars.MaxLimit*9/10 || opt.Limit <= bars.MaxLimit {
		return list, info, err
	}
	series, err := d.series(symbol, interval, opt.Session)
	if err != nil {
		return nil, info, err
	}
	// What there is will do where a page fails; the report says how far it goes.
	if older, _, err := d.e.bars.History(ctx, bars.HistoryQuery{
		Symbol: series.Symbol, Interval: series.Interval, From: from, To: list[0].T - 1, Max: opt.Limit - len(list),
	}); err == nil {
		list = append(older, list...)
	}
	return list, info, ctx.Err()
}
