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
	if v > 0 {
		e.upPct = max(e.upPct, (v-e.trough)/v*100)
	}
}

// farthest is how far a strategy has been down and up along the price's path. It
// goes by what is settled: down is from the most the capital with all closed
// trades has been to the least the account was worth after it, up from the
// least it was worth at an entry to the most. Profit that was never taken does
// not raise the peak. The percentages are of the higher end.
type farthest struct {
	peak, trough  float64
	down, downPct float64
	up, upPct     float64
}

// see takes down where the account stands: settled, with the fees of open
// entries, and what the position is ahead or behind.
func (r *farthest) see(settled, open float64) {
	if math.IsNaN(settled + open) {
		return
	}
	r.peak = max(r.peak, settled)
	down, top := r.peak-settled-min(open, 0), settled+max(open, 0)
	r.down, r.up = max(r.down, down), max(r.up, top-r.trough)
	if r.peak > 0 {
		r.downPct = max(r.downPct, down/r.peak*100)
	}
	if top > 0 && top > r.trough {
		r.upPct = max(r.upPct, (top-r.trough)/top*100)
	}
}

// tally is what a run adds up as it goes, so that a new tick costs no more
// than its bar.
type tally struct {
	farthest
	closes   extent // from bar's close to bar's close
	sides    [2]sideTally
	closed   float64 // by the last leave
	rejected int

	returnSum, returnSquares float64 // of bars
	returnCount              int
	months                   monthly
}

func (t *tally) begin(capital, riskFree float64) {
	t.farthest = farthest{peak: capital, trough: math.Inf(1)}
	t.closes = extent{peak: capital, trough: capital}
	t.months = monthly{equity: capital, safe: riskFree / 100 / 12}
}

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
	t.months.exit(tr.ExitTime, tr.PnL)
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

// monthly adds up the returns of months for the two ratios of them:
//
//	Sharpe  = (mean(x) − rf) / sd,  sd = sqrt(Σ(x − mean(x))² / n)
//	Sortino = (mean(x) − rf) / dd,  dd = sqrt(Σ min(x − rf, 0)² / n)
//
// x is what the trades closed in a month made, over the capital with all that
// was closed before it; what a position still open is ahead or behind counts
// to the month of the last bar. The months, of UTC, go from that of the first
// entry, or the one after it when nothing was closed in it, to the last of
// these; one without a trade counts as 0. rf is the risk-free rate of a month:
// strategy()'s risk_free_rate, 2 % a year when not given, over 12. Neither
// ratio is made yearly. With fewer than two months, or nothing to divide by,
// they are NaN.
type monthly struct {
	safe           float64 // rf
	entered, begun bool    // by the first entry, by the first exit
	at             int     // the month going on
	equity, profit float64 // as it began, and what was closed in it
	n              int
	sum            float64
	squares, short float64
}

func monthOf(t int64) int {
	d := time.UnixMilli(t).UTC()
	return d.Year()*12 + int(d.Month())
}

func (r *monthly) entry(t int64) {
	if !r.entered {
		r.entered, r.at = true, monthOf(t)
	}
}

func (r *monthly) exit(t int64, pnl float64) {
	m := monthOf(t)
	if !r.begun && m > r.at {
		r.at++
	}
	r.begun = true
	r.until(m)
	r.profit += pnl
}

// until closes the months before m.
func (r *monthly) until(m int) {
	for ; r.at < m; r.at++ {
		r.add()
	}
}

func (r *monthly) add() {
	x := r.profit / r.equity
	if r.equity <= 0 {
		x = nan
	}
	r.n++
	r.sum += x
	r.squares += x * x
	r.short += min(x-r.safe, 0) * min(x-r.safe, 0)
	r.equity, r.profit = r.equity+r.profit, 0
}

func (r monthly) ratios() (sharpe, sortino float64, n int) {
	if !r.begun {
		return nan, nan, 0
	}
	if r.add(); r.n < 2 {
		return nan, nan, r.n
	}
	k := float64(r.n)
	mean := r.sum / k
	sd, dd := math.Sqrt(max(r.squares/k-mean*mean, 0)), math.Sqrt(r.short/k)
	if sharpe, sortino = nan, nan; sd > 1e-12 {
		sharpe = (mean - r.safe) / sd
	}
	if dd > 1e-12 {
		sortino = (mean - r.safe) / dd
	}
	return sharpe, sortino, r.n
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
	if st.posSide != 0 && months.begun {
		months.until(monthOf(bars[len(bars)-1].T))
		months.profit += st.ahead(last)
	}
	r.Sharpe, r.Sortino, r.Months = months.ratios()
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
	d := float64(st.posSide)
	t := StrategyTrade{EntryID: l.entryID, EntryComment: l.comment, Side: st.posSide, Qty: l.qty, EntryBar: l.bar, ExitBar: st.i, EntryTime: l.time, ExitTime: st.time,
		Entry: l.price, Exit: x, Fee: l.fee, PnL: (x-l.price)*d*l.qty*st.point - l.fee}
	t.excursions(l, l.fee, st.point)
	return t
}

// excursions sets how far the trade t of l was ahead and behind at most, the
// fee of its entry counted in, and its percentages: of what the entry cost
// with this fee.
func (t *StrategyTrade) excursions(l *lot, fee, point float64) {
	best, worst := l.high, l.low
	if t.Side < 0 {
		best, worst = worst, best
	}
	size := float64(t.Side) * t.Qty * point
	t.RunUp, t.Drawdown = max((best-l.price)*size-fee, 0), max((l.price-worst)*size+fee, 0)
	if cost := l.price*t.Qty*point + fee; cost > 0 {
		t.ReturnPct, t.RunUpPct, t.DrawdownPct = t.PnL/cost*100, t.RunUp/cost*100, t.Drawdown/cost*100
	}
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
