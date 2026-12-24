package pine

import (
	"math"
	"slices"
	"strings"
)

// strategy(…) and what places its orders. The broker is in broker.go, the
// variables that read it in stratvars.go.

// StrategyConfig holds the capital, sizing, fee, and execution parameters
// declared by strategy(...).
type StrategyConfig struct {
	InitialCapital  float64
	DefaultQtyType  string // "percent_of_equity", "fixed", "cash"
	DefaultQtyValue float64
	CommissionType  string // "percent", "cash_per_order", "cash_per_contract"
	CommissionValue float64
	Slippage        int // in minticks, on market and stop orders
	Pyramiding      int
	ProcessOnClose  bool

	FillLimits       int     // backtest_fill_limits_assumption: ticks the price must go past a limit
	MarginLong       float64 // in percent of a position's worth, 0 to not look at it
	MarginShort      float64
	CloseEntriesRule string // "FIFO" or "ANY"
	CalcOnOrderFills bool
	// CalcOnEveryTick fills what is ordered at the close of the newest bar
	// (ProcessOnClose, close(immediately)) while that bar is still going on, also
	// with BrokerOptions.Wait. The
	// script itself is run on every tick either way.
	CalcOnEveryTick bool
	// CalcOnEveryHistoryTick runs the script at every point of a past bar the
	// broker comes by: the four of its path, or with the magnifier the end of
	// every smaller bar. Each run sees the whole bar, as it does after fills.
	CalcOnEveryHistoryTick bool
	BarMagnifier           bool    // use_bar_magnifier: needs RunData
	RiskFreeRate           float64 // percent a year
	Currency               string  // "" for the symbol's; amounts are not converted

	version int
}

const defaultCapital = 1_000_000

// StrategyTrade is one completed round-trip trade produced by a strategy run.
type StrategyTrade struct {
	ID        int
	EntryID   string
	ExitID    string // the exit's comment, or its order's id without one
	Side      int    // +1 long, -1 short
	Qty       float64
	EntryBar  int
	ExitBar   int
	EntryTime int64
	ExitTime  int64
	Entry     float64
	Exit      float64
	Fee       float64
	PnL       float64
	ReturnPct float64
	CumEquity float64

	EntryComment string
	ExitOrder    string // the id of the order that closed it
	ExitComment  string
	MarginCall   bool
	CumPnL       float64 // of this and the trades before
	CumPct       float64 // of the initial capital
	// How far the trade was ahead and behind at most, less the fee of its
	// entry: amounts, 0 or more. Percentages, ReturnPct too, are of what the
	// entry cost with that fee.
	RunUp, RunUpPct       float64
	Drawdown, DrawdownPct float64
}

// StrategySignal is one live-tradable event from a strategy run: an entry
// fill, an exit fill or a close, on the bar it happened. Auto trading watches
// the newest signals to mirror them onto the connected exchange account.
type StrategySignal struct {
	Bar     int     // bar index in the run the signal was produced
	Time    int64   // bar start, Unix ms
	Kind    string  // "entry", "exit" or "close"
	ID      string  // strategy.entry / strategy.exit id
	Side    int     // +1 long, -1 short, 0 for a full close
	Price   float64 // fill price the backtest used
	Qty     float64 // filled quantity, NaN when the close was all
	SL, TP  float64 // absolute protective prices from strategy.exit, NaN when none
	Comment string  // the signal's comment, suitable for an order note
}

// StrategyResult holds the backtest summary, open position, closed trades,
// and per-bar mark-to-market equity curve.
type StrategyResult struct {
	InitialCapital float64
	Equity         float64
	Cash           float64
	NetProfit      float64 // of the open position too; All.NetProfit is of closed trades
	NetProfitPct   float64
	GrossProfit    float64
	GrossLoss      float64
	TotalTrades    int
	WinningTrades  int
	LosingTrades   int
	WinRate        float64
	ProfitFactor   float64
	MaxDrawdown    float64 // from bar's close to bar's close
	MaxDrawdownPct float64
	SharpeRatio    float64 // of bars' returns, made yearly; Sharpe is of months'
	AvgTrade       float64
	AvgWin         float64
	AvgLoss        float64

	PosSide      int // +1 long, -1 short, 0 flat
	PosSize      float64
	PosAvgPrice  float64
	PosEntryBar  int
	PosEntryTime int64
	PosEntryID   string

	Trades      []StrategyTrade
	Signals     []StrategySignal
	EquityCurve []float64

	All, Long, Short StrategyStats

	MaxRunup, MaxRunupPct                       float64 // from close to close
	MaxDrawdownIntrabar, MaxDrawdownIntrabarPct float64 // along the price's path within bars
	MaxRunupIntrabar, MaxRunupIntrabarPct       float64
	Sharpe, Sortino                             float64         // see monthly
	Months                                      int             // they are of
	BuyHold, BuyHoldPct                         float64         // the profit of buying at the first bar's open and holding
	Open                                        []StrategyTrade // the open ones as they stand, the oldest first
	Fills                                       []OrderFill
	Rejected                                    int // entries the account had not enough for
	// Met are the bars met with orders or a position, Magnified those of them
	// looked into with bars of MagnifierTF, "" without the magnifier.
	Met, Magnified int
	MagnifierTF    string
}

var strategyDeclParams = []string{
	"title", "shorttitle", "overlay", "format", "precision", "scale", "pyramiding",
	"calc_on_order_fills", "calc_on_every_tick", "max_bars_back", "backtest_fill_limits_assumption",
	"default_qty_type", "default_qty_value", "initial_capital", "currency", "slippage",
	"commission_type", "commission_value", "process_orders_on_close", "close_entries_rule",
	"margin_long", "margin_short", "explicit_plot_zorder", "max_lines_count", "max_labels_count",
	"max_boxes_count", "calc_bars_count", "risk_free_rate", "use_bar_magnifier",
	"fill_orders_on_standard_ohlc", "max_polylines_count", "dynamic_requests", "behind_chart", "calc_on_every_history_tick",
}

func compileStrategy(c *compiler, a []cx, x *callX) (cx, error) {
	s := c.s
	if s.declared {
		return cx{}, errAt(x.t, "strategy 只能写一次")
	}
	o, f := objArgs{strategyDeclParams, a}, &fixedArgs{x: x}
	title := f.text("title", o.get("title"), "")
	if title == "" && f.err == nil {
		return cx{}, errAt(x.t, "strategy 的第一个参数要是策略名字，如 strategy(\"我的策略\")")
	}
	s.Title, s.IsStrategy, s.declared = title, true, true
	s.look(o, f)

	// The defaults are the documented ones: a million to trade with, one
	// contract an order, and since version 6 no more than the account can pay
	// for.
	cfg := StrategyConfig{version: c.mod.version}
	num := func(name string, def float64) float64 { return f.atLeast(0, name, o.get(name), def) }
	whole := func(name string) int { return int(math.Round(min(num(name, 0), 1e9))) }
	flag := func(name string) bool { return f.flag(name, o.get(name), false) }
	margin := 0.0
	if cfg.version >= 6 {
		margin = 100
	}
	if cfg.InitialCapital = num("initial_capital", defaultCapital); cfg.InitialCapital == 0 {
		cfg.InitialCapital = defaultCapital
	}
	cfg.DefaultQtyType = f.word("default_qty_type", o.get("default_qty_type"), "fixed", "fixed", "cash", "percent_of_equity")
	cfg.DefaultQtyValue = num("default_qty_value", 1)
	cfg.CommissionType = f.word("commission_type", o.get("commission_type"), "percent", "percent", "cash_per_order", "cash_per_contract")
	cfg.CommissionValue = num("commission_value", 0)
	cfg.Slippage, cfg.Pyramiding, cfg.FillLimits = whole("slippage"), whole("pyramiding"), whole("backtest_fill_limits_assumption")
	cfg.MarginLong, cfg.MarginShort = num("margin_long", margin), num("margin_short", margin)
	cfg.ProcessOnClose, cfg.CalcOnOrderFills = flag("process_orders_on_close"), flag("calc_on_order_fills")
	cfg.CalcOnEveryTick, cfg.BarMagnifier = flag("calc_on_every_tick"), flag("use_bar_magnifier")
	cfg.CalcOnEveryHistoryTick = flag("calc_on_every_history_tick")
	flag("fill_orders_on_standard_ohlc") // which bars they are filled on is the host's to say
	cfg.RiskFreeRate = f.num("risk_free_rate", o.get("risk_free_rate"), 2)
	cfg.CloseEntriesRule = f.word("close_entries_rule", o.get("close_entries_rule"), "FIFO", "FIFO", "ANY")
	if cur := f.text("currency", o.get("currency"), ""); cur != "" && cur != "NONE" {
		if _, ok := builtinVars["currency."+cur]; !ok {
			f.wrong(errAt(o.get("currency").tok, "没有叫 %s 的货币", cur))
		}
		cfg.Currency = cur
	}
	s.Strategy = cfg
	s.OrderMessage = orderMessage(s.src)
	return cx{k: kVoid}, f.err
}

// orderText are the parameters of the order functions that take text.
var orderText = []string{"id", "from_entry", "oca_name", "oca_type", "comment", "comment_profit", "comment_loss", "comment_trailing",
	"alert_message", "alert_profit", "alert_loss", "alert_trailing", "type"}

// orderFn is a function that does something with the broker: need are the
// parameters that must be given.
func orderFn(params string, need string, bind func(o objArgs) func(m *Machine, st *strategyState)) *bfn {
	names := strings.Fields(params)
	return &bfn{params: names, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		if c.s.declared && !c.s.IsStrategy && !c.s.IsLibrary {
			c.warn(x.t, "%s 只能用在策略里：把开头的 indicator() 换成 strategy()", x.fn)
		}
		for i, p := range names {
			v := a[i]
			text := slices.Contains(orderText, p)
			switch {
			case !given(v):
				if slices.Contains(strings.Fields(need), p) {
					return cx{}, errAt(x.t, "%s 少了参数 %s", x.fn, p)
				}
			case isNaX(v):
				if a[i] = naX; text {
					a[i] = strX("")
				}
			case text && v.k != kStr:
				return cx{}, errAt(v.tok, "%s 的参数 %s 要是文字", x.fn, p)
			case !text && v.k != kFloat:
				return cx{}, errAt(v.tok, "%s 的参数 %s 要是数值", x.fn, p)
			}
		}
		o := objArgs{names, a}
		do, when := bind(o), o.num("when", 1)
		return voidX(func(m *Machine) {
			if m.strat != nil && truth(when(m)) {
				do(m, m.strat)
			}
		}), nil
	}}
}

// placing binds strategy.entry and strategy.order.
func placing(kind orderKind) func(o objArgs) func(m *Machine, st *strategyState) {
	return func(o objArgs) func(m *Machine, st *strategyState) {
		id, side, qty, limit, stop := o.text("id"), o.num("direction", nan), o.num("qty", nan), o.num("limit", nan), o.num("stop", nan)
		if long := o.get("long"); given(long) { // of version 4: whether to buy
			side = func(m *Machine) float64 {
				if truth(long.f(m)) && long.f(m) > 0 {
					return 1
				}
				return -1
			}
		}
		group, oca, comment, alert, silent := o.text("oca_name"), o.text("oca_type"), o.text("comment"), o.text("alert_message"), o.num("disable_alert", 0)
		return func(m *Machine, st *strategyState) {
			w := workingOrder{kind: kind, id: id(m), qty: qty(m), limit: limit(m), stop: stop(m), group: group(m), oca: oca(m),
				comment: comment(m), alert: alert(m), silent: truth(silent(m))}
			if d := side(m); d > 0 {
				w.side = 1
			} else if d < 0 {
				w.side = -1
			}
			st.place(w)
		}
	}
}

func closing(kind orderKind) func(o objArgs) func(m *Machine, st *strategyState) {
	return func(o objArgs) func(m *Machine, st *strategyState) {
		id, comment, qty, pct := o.text("id"), o.text("comment"), o.num("qty", nan), o.num("qty_percent", nan)
		alert, now, silent := o.text("alert_message"), o.num("immediately", 0), o.num("disable_alert", 0)
		return func(m *Machine, st *strategyState) {
			w := workingOrder{kind: kind, id: id(m), comment: comment(m), qty: qty(m), qtyPct: pct(m), alert: alert(m), silent: truth(silent(m))}
			if !truth(now(m)) {
				st.place(w)
			} else if st.posSide != 0 && st.open() && !st.waits(m) {
				st.fill(w, st.slip(st.price, st.posSide < 0))
			}
		}
	}
}

func exiting(o objArgs) func(m *Machine, st *strategyState) {
	id, from, qty, pct := o.text("id"), o.text("from_entry"), o.num("qty", nan), o.num("qty_percent", nan)
	profit, limit, loss, stop := o.num("profit", nan), o.num("limit", nan), o.num("loss", nan), o.num("stop", nan)
	price, points, offset, group := o.num("trail_price", nan), o.num("trail_points", nan), o.num("trail_offset", nan), o.text("oca_name")
	comments := [4]func(*Machine) string{o.text("comment"), o.text("comment_profit"), o.text("comment_loss"), o.text("comment_trailing")}
	alerts := [4]func(*Machine) string{o.text("alert_message"), o.text("alert_profit"), o.text("alert_loss"), o.text("alert_trailing")}
	silent := o.num("disable_alert", 0)
	return func(m *Machine, st *strategyState) {
		e := exitOrder{id: id(m), from: from(m), qty: qty(m), qtyPct: pct(m), profit: profit(m), limit: limit(m), loss: loss(m), stop: stop(m),
			trailPrice: price(m), trailPoints: points(m), trailOffset: offset(m), group: group(m), silent: truth(silent(m))}
		for k := range comments {
			e.comments[k], e.alerts[k] = comments[k](m), alerts[k](m)
		}
		st.placeExit(e)
	}
}

func initStrategyBuiltins() {
	builtinFuncs["strategy"] = &bfn{params: strategyDeclParams, global: true, compile: compileStrategy}
	order := "id direction qty limit stop oca_name oca_type comment alert_message disable_alert when long"
	for name, f := range map[string]*bfn{
		"entry":     orderFn(order, "id", placing(ordEntry)),
		"order":     orderFn(order, "id", placing(ordOrder)),
		"close":     orderFn("id comment qty qty_percent alert_message immediately disable_alert when", "id", closing(ordClose)),
		"close_all": orderFn("comment alert_message immediately disable_alert when", "", closing(ordCloseAll)),
		"exit": orderFn("id from_entry qty qty_percent profit limit loss stop trail_price trail_points trail_offset oca_name "+
			"comment comment_profit comment_loss comment_trailing alert_message alert_profit alert_loss alert_trailing disable_alert when", "id", exiting),
		"cancel": orderFn("id when", "id", func(o objArgs) func(m *Machine, st *strategyState) {
			id := o.text("id")
			return func(m *Machine, st *strategyState) { st.cancel(id(m)) }
		}),
		"cancel_all": orderFn("when", "", func(objArgs) func(m *Machine, st *strategyState) {
			return func(_ *Machine, st *strategyState) { st.cancelAll() }
		}),
	} {
		if inner := f.compile; name == "entry" || name == "order" {
			f.compile = func(c *compiler, a []cx, x *callX) (cx, error) {
				if !given(a[1]) && !given(a[len(a)-1]) {
					return cx{}, errAt(x.t, "%s 少了参数 %s", x.fn, "direction")
				}
				return inner(c, a, x)
			}
		}
		builtinFuncs["strategy."+name] = f
		silent["strategy."+name] = true
	}

	count := func(set func(r *riskRules, n float64)) func(o objArgs) func(m *Machine, st *strategyState) {
		return func(o objArgs) func(m *Machine, st *strategyState) {
			n := o.num(o.params[0], 0)
			return func(m *Machine, st *strategyState) { set(&st.risk, max(n(m), 0)) }
		}
	}
	amount := func(set func(r *riskRules, v float64, pct bool)) func(o objArgs) func(m *Machine, st *strategyState) {
		return func(o objArgs) func(m *Machine, st *strategyState) {
			v, kind := o.num("value", 0), o.text("type")
			return func(m *Machine, st *strategyState) { set(&st.risk, max(v(m), 0), kind(m) != "cash") }
		}
	}
	for name, f := range map[string]*bfn{
		"max_cons_loss_days":         orderFn("count alert_message", "count", count(func(r *riskRules, n float64) { r.lossDays = int(n) })),
		"max_intraday_filled_orders": orderFn("count alert_message", "count", count(func(r *riskRules, n float64) { r.dayFills = int(n) })),
		"max_position_size":          orderFn("contracts", "contracts", count(func(r *riskRules, n float64) { r.maxSize = n })),
		"max_drawdown":               orderFn("value type alert_message", "value type", amount(func(r *riskRules, v float64, pct bool) { r.drawdown, r.drawdownPct = v, pct })),
		"max_intraday_loss":          orderFn("value type alert_message", "value type", amount(func(r *riskRules, v float64, pct bool) { r.dayLoss, r.dayLossPct = v, pct })),
		"allow_entry_in": {params: []string{"value"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if !given(a[0]) || a[0].k != kStr {
				return cx{}, errAt(x.t, "%s 少了参数 %s", x.fn, "value")
			}
			which := a[0].text()
			return voidX(func(m *Machine) {
				if m.strat != nil {
					m.strat.risk.allow = map[string]int{"long": 1, "short": -1}[which(m)]
				}
			}), nil
		}},
	} {
		builtinFuncs["strategy.risk."+name] = f
		silent["strategy.risk."+name] = true
	}
	initStrategyVars()
}
