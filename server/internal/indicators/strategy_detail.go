package indicators

import (
	"context"
	"math"
	"slices"
	"sort"
	"strings"

	"candle/market"
)

// maxStrategyTrades is how many of the newest trades the report of a chart's
// bars lists. The figures are of all of them.
const maxStrategyTrades = 9000

// StrategyDetail is the whole report of a strategy.
type StrategyDetail struct {
	Rev      int64          `json:"rev,omitempty"` // the RunResult's
	Title    string         `json:"title"`
	Symbol   string         `json:"symbol"`
	TF       string         `json:"tf"`
	Session  string         `json:"session,omitempty"`
	Timezone string         `json:"timezone"` // of its days, weeks and months
	Config   StrategyConfig `json:"config"`
	Script   StrategyConfig `json:"script"`
	Range    StrategyRange  `json:"range"`

	All     StrategyFigures `json:"all"`
	Long    StrategyFigures `json:"long"`
	Short   StrategyFigures `json:"short"`
	Account StrategyAccount `json:"account"`
	// Why is, for a figure that is null, the reason: "all.profitFactor":
	// "no_losses".
	Why why `json:"why"`

	Trades      StrategyTrades              `json:"trades"`
	Series      StrategySeries              `json:"series"`
	Swings      []StrategySwing             `json:"swings"`
	Periods     map[string][]StrategyPeriod `json:"periods"`
	MarginCalls []StrategyMarginCall        `json:"marginCalls"`
	Notes       []StrategyNote              `json:"notes"`
}

// StrategyRange is what was tested, by the opens of its bars.
type StrategyRange struct {
	From   int64 `json:"from"`
	To     int64 `json:"to"`
	Bars   int   `json:"bars"`
	Warmup int   `json:"warmup"` // bars before From the script has seen
}

// StrategyTrades are trades by columns, the oldest first; the last Open of
// them have not been closed, and their exit is the present price. Texts are
// places in Names.
type StrategyTrades struct {
	First    int         `json:"first"` // the number of the first one here
	Total    int         `json:"total"` // closed ones there are
	Open     int         `json:"open"`
	Names    []string    `json:"names"`
	Side     []int       `json:"side"`
	EntryT   []int64     `json:"entryT"`
	ExitT    []int64     `json:"exitT"`
	Entry    FloatSeries `json:"entry"`
	Exit     FloatSeries `json:"exit"`
	EntryID  []int       `json:"entryId"`
	EntryMsg []int       `json:"entryMsg"`
	ExitID   []int       `json:"exitId"`
	ExitMsg  []int       `json:"exitMsg"`
	Margin   []int       `json:"margin"` // places of those a margin call closed
	Qty      FloatSeries `json:"qty"`
	Fee      FloatSeries `json:"fee"`
	PnL      FloatSeries `json:"pnl"`
	Pct      FloatSeries `json:"pct"`
	Cum      FloatSeries `json:"cum"`
	CumPct   FloatSeries `json:"cumPct"`
	Up       FloatSeries `json:"up"` // favourable excursion, 0 or more
	UpPct    FloatSeries `json:"upPct"`
	Down     FloatSeries `json:"down"` // adverse excursion, 0 or more
	DownPct  FloatSeries `json:"downPct"`
	Bars     []int       `json:"bars"`
}

// StrategySeries are the curves by bar. Of a long test they are thinned out:
// the lowest and the highest equity of each stretch and its end are kept.
type StrategySeries struct {
	T      []int64     `json:"t"`
	Equity FloatSeries `json:"equity"`
	Hold   FloatSeries `json:"hold"`
	Margin FloatSeries `json:"margin"` // in use, percent of the equity
	Thin   bool        `json:"thin,omitempty"`
}

type StrategyMarginCall struct {
	T     int64  `json:"t"`
	Side  string `json:"side"` // of the position
	Qty   num    `json:"qty"`
	Price num    `json:"price"`
	PnL   num    `json:"pnl"`
}

// maxCurve is how many points of the curves a report has at most.
const maxCurve = 6000

// StrategyDetail runs the strategy of req as Run does, or takes the run that
// is kept, and reports on it. When req.Rev is the present result's, it is nil.
func (e *Engine) StrategyDetail(ctx context.Context, req RunRequest) (*StrategyDetail, *ScriptError, error) {
	res, serr, err := e.Run(ctx, req)
	if serr != nil || err != nil {
		return nil, serr, err
	}
	if res.Strategy == nil {
		return nil, nil, ErrNoStrategy
	}
	if req.Rev != 0 && req.Rev == res.Rev {
		return nil, nil, nil
	}
	d := res.Strategy.src.detail(maxStrategyTrades)
	d.Rev, d.Title, d.Symbol, d.TF, d.Session = res.Rev, res.Title, res.Symbol, res.TF, res.Session
	d.Config, d.Script = res.Strategy.Config, res.Strategy.Script
	return d, nil, nil
}

// round10 keeps ten digits: more would only make the reply longer.
func round10(v float64) float64 {
	if v == 0 || math.IsNaN(v) || math.IsInf(v, 0) {
		return v
	}
	p := math.Pow(10, 9-math.Floor(math.Log10(math.Abs(v))))
	if r := math.Round(v*p) / p; !math.IsNaN(r) && !math.IsInf(r, 0) {
		return r
	}
	return v
}

// tradedFrom is the place of the first bar that opens at from (Unix ms) or
// later.
func tradedFrom(list []market.Bar, from int64) int {
	return sort.Search(len(list), func(i int) bool { return list[i].T >= from })
}

// detail works the report out, with the newest most trades.
func (s *strategySource) detail(most int) *StrategyDetail {
	r, w := s.r, why{}
	first := tradedFrom(s.bars, s.broker.From)
	list := s.bars[first:]
	n := len(list)
	d := &StrategyDetail{
		Timezone: s.loc.String(), Why: w, Swings: []StrategySwing{}, Periods: map[string][]StrategyPeriod{}, MarginCalls: []StrategyMarginCall{},
		Notes: append([]StrategyNote{}, s.notes...),
	}
	d.Range = StrategyRange{Bars: n, Warmup: first}
	capital := r.InitialCapital
	times, equity, hold := make([]int64, n), make([]float64, n), make([]float64, n)
	rates := make([]float64, n)
	for i, k := 0, 0; i < n; i++ {
		times[i], equity[i], rates[i] = list[i].T, r.EquityCurve[first+i], 1
		if have := s.broker.Rates; len(have) > 0 {
			for k+1 < len(have) && have[k+1].T <= times[i] {
				k++
			}
			rates[i] = have[k].V
		}
	}
	if n > 0 {
		d.Range.From, d.Range.To = times[0]/1000, times[n-1]/1000
	}

	// Holding begins with the first trade, at its price.
	at, price := 0, 0.0
	if n > 0 {
		price = list[0].O
	}
	if t := append(slices.Clone(r.Trades[:min(1, len(r.Trades))]), r.Open...); len(t) > 0 {
		at, price = t[0].EntryBar-first, t[0].Entry
	}
	for i := range hold {
		hold[i] = capital
		if i >= at && price > 0 {
			hold[i] = capital * list[i].C * rates[i] / (price * rates[at])
		}
	}

	used := make([]float64, n)
	next, size := 0, 0.0
	for i := range used {
		for ; next < len(r.Fills) && r.Fills[next].Bar <= first+i; next++ {
			size = r.Fills[next].Size
		}
		margin := s.cfg.MarginLong
		if size < 0 {
			margin = s.cfg.MarginShort
		}
		used[i] = size * list[i].C * s.point * rates[i] * margin / 100
	}

	margined := s.cfg.MarginLong > 0 || s.cfg.MarginShort > 0
	d.All = figures(r.All, r.Trades, 0, used, margined, "all.", w)
	d.Long = figures(r.Long, r.Trades, 1, used, s.cfg.MarginLong > 0, "long.", w)
	d.Short = figures(r.Short, r.Trades, -1, used, s.cfg.MarginShort > 0, "short.", w)
	for _, t := range r.Trades {
		if t.MarginCall {
			d.MarginCalls = append(d.MarginCalls, StrategyMarginCall{T: t.ExitTime / 1000, Side: sideName(t.Side), Qty: num(t.Qty), Price: num(t.Exit), PnL: num(t.PnL)})
		}
	}
	d.MarginCalls = d.MarginCalls[max(len(d.MarginCalls)-1000, 0):]

	all := swings(times, equity, capital)
	d.Account = s.account(times, equity, hold, all, float64(d.All.MaxMargin), w)
	d.Swings = append(d.Swings, largestSwings(all, 400)...)
	for _, unit := range periodUnits {
		d.Periods[unit] = periods(unit, times, equity, hold, capital, r.Trades, s.loc)
	}
	d.Series = curves(times, equity, hold, used)
	d.Trades = s.trades(most)
	s.remarks(d, most)
	return d
}

func (s *strategySource) account(times []int64, equity, hold []float64, all []StrategySwing, margin float64, w why) StrategyAccount {
	r, n := s.r, len(times)
	a := StrategyAccount{
		Equity: num(r.Equity), Rejected: r.Rejected,
		MaxDrawdown: num(r.MaxDrawdownIntrabar), MaxDrawdownPct: num(r.MaxDrawdownIntrabarPct), MaxDrawdownClose: num(r.MaxDrawdown), MaxDrawdownClsPct: num(r.MaxDrawdownPct),
		MaxRunup: num(r.MaxRunupIntrabar), MaxRunupPct: num(r.MaxRunupIntrabarPct), MaxRunupClose: num(r.MaxRunup), MaxRunupClsPct: num(r.MaxRunupPct),
		NetToDrawdown: num(over(r.All.NetProfit, r.MaxDrawdownIntrabar)), CAGR: num(math.NaN()),
	}
	sharpe, sortino, basis, periods := ratios(times, equity, r.InitialCapital, s.cfg.RiskFreeRate, s.loc)
	a.Sharpe, a.Sortino, a.RatioBasis, a.RatioPeriods = num(sharpe), num(sortino), basis, periods
	if n > 0 {
		held := hold[n-1] - r.InitialCapital
		a.BuyHold, a.BuyHoldPct = num(held), num(held/r.InitialCapital*100)
		a.Outperformance = num(r.All.NetProfit - held)
		years := float64(times[n-1]+s.interval-times[0]) / (365.25 * 86_400_000)
		if years >= 1.0/52 && r.Equity > 0 {
			a.CAGR = num((math.Pow(r.Equity/r.InitialCapital, 1/years) - 1) * 100)
		}
	}
	a.AvgDrawdown, a.AvgDrawdownPct, a.AvgDrawdownDays = averageSwing(all, false)
	a.AvgRunup, a.AvgRunupPct, a.AvgRunupDays = averageSwing(all, true)
	size := r.MaxDrawdownIntrabar + margin
	a.AccountSize, a.ReturnOnAccount = num(size), num(over(100*r.All.NetProfit, size))

	short := "short_history"
	if periods >= 2 {
		short = "no_change"
	}
	w.put("account.sharpe", a.Sharpe, short)
	if short == "no_change" {
		short = "no_losing_period"
	}
	w.put("account.sortino", a.Sortino, short)
	short = "short_history"
	if r.Equity <= 0 {
		short = "ruined"
	}
	w.put("account.cagr", a.CAGR, short)
	for k, v := range map[string]num{"netToDrawdown": a.NetToDrawdown, "avgDrawdown": a.AvgDrawdown, "avgDrawdownPct": a.AvgDrawdownPct, "avgDrawdownDays": a.AvgDrawdownDays} {
		w.put("account."+k, v, "no_drawdown")
	}
	for k, v := range map[string]num{"avgRunup": a.AvgRunup, "avgRunupPct": a.AvgRunupPct, "avgRunupDays": a.AvgRunupDays} {
		w.put("account."+k, v, "no_runup")
	}
	w.put("account.returnOnAccount", a.ReturnOnAccount, "no_trades")
	return a
}

// largestSwings are the largest n, in their order.
func largestSwings(all []StrategySwing, n int) []StrategySwing {
	if len(all) <= n {
		return all
	}
	sizes := make([]float64, len(all))
	for i, s := range all {
		sizes[i] = -float64(s.Amount)
	}
	slices.Sort(sizes)
	out := make([]StrategySwing, 0, n)
	for _, s := range all {
		if -float64(s.Amount) <= sizes[n-1] && len(out) < n {
			out = append(out, s)
		}
	}
	return out
}

func curves(times []int64, equity, hold, used []float64) StrategySeries {
	n := len(times)
	c := StrategySeries{T: []int64{}, Equity: FloatSeries{}, Hold: FloatSeries{}, Margin: FloatSeries{}, Thin: n > maxCurve}
	add := func(i int) {
		c.T = append(c.T, times[i]/1000)
		c.Equity = append(c.Equity, round10(equity[i]))
		c.Hold = append(c.Hold, round10(hold[i]))
		c.Margin = append(c.Margin, round10(over(100*math.Abs(used[i]), equity[i])))
	}
	if !c.Thin {
		for i := range times {
			add(i)
		}
		return c
	}
	step := (n + maxCurve/3 - 1) / (maxCurve / 3)
	for from := 0; from < n; from += step {
		end := min(from+step, n) - 1
		low, high := from, from
		for i := from; i <= end; i++ {
			if equity[i] < equity[low] {
				low = i
			}
			if equity[i] > equity[high] {
				high = i
			}
		}
		keep := []int{low, high, end}
		slices.Sort(keep)
		for _, i := range slices.Compact(keep) {
			add(i)
		}
	}
	return c
}

func (s *strategySource) trades(most int) StrategyTrades {
	closed := s.r.Trades[max(len(s.r.Trades)-most, 0):]
	out := StrategyTrades{First: len(s.r.Trades) - len(closed) + 1, Total: len(s.r.Trades), Open: len(s.r.Open), Names: []string{""}, Margin: []int{}}
	names := map[string]int{"": 0}
	texts := room(maxShownTexts)
	name := func(text string) int {
		text = strings.ToValidUTF8(text[:min(len(text), maxShownText)], "")
		i, ok := names[text]
		if !ok {
			i = len(out.Names)
			names[text] = i
			texts.cut(&text)
			out.Names = append(out.Names, text)
		}
		return i
	}
	n := len(closed) + len(s.r.Open)
	for _, ints := range []*[]int{&out.Side, &out.EntryID, &out.EntryMsg, &out.ExitID, &out.ExitMsg, &out.Bars} {
		*ints = make([]int, 0, n)
	}
	out.EntryT, out.ExitT = make([]int64, 0, n), make([]int64, 0, n)
	for _, f := range []*FloatSeries{&out.Entry, &out.Exit, &out.Qty, &out.Fee, &out.PnL, &out.Pct, &out.Cum, &out.CumPct, &out.Up, &out.UpPct, &out.Down, &out.DownPct} {
		*f = make(FloatSeries, 0, n)
	}
	cum := 0.0
	if k := len(s.r.Trades); k > 0 {
		cum = s.r.Trades[k-1].CumPnL
	}
	for i := range n {
		open := i >= len(closed)
		var t = s.r.Open
		k := i - len(closed)
		if !open {
			t, k = closed, i
		}
		x := t[k]
		if open {
			cum += x.PnL
			x.CumPnL, x.CumPct = cum, cum/s.r.InitialCapital*100
		} else if x.MarginCall {
			out.Margin = append(out.Margin, i)
		}
		out.Side = append(out.Side, x.Side)
		out.EntryT, out.ExitT = append(out.EntryT, x.EntryTime/1000), append(out.ExitT, x.ExitTime/1000)
		out.EntryID, out.EntryMsg = append(out.EntryID, name(x.EntryID)), append(out.EntryMsg, name(x.EntryComment))
		out.ExitID, out.ExitMsg = append(out.ExitID, name(x.ExitOrder)), append(out.ExitMsg, name(x.ExitComment))
		out.Bars = append(out.Bars, x.ExitBar-x.EntryBar)
		for _, c := range []struct {
			to *FloatSeries
			v  float64
		}{{&out.Entry, x.Entry}, {&out.Exit, x.Exit}, {&out.Qty, x.Qty}, {&out.Fee, x.Fee}, {&out.PnL, x.PnL}, {&out.Pct, x.ReturnPct}, {&out.Cum, x.CumPnL}, {&out.CumPct, x.CumPct},
			{&out.Up, x.RunUp}, {&out.UpPct, x.RunUpPct}, {&out.Down, x.Drawdown}, {&out.DownPct, x.DrawdownPct}} {
			*c.to = append(*c.to, round10(c.v))
		}
	}
	return out
}

// remarks are what a reader of the report has to know.
func (s *strategySource) remarks(d *StrategyDetail, most int) {
	note := func(code string, vars map[string]any) {
		d.Notes = append(d.Notes, StrategyNote{Code: code, Vars: vars})
	}
	r := s.r
	if s.cfg.BarMagnifier && r.Met > 0 && r.Magnified < r.Met {
		code := "magnifier_part"
		if r.Magnified == 0 {
			code = "magnifier_none"
		}
		note(code, map[string]any{"n": r.Magnified, "of": r.Met, "tf": r.MagnifierTF})
	} else if s.cfg.BarMagnifier && r.Met > 0 {
		note("magnifier_all", map[string]any{"of": r.Met, "tf": r.MagnifierTF})
	}
	if r.Rejected > 0 {
		note("rejected", map[string]any{"n": r.Rejected})
	}
	if n := len(d.MarginCalls); n > 0 {
		note("margin_calls", map[string]any{"n": d.All.MarginCalls})
	}
	switch n := r.All.Trades; {
	case n == 0 && len(r.Open) == 0:
		note("no_trades", nil)
	case n > most:
		note("trades_cut", map[string]any{"n": most, "of": n})
	case n < 30:
		note("few_trades", map[string]any{"n": n})
	}
	if r.Equity <= 0 {
		note("ruined", nil)
	}
}
