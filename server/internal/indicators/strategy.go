package indicators

import (
	"math"
	"slices"
	"time"

	"candle/market"
	"candle/pine"
)

// maxStrategyOrders is how many of the newest orders a run hands to the
// chart; the report has the trades.
const maxStrategyOrders = 9000

// StrategyReport is what a run says of a strategy() script beside its plots:
// the key figures, the position and the orders for the chart. All the rest is
// in StrategyDetail, which is worked out when it is asked for.
type StrategyReport struct {
	// Config is what it was traded with, Script what the script declares.
	Config  StrategyConfig  `json:"config"`
	Script  StrategyConfig  `json:"script"`
	Summary StrategySummary `json:"summary"`
	// Open is the position held at the end, all its entries as one; nil when
	// flat.
	Open *StrategyOpen `json:"open"`
	// Orders are the filled ones, the oldest first and the newest 9,000 at
	// most. A live delta has only those of its bars.
	Orders []StrategyOrder `json:"orders"`

	src *strategySource
}

// StrategyConfig are the properties of a strategy.
type StrategyConfig struct {
	InitialCapital   float64 `json:"initialCapital"`
	Currency         string  `json:"currency"` // of the account
	QtyType          string  `json:"qtyType"`  // percent_of_equity, fixed, cash
	QtyValue         float64 `json:"qtyValue"`
	Pyramiding       int     `json:"pyramiding"`
	CommissionType   string  `json:"commissionType"` // percent, cash_per_order, cash_per_contract
	CommissionValue  float64 `json:"commissionValue"`
	Slippage         int     `json:"slippage"`   // ticks
	FillLimits       int     `json:"fillLimits"` // ticks beyond a limit
	MarginLong       float64 `json:"marginLong"` // percent, 0 for no margin
	MarginShort      float64 `json:"marginShort"`
	CalcOnOrderFills bool    `json:"calcOnOrderFills"`
	CalcOnEveryTick  bool    `json:"calcOnEveryTick"`
	CalcOnHistory    bool    `json:"calcOnEveryHistoryTick"`
	ProcessOnClose   bool    `json:"processOnClose"`
	BarMagnifier     bool    `json:"barMagnifier"`
	CloseRule        string  `json:"closeRule"` // FIFO, ANY
	RiskFreeRate     float64 `json:"riskFreeRate"`
}

// StrategySummary are the figures of the head of the report.
type StrategySummary struct {
	Equity         num `json:"equity"`
	NetProfit      num `json:"netProfit"` // of closed trades
	NetProfitPct   num `json:"netProfitPct"`
	OpenPnL        num `json:"openPnl"`
	Trades         int `json:"trades"`
	Wins           int `json:"wins"`
	WinRate        num `json:"winRate"`
	ProfitFactor   num `json:"profitFactor"` // null without a losing trade
	MaxDrawdown    num `json:"maxDrawdown"`  // along the price's path in the bars
	MaxDrawdownPct num `json:"maxDrawdownPct"`
}

type StrategyOpen struct {
	Side      string `json:"side"` // long, short
	Qty       num    `json:"qty"`
	AvgPrice  num    `json:"avgPrice"`
	EntryTime int64  `json:"entryTime"`
	EntryID   string `json:"entryId,omitempty"`
}

// StrategyOrder is an order that was filled, for a mark on the chart.
type StrategyOrder struct {
	T       int64           `json:"t"`
	ID      string          `json:"id,omitempty"`
	Comment string          `json:"comment,omitempty"`
	Side    string          `json:"side"` // buy, sell
	Qty     num             `json:"qty"`
	Price   num             `json:"price"`
	Pos     num             `json:"pos"` // the position after it, below 0 when short
	Closes  []StrategyClose `json:"closes,omitempty"`
}

// StrategyClose is a trade an order ended, or a part of one.
type StrategyClose struct {
	Trade int   `json:"trade"`
	T     int64 `json:"t"` // of the entry
	Price num   `json:"price"`
	Qty   num   `json:"qty"`
	PnL   num   `json:"pnl"`
}

// strategySource is what a report is made of. Nothing in it changes once the
// run is over.
type strategySource struct {
	r        *pine.StrategyResult
	cfg      pine.StrategyConfig
	bars     []market.Bar
	broker   pine.BrokerOptions
	loc      *time.Location
	interval int64
	point    float64
	notes    []StrategyNote
}

func sideName(side int) string {
	if side < 0 {
		return "short"
	}
	return "long"
}

func configOf(c pine.StrategyConfig, currency string) StrategyConfig {
	if c.Currency != "" {
		currency = c.Currency
	}
	return StrategyConfig{
		InitialCapital: c.InitialCapital, Currency: currency, QtyType: c.DefaultQtyType, QtyValue: c.DefaultQtyValue, Pyramiding: c.Pyramiding,
		CommissionType: c.CommissionType, CommissionValue: c.CommissionValue, Slippage: c.Slippage, FillLimits: c.FillLimits,
		MarginLong: c.MarginLong, MarginShort: c.MarginShort, CalcOnOrderFills: c.CalcOnOrderFills, CalcOnEveryTick: c.CalcOnEveryTick, CalcOnHistory: c.CalcOnEveryHistoryTick,
		ProcessOnClose: c.ProcessOnClose, BarMagnifier: c.BarMagnifier, CloseRule: c.CloseEntriesRule, RiskFreeRate: c.RiskFreeRate,
	}
}

// strategyReport is nil for a script that is no strategy.
func strategyReport(s *pine.Script, m *pine.Machine, env pine.Env, bars []market.Bar, notes []StrategyNote) *StrategyReport {
	if !s.IsStrategy || m.Strategy == nil {
		return nil
	}
	src := &strategySource{r: m.Strategy, cfg: s.Strategy, bars: bars, broker: env.Broker, loc: env.Loc, interval: env.IntervalMs, point: 1, notes: notes}
	currency := ""
	if env.Broker.Config != nil {
		src.cfg = *env.Broker.Config
	}
	if env.Info != nil {
		currency = env.Info.Currency
		if env.Info.PointValue > 0 {
			src.point = env.Info.PointValue
		}
	}
	r := src.r
	out := &StrategyReport{
		Config: configOf(src.cfg, currency), Script: configOf(s.Strategy, currency),
		Summary: StrategySummary{
			Equity: num(r.Equity), NetProfit: num(r.All.NetProfit), NetProfitPct: num(r.All.NetProfitPct), OpenPnL: num(r.All.OpenPnL),
			Trades: r.All.Trades, Wins: r.All.Wins, WinRate: num(r.All.WinRate), ProfitFactor: num(r.All.ProfitFactor),
			MaxDrawdown: num(r.MaxDrawdownIntrabar), MaxDrawdownPct: num(r.MaxDrawdownIntrabarPct),
		},
		Orders: strategyOrders(r),
		src:    src,
	}
	if r.PosSide != 0 {
		out.Open = &StrategyOpen{
			Side: sideName(r.PosSide), Qty: num(math.Abs(r.PosSize)), AvgPrice: num(r.PosAvgPrice),
			EntryTime: r.PosEntryTime / 1000, EntryID: r.PosEntryID,
		}
	}
	return out
}

// strategyOrders joins the orders with the trades they ended. Both are in
// the order in which they came about, and what an order took off the position
// is what its trades add up to.
func strategyOrders(r *pine.StrategyResult) []StrategyOrder {
	first := max(len(r.Fills)-maxStrategyOrders, 0)
	out := make([]StrategyOrder, 0, len(r.Fills)-first)
	held, next := 0.0, 0
	for i, f := range r.Fills {
		o := StrategyOrder{T: f.Time / 1000, ID: f.ID, Comment: f.Comment, Side: f.Action, Qty: num(f.Qty), Price: num(f.Price), Pos: num(f.Size)}
		closed := 0.0
		if held > 0 && f.Action == "sell" || held < 0 && f.Action == "buy" {
			closed = min(math.Abs(held), f.Qty)
		}
		for closed > 1e-9*f.Qty && next < len(r.Trades) {
			t := r.Trades[next]
			next++
			closed -= t.Qty
			if i >= first {
				o.Closes = append(o.Closes, StrategyClose{Trade: t.ID, T: t.EntryTime / 1000, Price: num(t.Entry), Qty: num(t.Qty), PnL: num(t.PnL)})
			}
		}
		held = f.Size
		if i >= first {
			out = append(out, o)
		}
	}
	return out
}

// since is r with the orders filled at t or later.
func (r *StrategyReport) since(t int64) *StrategyReport {
	if r == nil {
		return nil
	}
	out := *r
	out.Orders = r.Orders[len(ordersBefore(r.Orders, t)):]
	return &out
}

func ordersBefore(list []StrategyOrder, t int64) []StrategyOrder {
	n := len(list)
	for n > 0 && list[n-1].T >= t {
		n--
	}
	return list[:n]
}

// sameOrders is whether two runs filled the same orders before t.
func sameOrders(a, b []StrategyOrder, t int64) bool {
	return slices.EqualFunc(ordersBefore(a, t), ordersBefore(b, t), func(a, b StrategyOrder) bool {
		return a.T == b.T && a.ID == b.ID && a.Comment == b.Comment && a.Side == b.Side && a.Qty == b.Qty && a.Price == b.Price && a.Pos == b.Pos &&
			slices.Equal(a.Closes, b.Closes)
	})
}
