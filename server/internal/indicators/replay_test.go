package indicators

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
	"testing"
	"time"
)

// A replay goes forward bar by bar, each first half made: it gets what
// changed, sees nothing of the finished bar, and has in the end what a run on
// the same bars gives.
func TestReplaySteps(t *testing.T) {
	const from = 700
	bars := makeOscillatingBars(1300, time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli(), 3_600_000)
	eng := newTestEngine(t, bars, DefaultRunTimeout)
	const src = "indicator(\"x\")\nplot(close)\nplot(sma(close, 5))\nplot(barstate.isconfirmed ? 1 : 0)"
	req := RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1h", Source: src, Limit: 600}
	var page *RunResult
	deltas := 0
	for i := from; i < from+100; i++ {
		b := bars[i]
		req.To = b.T / 1000
		for _, half := range []bool{true, false} {
			req.Bar = nil
			want := b.C
			if half {
				want = b.O
				req.Bar = &PartialBar{T: req.To, O: b.O, H: b.O, L: b.O, C: b.O}
			}
			if page != nil {
				req.Rev = page.Rev
			}
			res, up, serr, err := eng.Update(context.Background(), req)
			if err != nil || serr != nil {
				t.Fatalf("%v %v", err, serr)
			}
			if up != nil && up.Delta {
				deltas++
			}
			page = res
			n := len(res.T) - 1
			if res.T[n] != req.To || res.Plots[0].Values[n] != want {
				t.Fatalf("bar %d half %v: closes at %v, want %v", i, half, res.Plots[0].Values[n], want)
			}
			if closed := res.Plots[2].Values[n] == 1; closed == half {
				t.Fatalf("bar %d half %v: confirmed %v", i, half, closed)
			}
		}
	}
	if deltas != 199 {
		t.Errorf("%d of 199 steps were deltas", deltas)
	}
	fresh := newTestEngine(t, bars, DefaultRunTimeout)
	req.Rev, req.Limit = 0, len(page.T)
	res, _, err := fresh.Run(context.Background(), req)
	if err != nil {
		t.Fatal(err)
	}
	k := len(page.T) - 50
	a, _ := json.Marshal([]any{page.T[k:], page.Plots[1].Values[k:]})
	b, _ := json.Marshal([]any{res.T[len(res.T)-50:], res.Plots[1].Values[len(res.T)-50:]})
	if !bytes.Equal(a, b) {
		t.Errorf("differs from a run at once\n%.300s\n%.300s", a, b)
	}
	req.Bar = &PartialBar{T: req.To, O: 1, H: 0, L: 1, C: 1}
	if _, _, err := fresh.Run(context.Background(), req); err == nil {
		t.Error("a bar with its high below its low was taken")
	}
	// Of no time, or of times that overflow as milliseconds.
	for _, at := range []int64{0, 1 << 62, maxTime + 1} {
		req.To, req.Bar = at, &PartialBar{T: at, O: 1, H: 1, L: 1, C: 1}
		if _, _, err := fresh.Run(context.Background(), req); !errors.Is(err, ErrRange) {
			t.Errorf("a bar at %d: %v", at, err)
		}
	}
}

// Inside a bar, other sizes must not know more than the replay has shown.
func TestReplayRequests(t *testing.T) {
	bars := makeOscillatingBars(400, time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC).UnixMilli(), 3_600_000)
	eng := newTestEngine(t, bars, DefaultRunTimeout)
	b := bars[350]
	at := b.T / 1000
	run := func(until int64) float64 {
		t.Helper()
		res, serr, err := eng.Run(context.Background(), RunRequest{Symbol: "BITSTAMP:BTCUSD", TF: "1h", Limit: 300, To: at, Until: until,
			Bar:    &PartialBar{T: at, O: b.O, H: b.O, L: b.O, C: b.O},
			Source: "//@version=6\nindicator(\"x\")\nplot(request.security(\"COINBASE:BTCUSD\", timeframe.period, time_close, lookahead=barmerge.lookahead_on))\nplot(timenow)"})
		if err != nil || serr != nil {
			t.Fatalf("%v %v", err, serr)
		}
		if now := res.Plots[1].Values; now[len(now)-1] != float64(until*1000) {
			t.Errorf("timenow is %v at %v", now[len(now)-1], until)
		}
		v := res.Plots[0].Values
		return v[len(v)-1] / 1000
	}
	if got := run(at + 1800); got > float64(at+1800) {
		t.Errorf("a bar that ends at %v is known at %v", got, at+1800)
	}
	if got := run(at + 3600); got != float64(at+3600) {
		t.Errorf("the bar that has just ended is missing: %v", got)
	}
	if got := run(at + 600); got > float64(at+600) {
		t.Errorf("after going back a bar that ends at %v is known at %v", got, at+600)
	}
}

// A script on a longer timeframe, and one on another indicator, in a replay:
// a long bar closes when the replay gets to its end, not by the clock.
func TestReplayNested(t *testing.T) {
	eng, _ := marketEngine(t, time.Date(2026, 1, 20, 10, 30, 0, 0, time.UTC))
	const src = "//@version=6\nindicator(\"x\")\nplot(close)\nplot(barstate.isconfirmed ? 1 : 0)"
	const on = "//@version=6\nindicator(\"y\")\ns = input.source(close)\nplot(s * 2)"
	wait, now := true, false
	for h := 6; h < 14; h++ {
		at := time.Date(2026, 1, 19, h, 0, 0, 0, time.UTC).Unix()
		for _, half := range []bool{true, false} {
			ends := h%4 == 3 && !half
			req := RunRequest{Symbol: "BTCUSDT", TF: "1h", Source: src, Limit: 200, To: at}
			plain := plotsOf(t, eng, req)
			c := plain.Plots[0].Values[len(plain.T)-1]
			if half {
				c -= 0.25
				req.Bar, req.Until = &PartialBar{T: at, O: c, H: c, L: c, C: c}, at+1800
			}
			last := func(plot int) float64 {
				res := plotsOf(t, eng, req)
				return res.Plots[plot].Values[len(res.T)-1]
			}
			req.CalcTF, req.WaitClose = "4h", &now
			if got := last(0); got != c {
				t.Errorf("%d h, half %v: %v, want %v", h, half, got, c)
			}
			if closed := last(1) == 1; closed != ends {
				t.Errorf("%d h, half %v: long bar closed %v", h, half, closed)
			}
			req.WaitClose = &wait
			if there := !math.IsNaN(last(0)); there != ends {
				t.Errorf("%d h, half %v: waiting, a value %v", h, half, there)
			}
			req.CalcTF, req.WaitClose, req.Source = "", nil, on
			req.Sources = map[string]SourceRef{"in_0": {Source: "//@version=6\nindicator(\"z\")\nplot(close + 1)"}}
			if got := last(0); got != 2*(c+1) {
				t.Errorf("%d h, half %v: on another %v, want %v", h, half, got, 2*(c+1))
			}
		}
	}
}
