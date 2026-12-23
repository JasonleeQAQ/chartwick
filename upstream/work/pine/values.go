package pine

import (
	"strings"
	"time"
)

// The requests of numbers dated by day: request.dividends, splits, earnings,
// financial, economic and currency_rate. A bar has the last value from
// before it ends; with gaps, only the bar that is new on.

// valueFn is one of them: its parameters, which of them the query's fields
// are, and the field when it is left out.
type valueFn struct {
	kind                            string
	params                          []string
	symbol, field, period, currency string
	def                             string
}

var valueFns = map[string]valueFn{
	"request.dividends": {kind: "dividends", params: []string{"ticker", "field", "gaps", "lookahead", "ignore_invalid_symbol", "currency"},
		symbol: "ticker", field: "field", currency: "currency", def: "gross"},
	"request.splits": {kind: "splits", params: []string{"ticker", "field", "gaps", "lookahead", "ignore_invalid_symbol"},
		symbol: "ticker", field: "field"},
	"request.earnings": {kind: "earnings", params: []string{"ticker", "field", "gaps", "lookahead", "ignore_invalid_symbol", "currency"},
		symbol: "ticker", field: "field", currency: "currency", def: "actual"},
	"request.financial": {kind: "financial", params: []string{"symbol", "financial_id", "period", "gaps", "ignore_invalid_symbol", "currency"},
		symbol: "symbol", field: "financial_id", period: "period", currency: "currency"},
	"request.economic": {kind: "economic", params: []string{"country_code", "field", "gaps", "ignore_invalid_symbol"},
		symbol: "country_code", field: "field"},
	"request.currency_rate": {kind: "currency_rate", params: []string{"from", "to", "ignore_invalid_currency"},
		symbol: "from", field: "to"},
}

func compileValues(fn valueFn) func(c *compiler, a []cx, x *callX) (cx, error) {
	return func(c *compiler, a []cx, x *callX) (cx, error) {
		o := objArgs{fn.params, a}
		for i, p := range fn.params {
			flag := p == "gaps" || p == "lookahead" || strings.HasPrefix(p, "ignore_")
			switch v := a[i]; {
			case !given(v):
				if p == fn.symbol || p == fn.field && fn.def == "" || p == fn.period {
					return cx{}, errAt(x.t, "%s 少了参数 %s", x.fn, p)
				}
			case isNaX(v):
				a[i] = cx{k: kMissing}
			case flag && v.k != kFloat:
				return cx{}, errAt(v.tok, "%s 的参数 %s 要是数值", x.fn, p)
			case !flag && v.k != kStr:
				return cx{}, errAt(v.tok, "%s 的参数 %s 要是文字", x.fn, p)
			}
		}
		c.s.nsec++
		sym, field, period, currency := o.text(fn.symbol), o.text(fn.field), o.text(fn.period), o.text(fn.currency)
		gaps, skip := o.num("gaps", 0), o.num("ignore_invalid_symbol", 0)
		if fn.kind == "currency_rate" {
			skip = o.num("ignore_invalid_currency", 0)
		}
		q := &request{at: int32(x.t.start), fn: x.fn}
		out := numX(func(m *Machine) float64 {
			k := ValueQuery{Kind: fn.kind, Symbol: plainTicker(sym(m)), Field: orElse(field(m), fn.def), Period: period(m), Currency: currency(m)}
			switch fn.kind {
			case "currency_rate":
				k.Symbol, k.Field = strings.ToUpper(k.Symbol), strings.ToUpper(k.Field)
				if k.Symbol == k.Field {
					return 1
				}
			case "economic":
			default:
				if m.ownSymbol(k.Symbol) {
					k.Symbol = m.tickerID()
				}
			}
			f, ok := m.bringValues(m.root().env.feeds, k, m.bars[0].T)
			if !ok || f == nil {
				return nan
			}
			if f.err != nil {
				if f.err != ErrNoSource && !truth(skip(m)) {
					m.noData(q, k.Symbol, k.Field, f.err)
				}
				return nan
			}
			end := m.closeOf
			if fn.kind != "currency_rate" { // whose times are those of bars
				end = m.lastDayEnd
			}
			i := f.last(end(m.i))
			if i < 0 || truth(gaps(m)) && m.i > 0 && f.last(end(m.i-1)) == i {
				return nan
			}
			return f.vals[i].V
		})
		out.num = "float"
		return out, nil
	}
}

// lastDayEnd is the midnight after the last trading day in bar i, or the
// bar's end where that is before. What is known from a day on must not be in
// the bar of the day before: a day's bar opens with the session and, where the
// hours are not known, ends as the next one does.
func (m *Machine) lastDayEnd(i int) int64 {
	end := m.closeOf(i)
	if m.env.IntervalMs < dayMs || m.trades().on {
		return end
	}
	midnight := func(t int64, days int) time.Time {
		if t%dayMs != 0 { // else it is the date itself, as some sources stamp days
			t = int64(m.tradingDay(t))
		}
		d := time.UnixMilli(t).UTC()
		return time.Date(d.Year(), d.Month(), d.Day()+days, 0, 0, 0, 0, m.env.Loc)
	}
	if n, u, ok := parseTF(m.env.Period); ok && n == 1 && u == 'D' {
		return min(end, midnight(m.bars[i].T, 1).UnixMilli())
	}
	at := time.UnixMilli(end).In(m.env.Loc)
	if i+1 < len(m.bars) && m.bars[i+1].T == end {
		at = midnight(end, 0)
	}
	if m.info().Type != "crypto" { // a week ends with its Friday
		for at.Weekday() == time.Sunday || at.Weekday() == time.Monday {
			at = at.AddDate(0, 0, -1)
		}
	}
	return min(end, at.UnixMilli())
}

func init() {
	for name, fn := range valueFns {
		builtinFuncs[name] = &bfn{params: fn.params, compile: compileValues(fn)}
	}
	nothing := func(c *compiler, _ []cx, x *callX) (cx, error) {
		c.warn(x.t, "Chartwick 没有 %s 的数据，它总是 na", x.fn)
		return typed(numX(func(*Machine) float64 { return nan }), "float"), nil
	}
	builtinFuncs["request.quandl"] = &bfn{params: []string{"ticker", "gaps", "index", "ignore_invalid_symbol"}, compile: nothing}
	builtinFuncs["request.footprint"] = &bfn{params: []string{"ticks_per_row", "va_percent", "imbalance_percent"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		v, err := nothing(c, a, x)
		if lib := c.mod.imports[footprintLib]; err == nil && lib != nil && lib.types["footprint"] != nil {
			v.ref = ref{obj: lib.types["footprint"].id}
		}
		return v, err
	}}

	// What is to come is known of the symbol, or not.
	for _, name := range strings.Fields(`dividends.future_amount dividends.future_ex_date dividends.future_pay_date
		earnings.future_eps earnings.future_period_end_time earnings.future_revenue earnings.future_time`) {
		builtinVars[name] = func(*compiler) cx {
			return typed(numX(func(m *Machine) float64 {
				if v, ok := m.info().Numbers[name]; ok {
					return v
				}
				return nan
			}), "float")
		}
	}
}
