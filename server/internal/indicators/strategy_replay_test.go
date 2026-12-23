package indicators

import (
	"context"
	"encoding/json"
	"math"
	"slices"
	"testing"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// world has bars of any symbol and size, made of prices by the minute. After
// turn, in minutes, the prices are other ones.
type world struct {
	fakeProvider
	start, now int64 // minutes
	turn       int64
}

func (w *world) price(symbol string, m int64) float64 {
	x := float64(m - w.start)
	p := 100 + 8*math.Sin(x/397) + 3*math.Sin(x/61) + math.Sin(x/7)
	if len(symbol) > 3 && symbol[:3] == "FX:" {
		p = 1.1 + 0.2*math.Sin(x/2900)
	}
	if m > w.turn {
		p *= 1.5 - 0.3*math.Sin(x/11)
	}
	return p
}

// bar is what a bar from a on shows at b.
func (w *world) bar(symbol string, a, b int64) provider.Bar {
	o := provider.Bar{T: a * 60_000, O: w.price(symbol, a), V: float64(b - a)}
	o.H, o.L = o.O, o.O
	for m := a; ; m = min(b, m+max(1, (b-a)/60)) {
		o.C = w.price(symbol, m)
		o.H, o.L = max(o.H, o.C), min(o.L, o.C)
		if m == b {
			return o
		}
	}
}

func (w *world) Klines(_ context.Context, symbol, interval string, end int64, limit int) ([]provider.Bar, error) {
	size := provider.IntervalMs(interval) / 60_000
	if end == 0 || end > w.now*60_000 {
		end = w.now * 60_000
	}
	last := end / 60_000 / size * size
	var out []provider.Bar
	for t := max(last-int64(limit-1)*size, (w.start+size-1)/size*size); t <= last; t += size {
		out = append(out, w.bar(symbol, t, t+size))
	}
	return out, nil
}

func (w *world) engine(t *testing.T) *Engine {
	t.Helper()
	clock := func() time.Time { return time.UnixMilli(w.now * 60_000) }
	store, err := bars.NewStore(w, bars.Config{Now: clock})
	if err != nil {
		t.Fatal(err)
	}
	mapper, _ := provider.LoadMapper("")
	return NewEngine(store, mapper, nil, Config{Now: clock})
}

const curious = `//@version=6
strategy("Curious", overlay=true, initial_capital=10000, default_qty_type=strategy.percent_of_equity, default_qty_value=50, commission_type=strategy.commission.percent, commission_value=0.05)
n = input.int(4, "Length", minval=1, maxval=50)
day = request.security(syminfo.tickerid, "D", close, lookahead=barmerge.lookahead_on)
small = request.security(syminfo.tickerid, "15", close)
avg = ta.sma(close, n)
if ta.crossover(close, avg) or small > day * 1.02
    strategy.entry("L", strategy.long)
    strategy.exit("X", "L", limit=close * 1.01, stop=close * 0.99)
if ta.crossunder(close, avg)
    strategy.entry("S", strategy.short)
plot(day)
plot(small)`

// In a replay the report, the deep backtest and the optimiser are the same
// whatever comes after its time: with the magnifier, bars of other sizes and
// an account in another currency, step by step, and after going back.
func TestReplayKeepsStrategiesFromTheFuture(t *testing.T) {
	start := time.Date(2026, 3, 2, 0, 0, 0, 0, time.UTC).Unix() / 60
	day := int64(24 * 60)
	real := &world{start: start - 40*day, now: start + 90*day, turn: math.MaxInt64}
	walker := real.engine(t)
	jobs := jobsOf(t, walker)
	const symbol = "BITSTAMP:BTCUSD"
	req := func(at int64) RunRequest {
		open := at / 60 * 60
		if open == at {
			open -= 60
		}
		r := RunRequest{Symbol: symbol, TF: "1h", Source: curious, Limit: 2000, From: (start - 20*day) * 60, To: open * 60,
			Strategy: &StrategyProps{BarMagnifier: ptr(true), Currency: ptr("EUR")}}
		if open+60 != at {
			b := real.bar(symbol, open, at)
			r.Bar, r.Until = &PartialBar{T: open * 60, O: b.O, H: b.H, L: b.L, C: b.C, V: b.V}, at*60
		}
		return r
	}
	same := func(what string, at int64, a, b any) {
		t.Helper()
		x, _ := json.Marshal(a)
		y, _ := json.Marshal(b)
		if string(x) != string(y) {
			i := 0
			for i < min(len(x), len(y)) && x[i] == y[i] {
				i++
			}
			t.Fatalf("%s at %d depends on what comes after: …%s… and …%s…", what, at-start, x[max(0, i-60):min(len(x), i+60)], y[max(0, i-60):min(len(y), i+60)])
		}
	}
	report := func(eng *Engine, r RunRequest) *StrategyDetail {
		d := reportOf(t, eng, r)
		d.Rev = 0
		return d
	}
	var times []int64
	for at := start + 600; at < start+600+10*60; at += 20 {
		times = append(times, at)
	}
	times = append(times, start+600+50, start+600+10, start+5*day+7) // back inside a bar, further back, far ahead
	trades := 0
	for i, at := range times {
		r := req(at)
		other := (&world{start: real.start, now: real.now, turn: at}).engine(t)
		d := report(walker, r)
		same("the report", at, d, report(other, r))
		trades = max(trades, d.All.Trades)
		if last := d.Range.To; last != r.To {
			t.Fatalf("the report ends at %d, the replay's bar is %d", last, r.To)
		}
		if n := len(d.Trades.ExitT); n > 0 && slices.Max(d.Trades.ExitT) > at*60 {
			t.Fatalf("a trade after the replay's time")
		}
		if i%16 != 1 && i < len(times)-3 {
			continue
		}
		theirs := jobsOf(t, other)
		for _, job := range []StrategyJobRequest{{Kind: "backtest", Run: r}, {Kind: "optimize", Run: r, Vary: []StrategyVary{{Input: "in_0", From: ptr(2.0), To: ptr(6.0), Step: ptr(2.0)}}}} {
			a, b := finish(t, jobs, startJob(t, jobs, job).ID), finish(t, theirs, startJob(t, theirs, job).ID)
			if a.State != "done" || b.State != "done" {
				t.Fatalf("%s: %s %s %s", job.Kind, a.State, a.Error, a.Detail)
			}
			same(job.Kind, at, []any{a.Report, a.Runs}, []any{b.Report, b.Runs})
			if a.Report != nil && a.Report.Range.To != r.To {
				t.Errorf("the deep backtest ends at %d, not at %d", a.Report.Range.To, r.To)
			}
		}
	}
	if trades < 20 {
		t.Errorf("%d trades say little", trades)
	}
	bad := req(start + 610)
	bad.Bar.T += 3600
	if _, _, err := jobs.Start(StrategyJobRequest{Kind: "backtest", Run: bad}); err == nil {
		t.Error("an open bar elsewhere than at the end was taken")
	}
}
