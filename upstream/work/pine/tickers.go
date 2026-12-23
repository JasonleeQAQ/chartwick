package pine

import (
	"strconv"
	"strings"
)

// A ticker with a chart type or a wish of how its bars are to be made is
// the plain one after marks, each __name:value:value__: as __ha__:AAPL or
// __renko:ATR:14__:BINANCE:BTCUSDT.

// tickerSpec is a ticker read back.
type tickerSpec struct {
	Symbol string
	chart  string   // "ha", "renko", "linebreak", "kagi", "pf", or "" for candles
	args   []string // the chart type's
	// As ticker.new and ticker.modify were given them, "" for the default.
	session, adjustment, backAdjustment, settlement string
}

func parseTicker(s string) tickerSpec {
	var t tickerSpec
	for strings.HasPrefix(s, "__") {
		mark, rest, ok := strings.Cut(s[2:], "__:")
		if !ok {
			break
		}
		s = rest
		parts := strings.Split(mark, ":")
		if parts[0] == "as" {
			for len(parts) < 5 {
				parts = append(parts, "")
			}
			t.session, t.adjustment, t.backAdjustment, t.settlement = parts[1], parts[2], parts[3], parts[4]
		} else if t.chart == "" {
			t.chart, t.args = parts[0], parts[1:]
		}
	}
	t.Symbol = s
	return t
}

func (t tickerSpec) text() string {
	s := t.Symbol
	if t.session+t.adjustment+t.backAdjustment+t.settlement != "" {
		s = "__as:" + strings.Join([]string{t.session, t.adjustment, t.backAdjustment, t.settlement}, ":") + "__:" + s
	}
	if t.chart != "" {
		s = "__" + strings.Join(append([]string{t.chart}, t.args...), ":") + "__:" + s
	}
	return s
}

// plainTicker is the symbol of a ticker, without its marks.
func plainTicker(s string) string {
	if strings.HasPrefix(s, "__") {
		return parseTicker(s).Symbol
	}
	return s
}

// tickerFn is a function that makes a ticker of the one it is given first,
// the chart's when left out, and of its other arguments, "" for those not
// given; numbers as text.
func tickerFn(params []string, make_ func(t *tickerSpec, a []string)) *bfn {
	return &bfn{params: params, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		simple := true
		for i, v := range a {
			if !given(v) {
				continue
			}
			if i == 0 && v.k != kStr {
				return cx{}, errAt(v.tok, "%s 的参数 %s 要是文字", x.fn, params[i])
			}
			simple = simple && v.simple
		}
		return cx{k: kStr, simple: simple, s: func(m *Machine) string {
			vals := make([]string, len(a))
			for i, v := range a {
				switch {
				case !given(v) || v.f == nil && v.s == nil:
				case v.k == kStr:
					vals[i] = shown(v.s(m))
				default:
					vals[i] = numText(v.f(m))
				}
			}
			t := parseTicker(orElse(vals[0], m.env.Ticker))
			make_(&t, vals[1:])
			return t.text()
		}}, nil
	}}
}

func init() {
	chart := func(kind string, params ...string) *bfn {
		return tickerFn(append([]string{"symbol"}, params...), func(t *tickerSpec, a []string) {
			t.chart, t.args = kind, a
			for i := range a {
				a[i] = strings.ReplaceAll(a[i], ":", "")
			}
		})
	}
	builtinFuncs["ticker.standard"] = tickerFn([]string{"symbol"}, func(t *tickerSpec, _ []string) { *t = tickerSpec{Symbol: t.Symbol} })
	builtinFuncs["ticker.heikinashi"] = chart("ha")
	builtinFuncs["ticker.renko"] = chart("renko", "style", "param", "request_wicks", "source")
	builtinFuncs["ticker.linebreak"] = chart("linebreak", "number_of_lines")
	builtinFuncs["ticker.kagi"] = chart("kagi", "style", "param", "reversal")
	builtinFuncs["ticker.pointfigure"] = chart("pf", "source", "style", "param", "reversal")
	modify := func(t *tickerSpec, a []string) {
		for i, v := range []*string{&t.session, &t.adjustment, &t.backAdjustment, &t.settlement} {
			if a[i] != "" {
				*v = a[i]
			}
		}
	}
	builtinFuncs["ticker.modify"] = tickerFn([]string{"tickerid", "session", "adjustment", "backadjustment", "settlement_as_close"}, modify)
	builtinFuncs["ticker.inherit"] = tickerFn([]string{"from_tickerid", "symbol"}, func(t *tickerSpec, a []string) {
		if a[0] != "" {
			t.Symbol = plainTicker(a[0])
		}
	})
	add := tickerFn([]string{"ticker", "prefix", "session", "adjustment", "backadjustment", "settlement_as_close"}, func(t *tickerSpec, a []string) {
		if a[0] != "" {
			_, name := splitTicker(t.Symbol)
			t.Symbol = a[0] + ":" + name
		}
		modify(t, a[1:])
	})
	builtinFuncs["ticker.new"] = &bfn{params: []string{"prefix", "ticker", "session", "adjustment", "backadjustment", "settlement_as_close"},
		compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			a[0], a[1] = a[1], a[0]
			if given(a[1]) && a[1].k != kStr {
				return cx{}, errAt(a[1].tok, "%s 的参数 %s 要是文字", x.fn, "prefix")
			}
			return add.compile(c, a, x)
		}}
}

// num is argument i of the chart type as a number, def when it has none.
func (t tickerSpec) num(i int, def float64) float64 {
	if i < len(t.args) {
		if v, err := strconv.ParseFloat(t.args[i], 64); err == nil {
			return v
		}
	}
	return def
}

func (t tickerSpec) arg(i int, def string) string {
	if i < len(t.args) && t.args[i] != "" {
		return t.args[i]
	}
	return def
}
