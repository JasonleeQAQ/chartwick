package indicators

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"runtime"
	"runtime/debug"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"candle/market"
	"candle/pine"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

func near(t *testing.T, name string, got num, want float64) {
	t.Helper()
	if g := float64(got); math.IsNaN(want) != math.IsNaN(g) || math.Abs(g-want) > 1e-9*max(1, math.Abs(want)) {
		t.Errorf("%s = %v, want %v", name, g, want)
	}
}

// handMade are four trades worked out by hand: +100, −50, 0 and −150 on
// entries of 1,000.
func handMade() []pine.StrategyTrade {
	out := []pine.StrategyTrade{}
	cum := 0.0
	for i, pnl := range []float64{100, -50, 0, -150} {
		cum += pnl
		side := 1
		if i == 3 {
			side = -1
		}
		out = append(out, pine.StrategyTrade{ID: i + 1, Side: side, Qty: 10, PnL: pnl, ReturnPct: pnl / 10, CumPnL: cum, MarginCall: i == 3, ExitTime: int64(i) * 86_400_000})
	}
	return out
}

func TestFiguresOfHandMadeTrades(t *testing.T) {
	s := pine.StrategyStats{
		NetProfit: -100, GrossProfit: 100, GrossLoss: 200, ProfitFactor: 0.5, Trades: 4, Wins: 1, Losses: 2, Even: 1, WinRate: 25,
		LargestWin: 100, LargestLoss: -150, MarginCalls: 1,
	}
	w := why{}
	f := figures(s, handMade(), 0, []float64{0, 500, -1000, 0}, true, "all.", w)
	near(t, "largest win share", f.LargestWinShare, 100)
	near(t, "largest loss share", f.LargestLossShare, 75)
	near(t, "net to largest loss", f.NetToLargestLoss, -100.0/150*100)
	near(t, "average margin", f.AvgMargin, 375)
	near(t, "most margin", f.MaxMargin, 1000)
	near(t, "margin efficiency", f.MarginEfficiency, -100.0/375)
	near(t, "margin call quantity", f.MarginCallQty, 10)
	if f.WinStreak != 1 || f.LossStreak != 1 || f.Outliers != 0 {
		t.Errorf("streaks %d %d, outliers %d", f.WinStreak, f.LossStreak, f.Outliers)
	}
	if len(w) != 0 {
		t.Errorf("reasons for figures there are: %v", w)
	}
	short := figures(pine.StrategyStats{Trades: 1, Losses: 1, GrossLoss: 150, LargestLoss: -150, NetProfit: -150, AvgWin: math.NaN(), WinLossRatio: math.NaN()},
		handMade(), -1, []float64{0, 500, -1000, 0}, true, "short.", w)
	near(t, "short margin", short.MaxMargin, 1000)
	near(t, "short average margin", short.AvgMargin, 250)
	if w["short.avgWin"] != "no_wins" || w["short.winLossRatio"] != "no_wins" || w["short.largestWinShare"] != "no_wins" {
		t.Errorf("reasons %v", w)
	}
	none := why{}
	figures(pine.StrategyStats{ProfitFactor: math.NaN(), WinRate: math.NaN(), AvgTrade: math.NaN()}, nil, 0, nil, true, "all.", none)
	if none["all.profitFactor"] != "no_trades" || none["all.winRate"] != "no_trades" {
		t.Errorf("reasons without trades %v", none)
	}
}

func TestOutliersAreFarFromTheMean(t *testing.T) {
	var list []pine.StrategyTrade
	for i := range 30 {
		list = append(list, pine.StrategyTrade{Side: 1, PnL: float64(i%2)*2 - 1, ReturnPct: float64(i%2)*2 - 1})
	}
	list = append(list, pine.StrategyTrade{Side: 1, PnL: 500, ReturnPct: 50})
	f := figures(pine.StrategyStats{Trades: 31}, list, 0, nil, false, "all.", why{})
	if f.Outliers != 1 || f.OutliersPnL != 500 {
		t.Errorf("%d outliers of %v", f.Outliers, f.OutliersPnL)
	}
}

func dayTimes(year int, month time.Month, day, n int) []int64 {
	out := make([]int64, n)
	for i := range out {
		out[i] = time.Date(year, month, day+i, 0, 0, 0, 0, time.UTC).UnixMilli()
	}
	return out
}

func TestSwingsOfAHandMadeCurve(t *testing.T) {
	times := dayTimes(2026, 1, 1, 8)
	// Up 100 → 120, down to 90, up to 130 (past 120 on day 6), down to 117.
	got := swings(times, []float64{110, 120, 100, 90, 105, 125, 130, 117}, 100)
	want := []struct {
		up            bool
		from, to      int
		amount, pct   float64
		lasted, valid float64
	}{{true, 0, 1, 20, 20, 1, 1}, {false, 1, 3, 30, 25, 4, 1}, {true, 3, 6, 40, 40.0 / 90 * 100, 3, 1}, {false, 6, 7, 13, 10, 1, 1}}
	if len(got) != len(want) {
		t.Fatalf("%d swings: %+v", len(got), got)
	}
	for i, x := range want {
		g := got[i]
		if g.Up != x.up || g.From != times[x.from]/1000 || g.To != times[x.to]/1000 || g.days != x.lasted {
			t.Errorf("swing %d is %+v (%v days)", i, g, g.days)
		}
		near(t, "amount", g.Amount, x.amount)
		near(t, "percent", g.Pct, x.pct)
	}
	amount, pct, days := averageSwing(got, false)
	near(t, "average drawdown", amount, 21.5)
	near(t, "average drawdown percent", pct, 17.5)
	near(t, "average drawdown days", days, 2.5)
	if swings(times, []float64{100, 100, 100, 100, 100, 100, 100, 100}, 100) != nil {
		t.Error("a flat curve swings")
	}
}

func TestRatiosByMonthAndByDay(t *testing.T) {
	// Days of +10 %, −5 % and +2 %.
	times := dayTimes(2026, 1, 1, 90)
	equity := make([]float64, len(times))
	for i := range times {
		equity[i] = []float64{1100, 1045, 1065.9}[min(i, 2)]
	}
	few := &pine.StrategyResult{InitialCapital: 1000, Months: 1, Sharpe: math.NaN(), Sortino: math.NaN()}
	sharpe, sortino, basis, n := ratios(few, times[:3], equity, 2, time.UTC)
	mean, rf := (0.1-0.05+0.02)/3, 0.02/365
	sd := math.Sqrt((math.Pow(0.1-mean, 2) + math.Pow(-0.05-mean, 2) + math.Pow(0.02-mean, 2)) / 3)
	if basis != "day" || n != 3 {
		t.Fatalf("%d of a %s", n, basis)
	}
	near(t, "sharpe", num(sharpe), (mean-rf)/sd)
	near(t, "sortino", num(sortino), (mean-rf)/math.Sqrt((0.05+rf)*(0.05+rf)/3))
	if s, _, basis, n := ratios(few, times, equity, 2, time.UTC); basis != "month" || n != 1 || !math.IsNaN(s) {
		t.Errorf("a quarter with trades in one month: %v of %d of a %s", s, n, basis)
	}
	if s, _, basis, n := ratios(&pine.StrategyResult{InitialCapital: 1000, Months: 2, Sharpe: 0.5}, times[:40], equity, 2, time.UTC); basis != "month" || n != 2 || s != 0.5 {
		t.Errorf("40 days with trades in two months: %v of %d of a %s", s, n, basis)
	}
	if s, _, _, _ := ratios(few, times[:1], equity[:1], 2, time.UTC); !math.IsNaN(s) {
		t.Errorf("a ratio of one day: %v", s)
	}
}

func TestPeriodsAddUp(t *testing.T) {
	times := dayTimes(2025, 12, 28, 10) // a Sunday
	equity := []float64{100, 110, 90, 95, 120, 130, 125, 125, 140, 100}
	trades := []pine.StrategyTrade{{PnL: 5, ExitTime: times[1]}, {PnL: 7, ExitTime: times[4]}, {PnL: -3, ExitTime: times[9]}}
	for _, unit := range periodUnits {
		pnl, n := 0.0, 0
		list := periods(unit, times, equity, equity, 100, trades, time.UTC)
		hold := 0.0
		for _, p := range list {
			pnl, n, hold = pnl+float64(p.PnL), n+p.Trades, hold+float64(p.Hold)
		}
		if pnl != 9 || n != 3 || hold != 0 {
			t.Errorf("%s: %v of %d trades, holding %v", unit, pnl, n, hold)
		}
		if want := map[string]int{"day": 10, "week": 3, "month": 2, "quarter": 2, "year": 2}[unit]; len(list) != want {
			t.Errorf("%d of a %s, want %d", len(list), unit, want)
		}
	}
	year := periods("year", times, equity, equity, 100, trades, time.UTC)
	if year[0].Up != 10 || year[0].Down != -10 || year[1].Up != 45 || year[1].Down != 0 {
		t.Errorf("years %+v", year)
	}
}

func hourBars(n int) []provider.Bar {
	return makeOscillatingBars(n, time.Date(2020, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli(), 3_600_000)
}

func reportOf(t *testing.T, eng *Engine, req RunRequest) *StrategyDetail {
	t.Helper()
	req.Symbol, req.TF = "BITSTAMP:BTCUSD", "1h"
	d, serr, err := eng.StrategyDetail(context.Background(), req)
	if serr != nil || err != nil {
		t.Fatal(serr, err)
	}
	return d
}

func ptr[T any](v T) *T { return &v }

func TestReportFitsItsParts(t *testing.T) {
	eng := newTestEngine(t, hourBars(600), DefaultRunTimeout)
	d := reportOf(t, eng, RunRequest{Source: everythingScript, Limit: 600})
	tr := d.Trades
	n := len(tr.Side)
	if n == 0 || n != tr.Total+tr.Open || d.All.Trades != tr.Total || len(tr.PnL) != n || len(d.Series.T) != 600 || len(d.Series.Hold) != 600 {
		t.Fatalf("%d trades, total %d, open %d", n, tr.Total, tr.Open)
	}
	sum, fees := 0.0, 0.0
	for i := range tr.Total {
		sum += tr.PnL[i]
		fees += tr.Fee[i]
		if math.Abs(tr.Cum[i]-sum) > 1e-6 {
			t.Fatalf("trade %d: sum %v, is %v", i, tr.Cum[i], sum)
		}
	}
	near(t, "net profit", num(math.Round(sum*1e5)/1e5), math.Round(float64(d.All.NetProfit)*1e5)/1e5)
	near(t, "both sides", d.Long.NetProfit+d.Short.NetProfit, float64(d.All.NetProfit))
	if last := d.Series.Equity[599]; math.Abs(last-float64(d.Account.Equity)) > 1e-5 {
		t.Errorf("the curve ends at %v, the equity is %v", last, d.Account.Equity)
	}
	b, err := json.Marshal(d)
	if err != nil || strings.Contains(string(b), "NaN") {
		t.Fatalf("%v", err)
	}
	if again, _, err := eng.StrategyDetail(context.Background(), RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1h", Source: everythingScript, Limit: 600, Rev: d.Rev}); err != nil || again != nil {
		t.Errorf("a report the page has came again: %v", err)
	}
	if _, _, err := eng.StrategyDetail(context.Background(), RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1h", ID: "lib:ema"}); !errors.Is(err, ErrNoStrategy) {
		t.Errorf("a report on an average: %v", err)
	}
}

func TestPropertiesTakeThePlaceOfTheScripts(t *testing.T) {
	eng := newTestEngine(t, hourBars(600), DefaultRunTimeout)
	own := reportOf(t, eng, RunRequest{Source: everythingScript, Limit: 600})
	changed := reportOf(t, eng, RunRequest{Source: everythingScript, Limit: 600, Strategy: &StrategyProps{
		InitialCapital: ptr(5000.0), QtyValue: ptr(4.0), CommissionValue: ptr(0.0), Pyramiding: ptr(2.0),
	}})
	if changed.Config.InitialCapital != 5000 || changed.Config.QtyValue != 4 || changed.Script.InitialCapital != 10000 || changed.Script.QtyValue != 2 {
		t.Fatalf("config %+v, script %+v", changed.Config, changed.Script)
	}
	if changed.All.Commission != 0 || own.All.Commission == 0 || changed.Trades.Qty[0] != 4 || own.Trades.Qty[0] != 2 {
		t.Errorf("commission %v and %v", changed.All.Commission, own.All.Commission)
	}
	if again := reportOf(t, eng, RunRequest{Source: everythingScript, Limit: 600, Strategy: &StrategyProps{}}); again.Rev != own.Rev {
		t.Error("no changes make another run")
	}
	for _, p := range []*StrategyProps{{InitialCapital: ptr(0.0)}, {QtyType: ptr("lots")}, {Pyramiding: ptr(-1.0)}, {Currency: ptr("XXX")}, {MarginLong: ptr(math.NaN())}} {
		if _, _, err := eng.StrategyDetail(context.Background(), RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1h", Source: everythingScript, Strategy: p}); !errors.Is(err, ErrStrategyProps) {
			t.Errorf("%+v: %v", p, err)
		}
	}
}

func TestMagnifierSaysHowFarItGoes(t *testing.T) {
	eng := newTestEngine(t, hourBars(600), DefaultRunTimeout)
	d := reportOf(t, eng, RunRequest{Source: everythingScript, Limit: 600, Strategy: &StrategyProps{BarMagnifier: ptr(true)}})
	for _, n := range d.Notes {
		if strings.HasPrefix(n.Code, "magnifier_") {
			return
		}
	}
	t.Errorf("no word of the magnifier: %+v", d.Notes)
}

func finish(t *testing.T, jobs *StrategyJobs, id string) StrategyJob {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	seq := int64(0)
	for {
		job, err := jobs.Get(ctx, id, seq, time.Second)
		if err != nil {
			t.Fatal(err)
		}
		switch seq = job.Seq; job.State {
		case "done", "failed", "cancelled":
			return job
		}
	}
}

func deepRequest(bars []market.Bar, from int) StrategyJobRequest {
	return StrategyJobRequest{Kind: "backtest", Run: RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1h", Source: everythingScript, From: bars[from].T / 1000}}
}

func TestDeepBacktest(t *testing.T) {
	list := hourBars(30_000)
	jobs := jobsOf(t, newTestEngine(t, list, DefaultRunTimeout))
	start := func(req StrategyJobRequest) StrategyJob {
		t.Helper()
		job, serr, err := jobs.Start(req)
		if serr != nil || err != nil {
			t.Fatal(serr, err)
		}
		return finish(t, jobs, job.ID)
	}
	job := start(deepRequest(list, 2000))
	if job.State != "done" || job.Report == nil {
		t.Fatalf("%+v", job)
	}
	d := job.Report
	if d.Range.Bars != 28_000 || d.Range.Warmup != 1000 || d.Range.From != list[2000].T/1000 || d.Trades.EntryT[0] < d.Range.From {
		t.Errorf("range %+v", d.Range)
	}
	if !d.Series.Thin || len(d.Series.T) > maxCurve+3 || d.Series.T[len(d.Series.T)-1] != list[len(list)-1].T/1000 {
		t.Errorf("%d points of the curve", len(d.Series.T))
	}

	jobs.limits.bars = 5000
	job = start(deepRequest(list, 0))
	if job.State != "done" || job.Report.Range.Bars+job.Report.Range.Warmup != 5000 || job.Report.Notes[0].Code != "bars_cut" {
		t.Errorf("cut to 5,000 bars: %+v", job.Report.Range)
	}
	jobs.limits.bars, jobs.limits.memory = MaxDeepBars, 2<<20
	job = start(deepRequest(list, 0))
	if job.State != "done" || job.Report.Range.Bars > 20_000 || job.Report.Notes[0].Code != "memory_cut" {
		t.Errorf("cut to 2 MB: %+v %+v", job.Report.Range, job.Report.Notes)
	}
	job = start(StrategyJobRequest{Kind: "backtest", Run: RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1h", Source: everythingScript, From: list[len(list)-1].T/1000 + 86400*30}})
	if job.State != "failed" || job.Error != "no_bars" {
		t.Errorf("a range after the last bar: %+v", job)
	}
	on := deepRequest(list, 2000)
	on.Run.Sources = map[string]SourceRef{"in_0": {ID: "lib:rsi"}}
	if job = start(on); job.State != "failed" || job.Error != "on_indicator" {
		t.Errorf("on another indicator: %+v", job)
	}
}

// The largest test there is stays well below the 300 MB the server may take, whatever the script keeps.
func TestDeepMemory(t *testing.T) {
	if testing.Short() {
		t.Skip("200,000 bars")
	}
	list := hourBars(MaxDeepBars + 5000)
	for i := range list {
		list[i].T = list[0].T + int64(i)*60_000
	}
	jobs := jobsOf(t, newTestEngine(t, list, DefaultRunTimeout))
	used := func() uint64 {
		var m runtime.MemStats
		runtime.ReadMemStats(&m)
		return m.Sys - m.HeapReleased
	}
	debug.FreeOSMemory() // what the tests before have left is not the job's
	before := used()
	done, peak := make(chan struct{}), make(chan uint64)
	go func() {
		most := used()
		for {
			select {
			case <-done:
				peak <- most
				return
			case <-time.After(50 * time.Millisecond):
				most = max(most, used())
			}
		}
	}()
	req := deepRequest(list, 0)
	req.Run.TF = "1m"
	job, serr, err := jobs.Start(req)
	if serr != nil || err != nil {
		t.Fatal(serr, err)
	}
	job = finish(t, jobs, job.ID)
	close(done)
	most := <-peak
	if job.State != "done" {
		t.Fatalf("%+v", job)
	}
	t.Logf("%d bars, %d trades, %d MB at the most, %d before; %+v", job.Report.Range.Bars, job.Report.Trades.Total, most>>20, before>>20, job.Report.Notes)
	if most > before+180<<20 {
		t.Errorf("%d MB more than before", (most-before)>>20)
	}
}

const endless = `//@version=6
strategy("Slow", overlay=true)
x = 0.0
for i = 1 to 10000
    for j = 1 to 10000
        x += j
plot(x)`

func TestJobsStop(t *testing.T) {
	list := hourBars(3000)
	eng := newTestEngine(t, list, DefaultRunTimeout)
	jobs := jobsOf(t, eng)
	begin := func() StrategyJob {
		t.Helper()
		req := deepRequest(list, 0)
		req.Run.Source = endless
		job, serr, err := jobs.Start(req)
		if serr != nil || err != nil {
			t.Fatal(serr, err)
		}
		return job
	}
	running := func(id string) {
		t.Helper()
		for seq := int64(0); ; {
			job, err := jobs.Get(context.Background(), id, seq, time.Second)
			if err != nil {
				t.Fatal(err)
			}
			if seq = job.Seq; job.Phase == "running" {
				return
			}
		}
	}
	first, second := begin(), begin()
	running(first.ID)
	if job, _ := jobs.Get(context.Background(), second.ID, 0, 0); job.State != "queued" {
		t.Errorf("the second is %s beside the first", job.State)
	}
	begin()
	fourth := begin()
	if _, _, err := jobs.Start(deepRequest(list, 0)); !errors.Is(err, ErrJobsFull) {
		t.Errorf("a fifth job: %v", err)
	}
	for _, id := range []string{fourth.ID, second.ID, first.ID} {
		t0 := time.Now()
		if err := jobs.Cancel(id); err != nil {
			t.Fatal(err)
		}
		if job := finish(t, jobs, id); job.State != "cancelled" || time.Since(t0) > 5*time.Second {
			t.Errorf("%s after %v", job.State, time.Since(t0))
		}
	}
	if err := jobs.Cancel("nothing"); !errors.Is(err, ErrNoJob) {
		t.Error(err)
	}

	// The third runs now: nobody asks for it, and it ends by itself.
	jobs.mu.Lock()
	jobs.limits.abandoned = 200 * time.Millisecond
	jobs.mu.Unlock()
	last := begin()
	for _, job := range jobs.order {
		_ = jobs.Cancel(job.ID)
	}
	time.Sleep(50 * time.Millisecond)
	last = begin()
	time.Sleep(3 * time.Second)
	if job, err := jobs.Get(context.Background(), last.ID, 0, 0); err != nil || job.State != "cancelled" {
		t.Errorf("a job nobody asks for is %s, %v", job.State, err)
	}
	jobs.mu.Lock()
	jobs.limits.abandoned, jobs.limits.time = time.Minute, 300*time.Millisecond
	jobs.mu.Unlock()
	if job := finish(t, jobs, begin().ID); job.State != "failed" || job.Error != "time_up" {
		t.Errorf("a job out of time: %+v", job)
	}
	for t0 := time.Now(); ownLimit.Load() != 0 && time.Since(t0) < 5*time.Second; time.Sleep(10 * time.Millisecond) {
	} // the job is told to have ended before it puts back what it took
	eng.cacheMu.Lock()
	defer eng.cacheMu.Unlock()
	if eng.maxCacheBytes != DefaultCacheBytes {
		t.Error("the cache stays small")
	}
}

const twoAverages = `//@version=6
strategy("Cross", overlay=true, initial_capital=10000)
a = input.int(3, "Fast", minval=1, maxval=50)
b = input.int(9, "Slow", minval=2)
longOnly = input.bool(true, "Long only")
f = ta.sma(close, a)
s = ta.sma(close, b)
if ta.crossover(f, s)
    strategy.entry("L", strategy.long)
if ta.crossunder(f, s)
    if longOnly
        strategy.close("L")
    else
        strategy.entry("S", strategy.short)`

func TestOptimize(t *testing.T) {
	list := hourBars(1500)
	eng := newTestEngine(t, list, DefaultRunTimeout)
	jobs := jobsOf(t, eng)
	run := RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1h", Source: twoAverages, Limit: 1000, Inputs: map[string]any{"in_1": 12.0}}
	job, serr, err := jobs.Start(StrategyJobRequest{Kind: "optimize", Run: run, Vary: []StrategyVary{
		{Input: "in_0", From: ptr(2.0), To: ptr(8.0), Step: ptr(2.0)}, {Input: "in_2", Values: []any{true, false}},
	}})
	if serr != nil || err != nil {
		t.Fatal(serr, err)
	}
	done := finish(t, jobs, job.ID)
	if done.State != "done" || len(done.Runs.Rows) != 8 || done.Done != 8 || done.Runs.Range.Bars != 1000 || done.Runs.Titles[0] != "Fast" {
		t.Fatalf("%+v", done)
	}
	for _, row := range done.Runs.Rows { // each as a run of its own gives it
		req := run
		req.Inputs = map[string]any{"in_0": row.Values[0], "in_1": 12.0, "in_2": row.Values[1]}
		d := reportOf(t, eng, req)
		if row.Error != "" || row.Trades != d.All.Trades || row.NetProfit != d.All.NetProfit || row.MaxDrawdown != d.Account.MaxDrawdown || row.Sharpe != d.Account.Sharpe {
			t.Errorf("%v: %+v, by itself %v of %d", row.Values, row, d.All.NetProfit, d.All.Trades)
		}
	}
	for name, vary := range map[string][]StrategyVary{
		"nothing":        nil,
		"no such":        {{Input: "in_9", Values: []any{1.0}}},
		"twice":          {{Input: "in_0", Values: []any{1.0}}, {Input: "in_0", Values: []any{2.0}}},
		"beyond the max": {{Input: "in_0", From: ptr(1.0), To: ptr(60.0), Step: ptr(1.0)}},
		"step 0 of text": {{Input: "in_2", From: ptr(1.0), To: ptr(2.0), Step: ptr(1.0)}},
		"too many":       {{Input: "in_0", From: ptr(1.0), To: ptr(50.0), Step: ptr(1.0)}, {Input: "in_1", From: ptr(2.0), To: ptr(60.0), Step: ptr(1.0)}},
	} {
		if _, _, err := jobs.Start(StrategyJobRequest{Kind: "optimize", Run: run, Vary: vary}); !errors.Is(err, ErrJobRequest) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// onlyBitcoin refuses all other symbols.
type onlyBitcoin struct {
	fakeProvider
	asked atomic.Int64
}

func (f *onlyBitcoin) Klines(ctx context.Context, symbol, interval string, end int64, limit int) ([]provider.Bar, error) {
	if !strings.Contains(symbol, "BTC") {
		f.asked.Add(1)
		return nil, errors.New("403")
	}
	return f.fakeProvider.Klines(ctx, symbol, interval, end, limit)
}

// The trials of an optimization do not ask a source that refuses again and
// again.
func TestOptimizeGivesUpOnWhatFails(t *testing.T) {
	eng := newTestEngine(t, nil, DefaultRunTimeout)
	prov := &onlyBitcoin{fakeProvider: fakeProvider{bars: hourBars(300)}}
	store, err := bars.NewStore(prov, bars.Config{})
	if err != nil {
		t.Fatal(err)
	}
	eng.bars = store
	jobs := jobsOf(t, eng)
	src := "//@version=6\nstrategy(\"x\")\nn = input.int(2, \"N\")\nx = request.security(\"NASDAQ:QQQ\", \"D\", close, ignore_invalid_symbol = true)\nif bar_index % n == 0\n    strategy.entry(\"a\", strategy.long)\nplot(x)"
	job, serr, err := jobs.Start(StrategyJobRequest{Kind: "optimize", Run: RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1h", Source: src, Limit: 200}, Vary: []StrategyVary{{Input: "in_0", From: ptr(2.0), To: ptr(101.0), Step: ptr(1.0)}}})
	if serr != nil || err != nil {
		t.Fatal(serr, err)
	}
	done := finish(t, jobs, job.ID)
	if n := prov.asked.Load(); done.State != "done" || len(done.Runs.Rows) != 100 || n == 0 || n > maxRefused {
		t.Errorf("%s %s %s, %d asked for", done.State, done.Error, done.Detail, n)
	}
}

// A step that is nothing beside the number it is added to adds no values. The
// loop had no end with numbers a little larger than these.
func TestVaryLargeNumbers(t *testing.T) {
	script, err := compile("//@version=6\nstrategy(\"x\")\na = input.float(1.0, \"A\")\nplot(a)", nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range []struct {
		from, to, step float64
		n              int
	}{{1e12, 1e12, 1, 1}, {0, 1, 0.1, 11}, {1, 2, 0.3, 4}} {
		p, err := planOf(script, nil, []StrategyVary{{Input: "in_0", From: &v.from, To: &v.to, Step: &v.step}})
		if err != nil || p.runs != v.n {
			t.Errorf("%v: %+v %v", v, p, err)
		}
	}
}

// Numbers without end in strategy() would leave a result that cannot be sent:
// the script is told so, or runs without them.
func TestDeclaredNumbersCanBeSent(t *testing.T) {
	eng := newTestEngine(t, hourBars(100), DefaultRunTimeout)
	for _, name := range []string{"initial_capital", "default_qty_value", "commission_value", "margin_long", "margin_short", "risk_free_rate"} {
		req := RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1h", Source: "//@version=6\nstrategy(\"x\", " + name + " = 1e308 * 10)\nstrategy.entry(\"L\", strategy.long)\nplot(1)"}
		res, serr, err := eng.Run(t.Context(), req)
		if err != nil || serr != nil && !strings.Contains(serr.Message, "must be a finite number") {
			t.Fatal(name, serr, err)
		}
		if _, err := json.Marshal(res); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}
