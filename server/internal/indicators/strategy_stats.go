package indicators

import (
	"math"
	"slices"
	"time"

	"candle/pine"
)

// The figures of a strategy beyond those the engine keeps. What each one means
// and where its definition comes from is in docs/STRATEGY.md.

// StrategyFigures are those of the closed trades of a side, or of both.
// Amounts are in the account's currency and after commission.
type StrategyFigures struct {
	NetProfit         num `json:"netProfit"`
	NetProfitPct      num `json:"netProfitPct"`
	GrossProfit       num `json:"grossProfit"`
	GrossProfitPct    num `json:"grossProfitPct"`
	GrossLoss         num `json:"grossLoss"` // above 0
	GrossLossPct      num `json:"grossLossPct"`
	ProfitFactor      num `json:"profitFactor"`
	Commission        num `json:"commission"`
	OpenPnL           num `json:"openPnl"`
	OpenPnLPct        num `json:"openPnlPct"`
	Trades            int `json:"trades"`
	OpenTrades        int `json:"openTrades"`
	Wins              int `json:"wins"`
	Losses            int `json:"losses"`
	Even              int `json:"even"`
	WinRate           num `json:"winRate"`
	AvgTrade          num `json:"avgTrade"` // also the expected payoff
	AvgTradePct       num `json:"avgTradePct"`
	AvgWin            num `json:"avgWin"`
	AvgWinPct         num `json:"avgWinPct"`
	AvgLoss           num `json:"avgLoss"` // below 0
	AvgLossPct        num `json:"avgLossPct"`
	WinLossRatio      num `json:"winLossRatio"`
	LargestWin        num `json:"largestWin"`
	LargestWinPct     num `json:"largestWinPct"`
	LargestWinShare   num `json:"largestWinShare"` // percent of the gross profit
	LargestLoss       num `json:"largestLoss"`     // below 0
	LargestLossPct    num `json:"largestLossPct"`
	LargestLossShare  num `json:"largestLossShare"`
	NetToLargestLoss  num `json:"netToLargestLoss"` // percent
	Outliers          int `json:"outliers"`
	OutliersPnL       num `json:"outliersPnl"`
	AvgBars           num `json:"avgBars"`
	AvgBarsWin        num `json:"avgBarsWin"`
	AvgBarsLoss       num `json:"avgBarsLoss"`
	WinStreak         int `json:"winStreak"`
	LossStreak        int `json:"lossStreak"`
	MaxContracts      num `json:"maxContracts"`
	AvgMargin         num `json:"avgMargin"`
	MaxMargin         num `json:"maxMargin"`
	MarginEfficiency  num `json:"marginEfficiency"`
	MarginCalls       int `json:"marginCalls"`
	MarginCallQty     num `json:"marginCallQty"`
	MarginCallLargest num `json:"marginCallLargest"`
}

// StrategyAccount are the figures of the account as a whole, with the open
// position.
type StrategyAccount struct {
	Equity            num    `json:"equity"`
	BuyHold           num    `json:"buyHold"`
	BuyHoldPct        num    `json:"buyHoldPct"`
	Outperformance    num    `json:"outperformance"`
	Sharpe            num    `json:"sharpe"`
	Sortino           num    `json:"sortino"`
	RatioBasis        string `json:"ratioBasis"` // month, day
	RatioPeriods      int    `json:"ratioPeriods"`
	MaxDrawdown       num    `json:"maxDrawdown"` // inside the bars
	MaxDrawdownPct    num    `json:"maxDrawdownPct"`
	MaxDrawdownClose  num    `json:"maxDrawdownClose"` // from close to close
	MaxDrawdownClsPct num    `json:"maxDrawdownClosePct"`
	MaxRunup          num    `json:"maxRunup"`
	MaxRunupPct       num    `json:"maxRunupPct"`
	MaxRunupClose     num    `json:"maxRunupClose"`
	MaxRunupClsPct    num    `json:"maxRunupClosePct"`
	AvgDrawdown       num    `json:"avgDrawdown"`
	AvgDrawdownPct    num    `json:"avgDrawdownPct"`
	AvgDrawdownDays   num    `json:"avgDrawdownDays"`
	AvgRunup          num    `json:"avgRunup"`
	AvgRunupPct       num    `json:"avgRunupPct"`
	AvgRunupDays      num    `json:"avgRunupDays"`
	NetToDrawdown     num    `json:"netToDrawdown"`
	CAGR              num    `json:"cagr"`
	AccountSize       num    `json:"accountSize"`
	ReturnOnAccount   num    `json:"returnOnAccount"`
	Rejected          int    `json:"rejected"`
}

// why holds the reasons for the figures that are null, by their names.
type why map[string]string

func (w why) put(name string, v num, reason string) {
	if f := float64(v); math.IsNaN(f) || math.IsInf(f, 0) {
		w[name] = reason
	}
}

func over(a, b float64) float64 {
	if b == 0 {
		return math.NaN()
	}
	return a / b
}

// outlierSpan is how many standard deviations from the mean return make a
// trade an outlier.
const outlierSpan = 3

// figures completes s with what the trades of side (0 for both) tell.
func figures(s pine.StrategyStats, trades []pine.StrategyTrade, side int, used []float64, margined bool, name string, w why) StrategyFigures {
	f := StrategyFigures{
		NetProfit: num(s.NetProfit), NetProfitPct: num(s.NetProfitPct), GrossProfit: num(s.GrossProfit), GrossProfitPct: num(s.GrossProfitPct),
		GrossLoss: num(s.GrossLoss), GrossLossPct: num(s.GrossLossPct), ProfitFactor: num(s.ProfitFactor), Commission: num(s.Commission),
		OpenPnL: num(s.OpenPnL), OpenPnLPct: num(s.OpenPnLPct), Trades: s.Trades, OpenTrades: s.OpenTrades, Wins: s.Wins, Losses: s.Losses, Even: s.Even,
		WinRate: num(s.WinRate), AvgTrade: num(s.AvgTrade), AvgTradePct: num(s.AvgTradePct), AvgWin: num(s.AvgWin), AvgWinPct: num(s.AvgWinPct),
		AvgLoss: num(s.AvgLoss), AvgLossPct: num(s.AvgLossPct), WinLossRatio: num(s.WinLossRatio),
		LargestWin: num(s.LargestWin), LargestWinPct: num(s.LargestWinPct), LargestWinShare: num(over(100*s.LargestWin, s.GrossProfit)),
		LargestLoss: num(s.LargestLoss), LargestLossPct: num(s.LargestLossPct), LargestLossShare: num(over(-100*s.LargestLoss, s.GrossLoss)),
		NetToLargestLoss: num(over(100*s.NetProfit, -s.LargestLoss)),
		AvgBars:          num(s.AvgBars), AvgBarsWin: num(s.AvgBarsWin), AvgBarsLoss: num(s.AvgBarsLoss), MaxContracts: num(s.MaxContracts), MarginCalls: s.MarginCalls,
	}
	mine := func(yield func(t *pine.StrategyTrade) bool) {
		for i := range trades {
			if t := &trades[i]; (side == 0 || t.Side == side) && !yield(t) {
				return
			}
		}
	}
	n, sum := 0.0, 0.0
	wins, losses := 0, 0
	var calls, largest float64
	for t := range mine {
		n++
		sum += t.ReturnPct
		if wins++; t.PnL <= 0 {
			wins = 0
		}
		if losses++; t.PnL >= 0 {
			losses = 0
		}
		f.WinStreak, f.LossStreak = max(f.WinStreak, wins), max(f.LossStreak, losses)
		if t.MarginCall {
			calls, largest = calls+t.Qty, max(largest, t.Qty)
		}
	}
	f.MarginCallQty, f.MarginCallLargest = num(calls), num(largest)
	if n > 1 {
		mean, squares, pnl := sum/n, 0.0, 0.0
		for t := range mine {
			squares += (t.ReturnPct - mean) * (t.ReturnPct - mean)
		}
		sd := math.Sqrt(squares / n)
		for t := range mine {
			if math.Abs(t.ReturnPct-mean) > outlierSpan*sd && sd > 1e-12 {
				f.Outliers++
				pnl += t.PnL
			}
		}
		f.OutliersPnL = num(pnl)
	}
	total, most, bars := 0.0, 0.0, float64(len(used))
	for _, v := range used { // above 0 for long positions, below for short ones
		if side == 0 || float64(side)*v > 0 {
			total += math.Abs(v)
			most = max(most, math.Abs(v))
		}
	}
	f.AvgMargin, f.MaxMargin = num(over(total, bars)), num(most)
	f.MarginEfficiency = num(over(s.NetProfit, total/max(bars, 1)))

	none := "no_trades"
	if s.Trades > 0 {
		none = "no_losses"
	}
	for k, v := range map[string]num{"winRate": f.WinRate, "avgTrade": f.AvgTrade, "avgTradePct": f.AvgTradePct, "avgBars": f.AvgBars} {
		w.put(name+k, v, "no_trades")
	}
	for k, v := range map[string]num{"profitFactor": f.ProfitFactor, "avgLoss": f.AvgLoss, "avgLossPct": f.AvgLossPct, "avgBarsLoss": f.AvgBarsLoss,
		"largestLossShare": f.LargestLossShare, "netToLargestLoss": f.NetToLargestLoss} {
		w.put(name+k, v, none)
	}
	if none == "no_losses" {
		none = "no_wins"
	}
	for k, v := range map[string]num{"avgWin": f.AvgWin, "avgWinPct": f.AvgWinPct, "avgBarsWin": f.AvgBarsWin, "largestWinShare": f.LargestWinShare} {
		w.put(name+k, v, none)
	}
	if s.Losses == 0 && s.Trades > 0 {
		none = "no_losses"
	}
	w.put(name+"winLossRatio", f.WinLossRatio, none)
	if !margined {
		none = "no_margin"
	}
	w.put(name+"marginEfficiency", f.MarginEfficiency, none)
	return f
}

// ratios are the Sharpe and the Sortino ratio of r and how many returns they
// are of: those of months, which the engine works out of the trades. A test of
// less than 60 days that has not two of them gets those of days:
//
//	Sharpe  = (mean(x) − rf) / sqrt(Σ(x − mean(x))² / n)
//	Sortino = (mean(x) − rf) / sqrt(Σ min(x − rf, 0)² / n)
//
// x is then the equity at the end of a day over that at its start, less 1, and
// rf the yearly rate for the length of a day. Neither is made yearly.
func ratios(r *pine.StrategyResult, times []int64, equity []float64, yearlyPct float64, loc *time.Location) (sharpe, sortino float64, basis string, n int) {
	if len(times) == 0 {
		return math.NaN(), math.NaN(), "month", 0
	}
	span := float64(times[len(times)-1]-times[0]) / 86_400_000
	if r.Months >= 2 || span >= 60 {
		return r.Sharpe, r.Sortino, "month", r.Months
	}
	var x []float64
	start, last, at := r.InitialCapital, r.InitialCapital, int64(math.MinInt64)
	for i, t := range times {
		if p := periodStart("day", t, loc); p != at {
			if at != math.MinInt64 {
				x, start = append(x, last/start-1), last
			}
			at = p
		}
		last = equity[i]
	}
	x = append(x, last/start-1)
	sharpe, sortino, basis, n = math.NaN(), math.NaN(), "day", len(x)
	if n < 2 {
		return sharpe, sortino, basis, n
	}
	rf := yearlyPct / 100 / 365 * max(span/float64(n), 1)
	mean := 0.0
	for _, v := range x {
		mean += v / float64(n)
	}
	both, down := 0.0, 0.0
	for _, v := range x {
		both += (v - mean) * (v - mean)
		down += min(v-rf, 0) * min(v-rf, 0)
	}
	if sd := math.Sqrt(both / float64(n)); sd > 1e-12 {
		sharpe = (mean - rf) / sd
		if dd := math.Sqrt(down / float64(n)); dd > 1e-12 {
			sortino = (mean - rf) / dd
		}
	}
	return sharpe, sortino, basis, n
}

// periodStart is when the day, week, month, quarter or year holding t (Unix
// ms) begins in loc.
func periodStart(unit string, t int64, loc *time.Location) int64 {
	d := time.UnixMilli(t).In(loc)
	y, m, day := d.Date()
	switch unit {
	case "week":
		day -= (int(d.Weekday()) + 6) % 7
	case "month":
		day = 1
	case "quarter":
		m, day = m-(m-1)%3, 1
	case "year":
		m, day = 1, 1
	}
	return time.Date(y, m, day, 0, 0, 0, 0, loc).UnixMilli()
}

// StrategySwing is a stretch of the equity: a fall from a high to the lowest
// point before the next high, or a rise from there to the next high.
type StrategySwing struct {
	Up     bool  `json:"up,omitempty"`
	From   int64 `json:"from"`
	To     int64 `json:"to"`
	Amount num   `json:"amount"` // above 0
	Pct    num   `json:"pct"`    // of the equity it began with
	days   float64
}

// swings takes the equity apart into falls and rises, one after the other.
// The days of a fall are those until the high before it was reached again.
func swings(times []int64, equity []float64, capital float64) []StrategySwing {
	if len(times) == 0 {
		return nil
	}
	const day = 86_400_000.0
	var out []StrategySwing
	add := func(up bool, a, b int, from, to, days float64) {
		out = append(out, StrategySwing{Up: up, From: times[a] / 1000, To: times[b] / 1000, Amount: num(math.Abs(to - from)), Pct: num(over(100*math.Abs(to-from), from)), days: days})
	}
	base, baseAt := capital, 0 // where the rise began
	peak, peakAt := capital, 0
	low, lowAt := capital, 0 // since the peak
	fell := func(end int) {
		if peak > base {
			add(true, baseAt, peakAt, base, peak, float64(times[peakAt]-times[baseAt])/day)
		}
		add(false, peakAt, lowAt, peak, low, float64(times[end]-times[peakAt])/day)
		base, baseAt = low, lowAt
	}
	for i, v := range equity {
		switch {
		case v >= peak:
			if low < peak {
				fell(i)
			}
			if v > peak || low < peak {
				peakAt = i
			}
			peak, low = v, v
		case v < low:
			low, lowAt = v, i
		}
	}
	end := len(times) - 1
	if low < peak {
		fell(end)
		if last := equity[end]; last > low {
			add(true, lowAt, end, low, last, float64(times[end]-times[lowAt])/day)
		}
	} else if peak > base {
		add(true, baseAt, peakAt, base, peak, float64(times[peakAt]-times[baseAt])/day)
	}
	return out
}

func averageSwing(list []StrategySwing, up bool) (amount, pct, days num) {
	n, a, p, d := 0.0, 0.0, 0.0, 0.0
	for _, s := range list {
		if s.Up == up {
			n, a, p, d = n+1, a+float64(s.Amount), p+float64(s.Pct), d+s.days
		}
	}
	return num(over(a, n)), num(over(p, n)), num(over(d, n))
}

// StrategyPeriod is a day, a week and so on: what was earned by the trades
// closed in it, what holding would have earned, and how far the equity was
// above and below where it began.
type StrategyPeriod struct {
	T      int64 `json:"t"`
	PnL    num   `json:"pnl"`
	Trades int   `json:"trades"`
	Hold   num   `json:"hold"`
	Up     num   `json:"up"`
	Down   num   `json:"down"`
}

// maxPeriods is how many of the newest of a unit a report has.
const maxPeriods = 1500

var periodUnits = []string{"day", "week", "month", "quarter", "year"}

func periods(unit string, times []int64, equity, hold []float64, capital float64, trades []pine.StrategyTrade, loc *time.Location) []StrategyPeriod {
	var out []StrategyPeriod
	start, held, next := capital, capital, 0
	for i, t := range times {
		p := periodStart(unit, t, loc)
		if n := len(out); n == 0 || out[n-1].T != p/1000 {
			if n > 0 {
				start, held = equity[i-1], hold[i-1]
			}
			out = append(out, StrategyPeriod{T: p / 1000})
		}
		r := &out[len(out)-1]
		r.Hold = num(hold[i] - held)
		r.Up, r.Down = max(r.Up, num(equity[i]-start)), min(r.Down, num(equity[i]-start))
		for ; next < len(trades) && trades[next].ExitTime <= t; next++ {
			r.PnL += num(trades[next].PnL)
			r.Trades++
		}
	}
	return slices.Clone(out[max(len(out)-maxPeriods, 0):])
}
