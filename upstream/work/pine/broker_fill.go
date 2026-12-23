package pine

import (
	"math"
	"slices"
)

// OrderFill is an order that was filled.
type OrderFill struct {
	Bar     int
	Time    int64  // when the bar opens
	ID      string // the order's
	Action  string // "buy" or "sell"
	Qty     float64
	Price   float64
	Comment string
	Alert   string  // its alert_message
	Silent  bool    // disable_alert
	Size    float64 // the position after it, below 0 when short
}

const marginCall = "Margin call"

// fill fills o at price.
func (st *strategyState) fill(o workingOrder, price float64) {
	if !validPrice(price) {
		return
	}
	label := orElse(o.comment, o.id)
	done := 0.0
	switch o.kind {
	case ordClose, ordCloseAll:
		held := st.claimed(o.id)
		if o.kind == ordCloseAll {
			held = st.posQty
		}
		qty := held
		if o.qty > 0 {
			qty = min(o.qty, held)
		} else if o.qtyPct > 0 {
			qty = held * min(o.qtyPct, 100) / 100
		}
		if o.kind == ordCloseAll {
			o.id = ""
		}
		o.side = -st.posSide
		done = st.leave(func(l *lot) bool { return o.id == "" || l.entryID == o.id }, qty, price, exitNote{orElse(label, "Close"), o.id, o.comment, false})
	case ordEntry:
		if st.posSide == -o.side {
			st.leave(nil, st.posQty, price, exitNote{label, o.id, o.comment, false})
			done = st.closed
		}
		if st.risk.allow*o.side < 0 {
			break
		}
		qty := st.quantity(&o, price)
		if m := st.risk.maxSize; m > 0 {
			qty = min(qty, m-st.posQty)
		}
		if st.posSide == o.side && st.openLots() >= max(st.cfg.Pyramiding, 1) || !st.enter(&o, qty, price) {
			break
		}
		done += qty
	case ordOrder:
		qty := st.quantity(&o, price)
		if st.posSide == -o.side && qty > 0 {
			done = st.leave(nil, min(qty, st.posQty), price, exitNote{label, o.id, o.comment, false})
			qty -= done
		}
		if qty > 1e-12 && st.enter(&o, qty, price) {
			done += qty
		}
	}
	if done > 0 {
		st.filled(o.id, o.side, done, price, o.comment, o.alert, o.silent, o.group, o.oca)
	}
}

// quantity is how much o is for when it fills at price.
func (st *strategyState) quantity(o *workingOrder, price float64) float64 {
	q := o.qty
	if !(q > 0) {
		q = st.defaultQty(price)
	} else if st.least > 0 {
		q = math.Floor(q/st.least+1e-9) * st.least
	}
	return max(q-o.taken, 0)
}

// fillExit fills e for the entry l.
func (st *strategyState) fillExit(e exitOrder, l lot, why int, qty, price float64) {
	comment := orElse(e.comments[why], e.comments[exitAny])
	side := -st.posSide
	done := st.leave(func(o *lot) bool { return o.no == l.no }, qty, price, exitNote{orElse(comment, e.id), e.id, comment, false})
	if done > 0 {
		st.filled(e.id, side, done, price, comment, orElse(e.alerts[why], e.alerts[exitAny]), e.silent, e.group, "reduce")
	}
}

// filled is what follows a fill: the others of its group, the exits left of
// nothing, and the script, where it runs again.
func (st *strategyState) filled(id string, side int, qty, price float64, comment, alert string, silent bool, group, oca string) {
	action := "buy"
	if side < 0 {
		action = "sell"
	}
	st.toil(len(st.pending) + len(st.exits))
	if len(st.fills) >= maxOrders && st.m != nil {
		st.m.runErr("策略成交的订单太多，一次运行最多 %d 笔", maxOrders)
	}
	st.fills = append(st.fills, OrderFill{Bar: st.i, Time: st.time, ID: id, Action: action, Qty: qty, Price: price, Comment: comment, Alert: alert, Silent: silent,
		Size: float64(st.posSide) * st.posQty})
	st.noted += int64(len(id) + len(comment) + len(alert))
	if group != "" && oca != "none" && oca != "" {
		st.pending = slices.DeleteFunc(st.pending, func(o workingOrder) bool { return o.group == group && o.oca == oca && oca == "cancel" })
		if oca == "reduce" {
			for k := range st.pending {
				if o := &st.pending[k]; o.group == group && o.oca == oca {
					o.taken += qty
				}
			}
			for k := range st.exits {
				if e := &st.exits[k]; e.group == group && e.id != id {
					e.taken += qty
				}
			}
			st.pending = slices.DeleteFunc(st.pending, func(o workingOrder) bool { return o.taken > 0 && o.qty > 0 && o.taken >= o.qty })
		}
	}
	st.prune()
	st.risk.fills++
	if st.again != nil && st.reruns < 100 {
		st.reruns++
		st.again()
	}
}

// enter opens a lot, unless the account cannot carry it.
func (st *strategyState) enter(o *workingOrder, qty, price float64) bool {
	if qty <= 0 || math.IsNaN(qty) || math.IsInf(qty, 0) {
		return false
	}
	if r := st.margin(o.side); r > 0 {
		have := st.cash + float64(st.posSide)*(price-st.posPrice)*st.posQty*st.point
		if (st.posQty+qty)*price*st.point*r > have*(1+1e-9) {
			st.rejected++
			return false
		}
	}
	st.toil(2*len(st.lots) + len(st.exits))
	st.posSide = o.side
	st.lotNo++
	// With slippage, or beyond a limit, the price is not where the order fills.
	at := orPrice(st.price, price)
	st.lots = append(st.lots, lot{no: st.lotNo, entryID: o.id, comment: o.comment, size: qty, qty: qty, claim: qty, price: price,
		fee: st.fee(price, qty), bar: st.i, time: st.time, high: max(price, at), low: min(price, at)})
	st.sync()
	st.held(o.side, st.posQty)
	stop, target := st.protection(o.id)
	st.signals = append(st.signals, StrategySignal{
		Bar: st.i, Time: st.time, Kind: "entry", ID: o.id, Side: o.side,
		Price: price, Qty: qty, SL: stop, TP: target, Comment: o.comment,
	})
	st.noted += int64(len(o.id) + len(o.comment))
	return true
}

// orPrice is p, or q when p is no price.
func orPrice(p, q float64) float64 {
	if validPrice(p) {
		return p
	}
	return q
}

// protection is where the exits placed for the entry id, the newest lot,
// have their stop and target, na without: a live order can be given them.
func (st *strategyState) protection(id string) (stop, target float64) {
	stop, target = nan, nan
	l := &st.lots[len(st.lots)-1]
	for k := range st.exits {
		if e := &st.exits[k]; e.from == id || e.from == "" {
			s, t, _ := st.exitLevels(e, l)
			if !math.IsNaN(s) {
				stop = s
			}
			if !math.IsNaN(t) {
				target = t
			}
		}
	}
	return stop, target
}

// exitNote is what a trade tells of its end: label is the comment or, for
// want of one, the order's id.
type exitNote struct {
	label, id, comment string
	margin             bool
}

// leave closes qty of the position at price, of the lots that of picks, all
// when nil. The trades closed are the oldest ones, or with the rule "ANY"
// those of the lots.
func (st *strategyState) leave(of func(*lot) bool, qty, price float64, note exitNote) float64 {
	st.toil(4 * len(st.lots))
	st.closed = 0
	if st.posSide == 0 || !validPrice(price) || !(qty > 0) {
		return 0
	}
	claims := 0.0
	for k := range st.lots {
		if l := &st.lots[k]; of == nil || of(l) {
			claims += l.claim
		}
	}
	if qty = min(qty, claims); qty <= 0 {
		return 0
	}
	named := of != nil && st.cfg.CloseEntriesRule == "ANY"
	for k, left := 0, qty; k < len(st.lots) && left > 1e-12; k++ {
		if l := &st.lots[k]; of == nil || of(l) {
			took := min(l.claim, left)
			if left -= took; l.claim-took <= 1e-12 {
				took = l.claim
			}
			l.claim -= took
			if named {
				st.closeLot(l, took, qty, price, note)
			}
		}
	}
	if !named {
		for k, left := 0, qty; k < len(st.lots) && left > 1e-12; k++ {
			if l := &st.lots[k]; l.qty > 0 {
				took := min(l.qty, left)
				if left -= took; l.qty-took <= 1e-12 {
					took = l.qty
				}
				st.closeLot(l, took, qty, price, note)
			}
		}
	}
	st.signals = append(st.signals, StrategySignal{
		Bar: st.i, Time: st.time, Kind: "exit", ID: note.label, Side: st.posSide,
		Price: price, Qty: qty, Comment: note.label,
	})
	st.noted += int64(2 * len(note.label))
	st.closed = qty
	st.sync()
	return qty
}

// closeLot closes qty of l's trade, a part of an order for whole.
func (st *strategyState) closeLot(l *lot, qty, whole, price float64, note exitNote) {
	entryFee := l.fee
	if qty < l.qty {
		entryFee *= qty / l.qty
	}
	exitFee := st.fee(price, qty)
	if st.cfg.CommissionType == "cash_per_order" && qty < whole {
		exitFee = st.fee(price, whole) * (qty / whole)
	}
	d, fee, worth := float64(st.posSide), entryFee+exitFee, l.price*qty*st.point
	pnl := (price-l.price)*d*qty*st.point - fee
	best, worst := l.high, l.low
	if d < 0 {
		best, worst = worst, best
	}
	t := StrategyTrade{
		ID: len(st.trades) + 1, EntryID: l.entryID, ExitID: note.label, Side: st.posSide, Qty: qty,
		EntryBar: l.bar, ExitBar: st.i, EntryTime: l.time, ExitTime: st.time, Entry: l.price, Exit: price, Fee: fee, PnL: pnl,
		EntryComment: l.comment, ExitOrder: note.id, ExitComment: note.comment, MarginCall: note.margin,
		RunUp: max((best-l.price)*d*qty*st.point, 0), Drawdown: max((l.price-worst)*d*qty*st.point, 0),
	}
	if worth > 0 {
		t.ReturnPct, t.RunUpPct, t.DrawdownPct = pnl/worth*100, t.RunUp/worth*100, t.Drawdown/worth*100
	}
	st.cash += pnl
	t.CumEquity, t.CumPnL = st.cash, st.cash-st.cfg.InitialCapital
	t.CumPct = t.CumPnL / st.cfg.InitialCapital * 100
	st.count(&t)
	st.trades = append(st.trades, t)
	st.noted += t.said()
	l.qty -= qty
	l.fee -= entryFee
}

// margin is the part of a position's worth the account must have for it.
func (st *strategyState) margin(side int) float64 {
	if side < 0 {
		return st.cfg.MarginShort / 100
	}
	return st.cfg.MarginLong / 100
}

// checkMargin closes a part of a position the account cannot carry at the
// price x: four times what would do.
func (st *strategyState) checkMargin(x float64) {
	r := st.margin(st.posSide)
	if r <= 0 || r >= 1 && st.posSide > 0 {
		return // a long position paid in full never needs more
	}
	worth := x * st.posQty * st.point
	equity := st.cash + float64(st.posSide)*(x-st.posPrice)*st.posQty*st.point
	free := equity - worth*r
	if free >= 0 {
		return
	}
	least := st.least
	if least <= 0 {
		least = 1
		if st.posQty != math.Floor(st.posQty) {
			least = 1e-6
		}
	}
	cover := math.Trunc(-free/r/(x*st.point)/least) * least
	if cover <= 0 {
		return
	}
	side := -st.posSide
	if done := st.leave(nil, min(4*cover, st.posQty), st.slip(x, side > 0), exitNote{marginCall, marginCall, "", true}); done > 0 {
		st.filled(marginCall, side, done, x, marginCall, "", false, "", "")
	}
}

// liquidation is the price at which the next margin call comes, na for none.
func (st *strategyState) liquidation() float64 {
	r, d := st.margin(st.posSide), float64(st.posSide)
	if st.posSide == 0 || r <= 0 || r >= 1 && d > 0 {
		return nan
	}
	p := (st.cash/(st.point*st.posQty) - d*st.posPrice) / (r - d)
	if !(p > 0) {
		return nan
	}
	if d < 0 {
		return math.Ceil(p/st.minTick-1e-9) * st.minTick
	}
	return math.Floor(p/st.minTick+1e-9) * st.minTick
}

// riskRules are the strategy.risk.* a script sets: past a limit, everything
// is closed and nothing ordered, until the next day or for good.
type riskRules struct {
	allow        int     // +1 for long entries only, -1 for short, 0 for both
	maxSize      float64 // 0 for none, as the others
	lossDays     int
	drawdown     float64
	drawdownPct  bool
	dayLoss      float64
	dayLossPct   bool
	dayFills     int
	halted, over bool // over: for good

	today int64
	start float64 // the equity the day began with
	lost  int     // days in a row that ended lower
	fills int     // of the day
}

func (r *riskRules) begin() { r.today = math.MinInt64 }

func (r *riskRules) set() bool {
	return r.lossDays > 0 || r.drawdown > 0 || r.dayLoss > 0 || r.dayFills > 0
}

// day starts a new day where the bar st is on does.
func (r *riskRules) day(st *strategyState, m *Machine) {
	if !r.set() {
		return
	}
	d := m.dayOf(st.time)
	if d == r.today {
		return
	}
	now := st.cash
	if st.i > 0 {
		now = st.equityCurve[st.i-1]
	}
	if r.today != math.MinInt64 {
		if r.lost++; now >= r.start {
			r.lost = 0
		}
	}
	r.today, r.start, r.fills = d, now, 0
	r.halted = r.over
}

// check closes everything when the price x takes the strategy past a limit.
func (r *riskRules) check(st *strategyState, x float64) {
	if r.halted || !r.set() {
		return
	}
	why, equity := "", st.equity(x)
	limit := func(v float64, pct bool, of float64) float64 {
		if pct {
			return v / 100 * of
		}
		return v
	}
	switch {
	case r.drawdown > 0 && st.peak-equity >= limit(r.drawdown, r.drawdownPct, st.peak):
		why, r.over = "Max drawdown", true
	case r.lossDays > 0 && r.lost >= r.lossDays:
		why, r.over = "Max losing days in a row", true
	case r.dayLoss > 0 && r.today != math.MinInt64 && r.start-equity >= limit(r.dayLoss, r.dayLossPct, r.start):
		why = "Max loss of the day"
	case r.dayFills > 0 && r.fills >= r.dayFills:
		why = "Max orders filled in a day"
	default:
		return
	}
	r.halted = true
	st.cancelAll()
	if side := -st.posSide; side != 0 {
		price := st.slip(x, side > 0)
		if done := st.leave(nil, st.posQty, price, exitNote{why, why, "", false}); done > 0 {
			st.filled(why, side, done, price, why, "", false, "", "")
		}
	}
}
