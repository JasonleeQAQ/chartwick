package paper

import "math"

// Stats sums up closed trades.
type Stats struct {
	Trades       int     `json:"trades"`
	Wins         int     `json:"wins"`
	Losses       int     `json:"losses"`
	WinRate      float64 `json:"winRate"` // percent
	Net          float64 `json:"net"`
	GrossProfit  float64 `json:"grossProfit"`
	GrossLoss    float64 `json:"grossLoss"`    // above 0
	ProfitFactor float64 `json:"profitFactor"` // 0 without a loss
	Average      float64 `json:"average"`
	AverageWin   float64 `json:"averageWin"`
	AverageLoss  float64 `json:"averageLoss"`
	LargestWin   float64 `json:"largestWin"`
	LargestLoss  float64 `json:"largestLoss"`
	WinStreak    int     `json:"winStreak"`
	LossStreak   int     `json:"lossStreak"`
	Held         float64 `json:"held"` // average, seconds
	Fees         float64 `json:"fees"`
}

// Report is what the statistics tab shows.
type Report struct {
	All        Stats   `json:"all"`
	Long       Stats   `json:"long"`
	Short      Stats   `json:"short"`
	MaxDD      float64 `json:"maxDD"`
	MaxDDPct   float64 `json:"maxDDPct"`
	Sharpe     float64 `json:"sharpe"`  // of daily returns, a year; 0 when there are too few
	Sortino    float64 `json:"sortino"` // the same against losing days only
	ReturnPct  float64 `json:"returnPct"`
	Commission float64 `json:"commission"`
}

func statsOf(trades []Trade, side string) Stats {
	var s Stats
	win, loss := 0, 0
	for _, t := range trades {
		if side != "" && t.Side != side {
			continue
		}
		s.Trades++
		s.Net += t.PnL
		s.Fees += t.Fee
		s.Held += float64(t.ExitTime - t.EntryTime)
		switch {
		case t.PnL > 0:
			s.Wins++
			s.GrossProfit += t.PnL
			s.LargestWin = max(s.LargestWin, t.PnL)
			win, loss = win+1, 0
		case t.PnL < 0:
			s.Losses++
			s.GrossLoss -= t.PnL
			s.LargestLoss = max(s.LargestLoss, -t.PnL)
			win, loss = 0, loss+1
		}
		s.WinStreak, s.LossStreak = max(s.WinStreak, win), max(s.LossStreak, loss)
	}
	per := func(sum float64, n int) float64 {
		if n == 0 {
			return 0
		}
		return sum / float64(n)
	}
	s.WinRate = per(float64(s.Wins)*100, s.Trades)
	s.Average, s.Held = per(s.Net, s.Trades), per(s.Held, s.Trades)
	s.AverageWin, s.AverageLoss = per(s.GrossProfit, s.Wins), per(s.GrossLoss, s.Losses)
	if s.GrossLoss > 0 {
		s.ProfitFactor = s.GrossProfit / s.GrossLoss
	}
	return s
}

func (a *Account) report() Report {
	r := Report{All: statsOf(a.Trades, ""), Long: statsOf(a.Trades, "long"), Short: statsOf(a.Trades, "short"),
		MaxDD: a.MaxDD, MaxDDPct: a.MaxDDPct, Commission: a.Fees}
	if a.Start > 0 {
		e, _ := a.totals()
		r.ReturnPct = (e - a.Start) / a.Start * 100
	}
	r.Sharpe, r.Sortino = ratios(a.Equity)
	return r
}

// ratios are those of the returns from day to day, over 252 days.
func ratios(curve []EquityPoint) (sharpe, sortino float64) {
	var days []float64
	last := int64(-1)
	for _, p := range curve {
		if d := p.T / 86_400; d != last {
			days, last = append(days, p.Equity), d
		} else {
			days[len(days)-1] = p.Equity
		}
	}
	if len(days) < 6 {
		return 0, 0
	}
	var sum, sq, down float64
	n := float64(len(days) - 1)
	ret := make([]float64, 0, len(days))
	for i := 1; i < len(days); i++ {
		if days[i-1] <= 0 {
			return 0, 0
		}
		x := days[i]/days[i-1] - 1
		ret = append(ret, x)
		sum += x
	}
	mean := sum / n
	for _, x := range ret {
		sq += (x - mean) * (x - mean)
		down += min(x, 0) * min(x, 0)
	}
	if dev := math.Sqrt(sq / n); dev > 0 {
		sharpe = mean / dev * math.Sqrt(252)
	}
	if dev := math.Sqrt(down / n); dev > 0 {
		sortino = mean / dev * math.Sqrt(252)
	}
	return sharpe, sortino
}
