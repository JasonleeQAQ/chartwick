package indicators

import (
	"bytes"
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"chartwick/internal/provider"
)

const everythingScript = `//@version=6
strategy("All of it", overlay=true, initial_capital=10000, default_qty_type=strategy.fixed, default_qty_value=2, commission_type=strategy.commission.percent, commission_value=0.1)
f = ta.sma(close, 3)
s = ta.sma(close, 9)
if ta.crossover(f, s)
    strategy.entry("L", strategy.long)
if ta.crossunder(f, s)
    strategy.close("L")
up = f > s
bgcolor(up ? color.new(color.green, 90) : na, title="trend")
barcolor(close > open ? color.lime : color.red)
plotcandle(open, high, low, close, title="ha", color=up ? color.green : color.red, wickcolor=color.gray, bordercolor=color.white)
plotbar(open, high, low, close, title="b")
plot(f, "fast")
if barstate.islast
    var table t = table.new(position.bottom_left, 2, 2, bgcolor=color.black, frame_color=color.white, frame_width=1)
    table.cell(t, 0, 0, "Close", text_color=color.white, text_size=size.small)
    table.cell(t, 1, 1, str.tostring(close), text_halign=text.align_right)
    a = line.new(bar_index - 5, low, bar_index, low)
    b = line.new(bar_index - 5, high, bar_index + 3, high)
    linefill.new(a, b, color.new(color.blue, 80))
    pts = array.new<chart.point>()
    pts.push(chart.point.from_index(bar_index - 4, low))
    pts.push(chart.point.from_index(bar_index - 2, high))
    pts.push(chart.point.from_index(bar_index, low))
    polyline.new(pts, closed=true, line_color=color.red, fill_color=color.new(color.red, 70))
    log.info("last {0}", bar_index)
`

func mustRun(t *testing.T, eng *Engine, bars []provider.Bar, req RunRequest) (*RunResult, *RunResult) {
	t.Helper()
	res, prev, serr, err := eng.runSeries(context.Background(), provider.Series{Symbol: "BITSTAMP:BTCUSD", TF: "1h", Interval: "1h", Session: "rth"}, bars, req)
	if err != nil || serr != nil {
		t.Fatalf("err=%v serr=%+v", err, serr)
	}
	return res, prev
}

func TestResultHasEveryPart(t *testing.T) {
	bars := makeOscillatingBars(200, time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli(), 3_600_000)
	res, _ := mustRun(t, newTestEngine(t, bars, DefaultRunTimeout), bars, RunRequest{Source: everythingScript, Limit: 500})
	n := len(bars)
	if len(res.BgColors) != 1 || len(res.BgColors[0].Runs) < 2 || res.BgColors[0].Title != "trend" || len(res.BarColors) != 1 {
		t.Fatalf("bgcolors %+v barcolors %d", res.BgColors, len(res.BarColors))
	}
	if len(res.Candles) != 2 || res.Candles[0].Style != "candles" || res.Candles[1].Style != "bars" ||
		len(res.Candles[0].O) != n || float64(res.Candles[0].C[n-1]) != bars[n-1].C || len(res.Candles[0].Colors) != n || res.Candles[0].BorderColor == "" {
		t.Fatalf("candles %d", len(res.Candles))
	}
	if len(res.Tables) != 1 || res.Tables[0].Position != "bottom_left" || len(res.Tables[0].Cells) != 2 || res.Tables[0].Cells[1].HAlign != "right" || res.Tables[0].Cells[1].Row != 1 {
		t.Fatalf("tables %+v", res.Tables)
	}
	if len(res.LineFills) != 1 || res.LineFills[0].B.DX2 != 3 || len(res.Polylines) != 1 || len(res.Polylines[0].Points) != 3 || !res.Polylines[0].Closed {
		t.Fatalf("linefills %+v polylines %+v", res.LineFills, res.Polylines)
	}
	if len(res.Logs) != 1 || res.Logs[0].Level != "info" {
		t.Fatalf("logs %+v", res.Logs)
	}
	st := res.Strategy
	if st == nil || st.Config.InitialCapital != 10000 || st.Config.QtyValue != 2 || len(st.Orders) == 0 {
		t.Fatalf("strategy %+v", st)
	}
	var pnl float64
	closed := 0
	for _, o := range st.Orders {
		if (o.Side == "sell") != (len(o.Closes) == 1) {
			t.Fatalf("order %+v", o)
		}
		for _, c := range o.Closes {
			closed++
			pnl += float64(c.PnL)
			if c.Trade != closed || c.T >= o.T {
				t.Fatalf("order %+v", o)
			}
		}
	}
	if closed != st.Summary.Trades {
		t.Fatalf("%d of %d trades", closed, st.Summary.Trades)
	}
	if d := pnl - float64(st.Summary.NetProfit); d > 1e-6 || d < -1e-6 {
		t.Fatalf("trades make %v, net profit is %v", pnl, st.Summary.NetProfit)
	}
	b, err := json.Marshal(res)
	if err != nil || strings.Contains(string(b), "NaN") {
		t.Fatalf("json: %v", err)
	}
	for _, key := range []string{`"bgcolors"`, `"barcolors"`, `"candles"`, `"tables"`, `"linefills"`, `"polylines"`, `"strategy"`, `"rev"`, `"logs"`} {
		if !strings.Contains(string(b), key) {
			t.Errorf("no %s in the JSON", key)
		}
	}
}

// apply does to a chart's copy of a result what docs/API.md tells the front
// end to do with an update.
func apply(have *RunResult, lu *LiveUpdate) *RunResult {
	next := *have
	if !lu.Delta {
		next.T, next.Plots, next.Extras = lu.T, lu.Plots, lu.Extras
		return &next
	}
	cut := len(have.T)
	for cut > 0 && have.T[cut-1] >= lu.T[0] {
		cut--
	}
	t0 := lu.T[0]
	next.T = append(have.T[:cut:cut], lu.T...)
	next.Plots = nil
	for i, p := range lu.Plots {
		old := have.Plots[i]
		p.Values = append(old.Values[:cut:cut], p.Values...)
		next.Plots = append(next.Plots, p)
	}
	x := lu.Extras
	join := func(old, add []ColorRuns) []ColorRuns {
		var out []ColorRuns
		for i, c := range add {
			var runs []ColorRun
			for _, r := range old[i].Runs {
				if r.T1 < t0 {
					r.T2 = min(r.T2, have.T[cut-1])
					runs = append(runs, r)
				}
			}
			for _, r := range c.Runs {
				if n := len(runs); n > 0 && runs[n-1].Color == r.Color && runs[n-1].T2 == have.T[cut-1] && r.T1 == t0 {
					runs[n-1].T2 = r.T2
					continue
				}
				runs = append(runs, r)
			}
			c.Runs = runs
			out = append(out, c)
		}
		return out
	}
	x.BgColors, x.BarColors = join(have.BgColors, x.BgColors), join(have.BarColors, x.BarColors)
	x.Candles = nil
	for i, c := range lu.Candles {
		o := have.Candles[i]
		c.O, c.H = append(o.O[:cut:cut], c.O...), append(o.H[:cut:cut], c.H...)
		c.L, c.C = append(o.L[:cut:cut], c.L...), append(o.C[:cut:cut], c.C...)
		tail := func(old, add ColorSeries) ColorSeries {
			if len(add) == 0 {
				return add
			}
			return append(old[:cut:cut], add...)
		}
		c.Colors, c.WickColors, c.BorderColors = tail(o.Colors, c.Colors), tail(o.WickColors, c.WickColors), tail(o.BorderColors, c.BorderColors)
		x.Candles = append(x.Candles, c)
	}
	if lu.Strategy != nil {
		st := *lu.Strategy
		st.Orders = append(slices.Clip(ordersBefore(have.Strategy.Orders, t0)), st.Orders...)
		x.Strategy = &st
	}
	next.Extras = x
	return &next
}

// TestLiveUpdatesAddUpToAFreshRun follows bars as they are made and checks
// that a page putting the updates together has what a new run would give.
func TestLiveUpdatesAddUpToAFreshRun(t *testing.T) {
	all := makeOscillatingBars(260, time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli(), 3_600_000)
	eng := newTestEngine(t, all, DefaultRunTimeout)
	req := RunRequest{Source: everythingScript, Limit: 100}
	page, _ := mustRun(t, eng, all[:100], req)
	deltas := 0
	other := newTestEngine(t, all, DefaultRunTimeout)
	for n := 100; n < len(all); n++ {
		for _, part := range []float64{0.3, 1} { // the bar as it is made
			bars := append([]provider.Bar(nil), all[:n+1]...)
			last := &bars[n]
			last.C = last.O + (last.C-last.O)*part
			last.H, last.L = max(last.O, last.C)+part, min(last.O, last.C)-part
			res, prev := mustRun(t, eng, bars, req)
			lu := BuildLiveUpdate("k", prev, res)
			if prev == nil || prev.Rev != page.Rev {
				t.Fatalf("bar %d: the result before is not the page's", n)
			}
			if lu.Delta {
				deltas++
			}
			page = apply(page, lu)
			page.Rev = lu.Rev
			clear(other.entries)
			fresh, _ := mustRun(t, other, bars[len(bars)-len(res.T):], RunRequest{Source: everythingScript, Limit: 5000})
			a, _ := json.Marshal([]any{page.T, page.Plots, page.Extras})
			b, _ := json.Marshal([]any{fresh.T, fresh.Plots, fresh.Extras})
			if !bytes.Equal(a, b) {
				i := 0
				for i < min(len(a), len(b)) && a[i] == b[i] {
					i++
				}
				t.Fatalf("bar %d (delta %v) differs:\n…%.300s\n…%.300s", n, lu.Delta, a[max(i-100, 0):], b[max(i-100, 0):])
			}
		}
	}
	if deltas < 200 {
		t.Fatalf("only %d of 320 updates were deltas", deltas)
	}
	if len(page.T) != 260 {
		t.Fatalf("page has %d bars", len(page.T))
	}
}

func TestReplayCutsAtTheTime(t *testing.T) {
	bars := makeOscillatingBars(200, time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli(), 3_600_000)
	eng := newTestEngine(t, bars, DefaultRunTimeout)
	for _, cut := range []int{120, 121, 122, 60} {
		to := bars[cut].T/1000 + 5
		res, serr, err := eng.Run(context.Background(), RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1h", Source: everythingScript, From: bars[10].T / 1000, To: to})
		if err != nil || serr != nil {
			t.Fatalf("%v %v", err, serr)
		}
		if len(res.T) != cut-9 || res.T[0] != bars[10].T/1000 || res.T[len(res.T)-1] != bars[cut].T/1000 {
			t.Fatalf("cut %d: %d bars, %d to %d", cut, len(res.T), res.T[0], res.T[len(res.T)-1])
		}
		if e := res.Strategy.src.detail(100).Series.Equity; len(e) != len(res.T) {
			t.Fatalf("equity %d", len(e))
		}
	}
	if _, _, err := eng.Run(context.Background(), RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1h", Source: everythingScript, From: 20, To: 10}); err == nil {
		t.Fatal("from after to accepted")
	}
}

func TestCacheStaysWithinItsBytes(t *testing.T) {
	bars := makeOscillatingBars(2000, time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).UnixMilli(), 3_600_000)
	eng := newTestEngine(t, bars, DefaultRunTimeout)
	eng.maxCacheBytes = 4 << 20
	for i := range 20 {
		mustRun(t, eng, bars, RunRequest{ID: "lib:ema", Limit: 5000, Inputs: map[string]any{"Length": 5 + i}})
		mustRun(t, eng, bars, RunRequest{Source: everythingScript, Limit: 5000 + i})
		if eng.CacheBytes() > eng.maxCacheBytes {
			t.Fatalf("%d bytes kept", eng.CacheBytes())
		}
	}
	var sum int64
	for _, ent := range eng.entries {
		sum += ent.bytes
	}
	if sum != eng.usedBytes || len(eng.entries) < 2 {
		t.Fatalf("counted %d, are %d in %d entries", eng.usedBytes, sum, len(eng.entries))
	}
}
