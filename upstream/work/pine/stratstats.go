package pine

import (
	"math"
	"slices"
	"time"

	"candle/market"
)

// StrategyStats are the figures of the closed trades of a run: of all, of
// the long ones or of the short ones. Amounts are after commission; those in
// percent (…Pct) are of the initial capital for sums, and of a trade's
// worth at its entry for single trades and their averages. An average or a
// ratio of nothing is NaN.
type StrategyStats struct {
	NetProfit, NetProfitPct     float64 // of closed trades: GrossProfit − GrossLoss
	GrossProfit, GrossProfitPct float64
	GrossLoss, GrossLossPct     float64 // above 0
	OpenPnL, OpenPnLPct         float64 // of the position open at the end
	Commission                  float64 // paid, the open position's entries' too
	MaxContracts                float64 // the most held at once

	Trades, Wins, Losses, Even int
	OpenTrades                 int
	MarginCalls                int     // trades a margin call closed
	WinRate                    float64 // 100·Wins/Trades
	ProfitFactor               float64 // GrossProfit/GrossLoss, +Inf without a loss
	AvgTrade, AvgTradePct      float64
	AvgWin, AvgWinPct          float64
	AvgLoss, AvgLossPct        float64 // below 0
	WinLossRatio               float64 // AvgWin/−AvgLoss
	LargestWin, LargestWinPct  float64
	// LargestLoss is below 0, 0 without a losing trade.
	LargestLoss, LargestLossPct float64
	// From the bar of the entry to that of the exit: 0 when it is the same.
	AvgBars, AvgBarsWin, AvgBarsLoss float64
}

// sideTally adds up the trades of a side.
type sideTally struct {
	trades, wins, losses, margins  int
	profit, loss, fees             float64
	pct, winPct, lossPct           float64
	best, bestPct, worst, worstPct float64
	bars, winBars, lossBars        int
	held                           float64
}

// extent follows how far equity has been under its peak, and over its
// lowest.
type extent struct {
	peak, trough  float64
	down, downPct float64
	up, upPct     float64
}

func (e *extent) see(v float64) {
	if math.IsNaN(v) {
		return
	}
	if v > e.peak {
		e.peak = v
	}
	if v < e.trough {
		e.trough = v
	}
	e.down, e.up = max(e.down, e.peak-v), max(e.up, v-e.trough)
	if e.peak > 0 {
		e.downPct = max(e.downPct, (e.peak-v)/e.peak*100)
	}
	if e.trough > 0 {
		e.upPct = max(e.upPct, (v-e.trough)/e.trough*100)
	}
}

// tally is what a run adds up as it goes, so that a new tick costs no more
// than its bar.
type tally struct {
	extent          // along the price's path
	closes   extent // from bar's close to bar's close
	sides    [2]sideTally
	closed   float64 // by the last leave
	rejected int

	returnSum, returnSquares float64 // of bars
	returnCount              int
	monthEnd                 int64 // when the month the last bar is in ends
	monthStart               float64
	months                   monthly
}

func (t *tally) begin(capital float64) {
	t.extent = extent{peak: capital, trough: capital}
	t.closes, t.monthStart = t.extent, capital
}

func (t *tally) see(equity float64) { t.extent.see(equity) }

func sideOf(side int) int {
	if side < 0 {
		return 1
	}
	return 0
}

func (t *tally) held(side int, qty float64) {
	s := &t.sides[sideOf(side)]
	s.held = max(s.held, qty)
}

func (t *tally) count(tr *StrategyTrade) {
	s, bars := &t.sides[sideOf(tr.Side)], tr.ExitBar-tr.EntryBar
	s.trades++
	s.fees += tr.Fee
	s.pct += tr.ReturnPct
	s.bars += bars
	if tr.MarginCall {
		s.margins++
	}
	switch {
	case tr.PnL > 0:
		s.wins++
		s.profit += tr.PnL
		s.winPct += tr.ReturnPct
		s.winBars += bars
		s.best, s.bestPct = max(s.best, tr.PnL), max(s.bestPct, tr.ReturnPct)
	case tr.PnL < 0:
		s.losses++
		s.loss -= tr.PnL
		s.lossPct += tr.ReturnPct
		s.lossBars += bars
		s.worst, s.worstPct = min(s.worst, tr.PnL), min(s.worstPct, tr.ReturnPct)
	}
}

// both is the two sides as one.
func (t *tally) both() sideTally {
	a, b := t.sides[0], t.sides[1]
	return sideTally{a.trades + b.trades, a.wins + b.wins, a.losses + b.losses, a.margins + b.margins, a.profit + b.profit, a.loss + b.loss, a.fees + b.fees,
		a.pct + b.pct, a.winPct + b.winPct, a.lossPct + b.lossPct, max(a.best, b.best), max(a.bestPct, b.bestPct), min(a.worst, b.worst), min(a.worstPct, b.worstPct),
		a.bars + b.bars, a.winBars + b.winBars, a.lossBars + b.lossBars, max(a.held, b.held)}
}

func ratio(a, b float64) float64 {
	if b == 0 {
		return nan
	}
	return a / b
}

func (s sideTally) stats(capital float64) StrategyStats {
	n, wins, losses := float64(s.trades), float64(s.wins), float64(s.losses)
	out := StrategyStats{
		NetProfit: s.profit - s.loss, GrossProfit: s.profit, GrossLoss: s.loss, Commission: s.fees, MaxContracts: s.held,
		Trades: s.trades, Wins: s.wins, Losses: s.losses, Even: s.trades - s.wins - s.losses, MarginCalls: s.margins,
		WinRate: ratio(100*wins, n), ProfitFactor: ratio(s.profit, s.loss),
		AvgTrade: ratio(s.profit-s.loss, n), AvgTradePct: ratio(s.pct, n), AvgWin: ratio(s.profit, wins), AvgWinPct: ratio(s.winPct, wins),
		AvgLoss: ratio(-s.loss, losses), AvgLossPct: ratio(s.lossPct, losses),
		LargestWin: s.best, LargestWinPct: s.bestPct, LargestLoss: s.worst, LargestLossPct: s.worstPct,
		AvgBars: ratio(float64(s.bars), n), AvgBarsWin: ratio(float64(s.winBars), wins), AvgBarsLoss: ratio(float64(s.lossBars), losses),
	}
	if s.loss == 0 && s.profit > 0 {
		out.ProfitFactor = math.Inf(1)
	}
	out.WinLossRatio = ratio(out.AvgWin, -out.AvgLoss)
	out.NetProfitPct, out.GrossProfitPct, out.GrossLossPct = out.NetProfit/capital*100, s.profit/capital*100, s.loss/capital*100
	return out
}

// monthly adds up the returns of months, x = equity at the month's end over
// that at its start, less 1, for the two ratios of them:
//
//	Sharpe  = (mean(x) − rf) / sd,  sd = sqrt(Σ(x − mean(x))² / n)
//	Sortino = (mean(x) − rf) / dd,  dd = sqrt(Σ min(x, 0)² / n)
//
// with n the months from that of the first bar to that of the last, the two
// at the ends as far as there are bars of them, and rf the risk-free rate of
// a month: strategy()'s risk_free_rate, 2 % a year when not given, over 12.
// Neither is made yearly. With fewer than two months, or nothing to divide
// by, they are NaN.
type monthly struct {
	n                    int
	sum, squares, losses float64
}

func (r *monthly) add(x float64) {
	r.n++
	r.sum += x
	r.squares += x * x
	r.losses += min(x, 0) * min(x, 0)
}

func (r monthly) ratios(yearlyPct float64) (sharpe, sortino float64) {
	if r.n < 2 {
		return nan, nan
	}
	n := float64(r.n)
	mean := r.sum / n
	over := mean - yearlyPct/100/12
	sd, dd := math.Sqrt(max(r.squares/n-mean*mean, 0)), math.Sqrt(r.losses/n)
	if sharpe, sortino = nan, nan; sd > 1e-12 {
		sharpe = over / sd
	}
	if dd > 1e-12 {
		sortino = over / dd
	}
	return sharpe, sortino
}

// month closes the months that end before the bar at time t, the equity
// before which was last.
func (t *tally) month(at int64, last float64, loc *time.Location) {
	if at < t.monthEnd {
		return
	}
	if t.monthEnd != 0 {
		if t.monthStart > 0 {
			t.months.add(last/t.monthStart - 1)
		}
		t.monthStart = last
	}
	d := time.UnixMilli(at).In(loc)
	t.monthEnd = time.Date(d.Year(), d.Month()+1, 1, 0, 0, 0, 0, loc).UnixMilli()
}

// afterBar takes down where bar i has left the strategy.
func (st *strategyState) afterBar(m *Machine, i int) {
	b := m.bars[i]
	if b.T < st.opts.From {
		st.equityCurve[i], st.posSizeHist[i] = st.cash, 0
		return
	}
	if st.cfg.ProcessOnClose && !st.waits(m) {
		st.atClose(b)
	}
	st.prune()
	eq, last := st.equity(b.C), st.cfg.InitialCapital
	if i > 0 {
		last = st.equityCurve[i-1]
		if last > 0 && !math.IsNaN(eq) {
			r := (eq - last) / last
			st.returnSum += r
			st.returnSquares += r * r
			st.returnCount++
		}
	}
	loc := m.env.Loc
	if loc == nil {
		loc = time.UTC
	}
	st.month(b.T, last, loc)
	st.equityCurve[i] = eq
	st.posSizeHist[i] = float64(st.posSide) * st.posQty
	st.closes.see(eq)
}

func (st *strategyState) finalize(bars []market.Bar, env Env, prev *StrategyResult, from int) *StrategyResult {
	last := 0.0
	if n := len(bars); n > 0 {
		last = bars[n-1].C
	}
	capital, eq, sum := st.cfg.InitialCapital, st.equity(last), st.both()
	or0 := func(v float64) float64 {
		if math.IsNaN(v) {
			return 0
		}
		return v
	}
	r := &StrategyResult{
		InitialCapital: capital, Equity: eq, Cash: st.cash, NetProfit: eq - capital, NetProfitPct: (eq - capital) / capital * 100,
		All: sum.stats(capital), Long: st.sides[0].stats(capital), Short: st.sides[1].stats(capital),
		MaxDrawdown: st.closes.down, MaxDrawdownPct: st.closes.downPct, MaxRunup: st.closes.up, MaxRunupPct: st.closes.upPct,
		MaxDrawdownIntrabar: st.down, MaxDrawdownIntrabarPct: st.downPct, MaxRunupIntrabar: st.up, MaxRunupIntrabarPct: st.upPct,
		SharpeRatio: computeSharpe(st.returnCount, st.returnSum, st.returnSquares, env.IntervalMs),
		PosSide:     st.posSide, PosSize: float64(st.posSide) * st.posQty, PosAvgPrice: st.posPrice,
		Trades: st.trades, Signals: st.signals, Fills: st.fills, Rejected: st.rejected,
	}
	a := &r.All
	r.GrossProfit, r.GrossLoss, r.TotalTrades, r.WinningTrades, r.LosingTrades = a.GrossProfit, a.GrossLoss, a.Trades, a.Wins, a.Losses
	r.WinRate, r.ProfitFactor, r.AvgTrade, r.AvgWin, r.AvgLoss = or0(a.WinRate), or0(a.ProfitFactor), or0(a.AvgTrade), or0(a.AvgWin), or0(a.AvgLoss)
	months := st.months
	if st.monthEnd != 0 && st.monthStart > 0 {
		months.add(eq/st.monthStart - 1)
	}
	r.Sharpe, r.Sortino = months.ratios(st.cfg.RiskFreeRate)
	if n, k := len(bars), st.opts.firstTraded(bars); k < n && bars[k].O > 0 {
		grown := last * st.opts.rateAt(bars[n-1].T) / (bars[k].O * st.opts.rateAt(bars[k].T))
		r.BuyHold, r.BuyHoldPct = capital*(grown-1), (grown-1)*100
	}
	if r.Met = st.met; st.cfg.BarMagnifier {
		r.Magnified, r.MagnifierTF = st.magnified, magnifierTF(env)
	}
	if st.posSide != 0 {
		side := &r.Long
		if st.posSide < 0 {
			side = &r.Short
		}
		for _, s := range []*StrategyStats{a, side} {
			s.OpenPnL, s.OpenTrades = st.openProfit(last), st.openLots()
			s.OpenPnLPct = s.OpenPnL / capital * 100
			s.Commission += st.posFee
		}
		for _, l := range st.lots {
			if l.qty == 0 {
				continue
			}
			if r.PosEntryTime == 0 && r.PosEntryID == "" {
				r.PosEntryBar, r.PosEntryTime, r.PosEntryID = l.bar, l.time, l.entryID
			}
			r.Open = append(r.Open, st.openTrade(&l, last))
		}
	}
	// A retained result must keep its published equity history. Share the
	// immutable prefix on append; fork it only if a published value changed.
	if prev != nil && from > 0 && len(prev.EquityCurve) > from && math.Float64bits(prev.EquityCurve[from]) == math.Float64bits(st.equityCurve[from]) {
		r.EquityCurve = append(prev.EquityCurve, st.equityCurve[len(prev.EquityCurve):]...)
	} else {
		r.EquityCurve = slices.Clone(st.equityCurve)
	}
	return r
}

// openTrade is the trade of l as it stands with the price at x.
func (st *strategyState) openTrade(l *lot, x float64) StrategyTrade {
	d, worth := float64(st.posSide), l.price*l.qty*st.point
	best, worst := l.high, l.low
	if d < 0 {
		best, worst = worst, best
	}
	t := StrategyTrade{EntryID: l.entryID, EntryComment: l.comment, Side: st.posSide, Qty: l.qty, EntryBar: l.bar, ExitBar: st.i, EntryTime: l.time, ExitTime: st.time,
		Entry: l.price, Exit: x, Fee: l.fee, PnL: (x-l.price)*d*l.qty*st.point - l.fee,
		RunUp: max((best-l.price)*d*l.qty*st.point, 0), Drawdown: max((l.price-worst)*d*l.qty*st.point, 0)}
	if worth > 0 {
		t.ReturnPct, t.RunUpPct, t.DrawdownPct = t.PnL/worth*100, t.RunUp/worth*100, t.Drawdown/worth*100
	}
	return t
}

// computeSharpe calculates the annualized Sharpe ratio from per-bar equity returns.
func computeSharpe(count int, sum, sumSq float64, intervalMs int64) float64 {
	if count < 2 {
		return 0
	}
	meanR := sum / float64(count)
	variance := (sumSq - float64(count)*meanR*meanR) / float64(count-1)
	if variance <= 1e-24 {
		return 0
	}
	stdR := math.Sqrt(variance)
	barsPerYear := 252.0
	if intervalMs > 0 {
		const yearMs = 365.0 * 24.0 * 3600.0 * 1000.0
		barsPerYear = yearMs / float64(intervalMs)
	}
	return (meanR / stdR) * math.Sqrt(barsPerYear)
}

// DrawdownCurve is by bar how far the equity is under its highest so far, 0
// or less, as an amount and in percent of that.
func (r *StrategyResult) DrawdownCurve() (amount, pct []float64) {
	amount, pct = make([]float64, len(r.EquityCurve)), make([]float64, len(r.EquityCurve))
	peak := r.InitialCapital
	for i, v := range r.EquityCurve {
		peak = max(peak, v)
		if amount[i] = v - peak; peak > 0 {
			pct[i] = amount[i] / peak * 100
		}
	}
	return amount, pct
}

// BuyHoldCurve is by bar what the initial capital would have become, put
// into the symbol at the first bar's open and left there.
func (r *StrategyResult) BuyHoldCurve(bars []market.Bar) []float64 {
	out := make([]float64, len(bars))
	for i, b := range bars {
		out[i] = r.InitialCapital * b.C / bars[0].O
	}
	return out
}
