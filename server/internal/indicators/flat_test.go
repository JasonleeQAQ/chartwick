package indicators

import (
	"strings"
	"testing"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// flatMarkets are markets of which one has bars within a day that are made of one
// price a minute.
type flatMarkets struct {
	*markets
	from int64
}

func (m *flatMarkets) Feed(info *provider.Info, interval string) {
	if info.Symbol == "TVC:SPX" && interval != "" && provider.IntervalMs(interval) < dayMs {
		info.OnePrice, info.RangesFrom = true, m.from
	}
}

func TestScriptsAreToldOfFlatBars(t *testing.T) {
	now := time.Date(2026, 1, 20, 16, 30, 0, 0, time.UTC)
	m := &flatMarkets{markets: &markets{factor: map[string]float64{"TVC:SPX": 1, "BTCUSDT": 1}, now: now.UnixMilli()}}
	clock := func() time.Time { return now }
	store, err := bars.NewStore(m, bars.Config{Now: clock})
	if err != nil {
		t.Fatal(err)
	}
	mapper, _ := provider.LoadMapper("")
	eng := NewEngine(store, mapper, nil, Config{Now: clock})
	const head = "//@version=6\nindicator(\"x\")\n"
	source := map[string]any{"in_0": "hl2"}
	for name, c := range map[string]struct {
		symbol, tf, src string
		inputs          map[string]any
		line            int // 0 for no warning
	}{
		"closes only":                    {"TVC:SPX", "5m", head + "plot(ta.sma(close, 3))", nil, 0},
		"the high":                       {"TVC:SPX", "5m", head + "plot(close)\nplot(high)", nil, 4},
		"ATR":                            {"TVC:SPX", "1h", head + "plot(ta.atr(3))", nil, 3},
		"supertrend":                     {"TVC:SPX", "4h", head + "[a, b] = ta.supertrend(3, 10)\nplot(a)", nil, 3},
		"the middle":                     {"TVC:SPX", "1m", head + "plot(ta.ema(hlc3, 3))", nil, 3},
		"days are right":                 {"TVC:SPX", "1D", head + "plot(ta.atr(3))", nil, 0},
		"another symbol":                 {"BTCUSDT", "5m", head + "plot(ta.atr(3))", nil, 0},
		"asked for by another chart":     {"BTCUSDT", "5m", head + "plot(request.security(\"TVC:SPX\", \"5\", ta.tr))", nil, 3},
		"asked for by a chart of days":   {"TVC:SPX", "1D", head + "plot(request.security(\"TVC:SPX\", \"60\", hl2))", nil, 3},
		"days asked for":                 {"BTCUSDT", "5m", head + "plot(request.security(\"TVC:SPX\", \"1D\", ta.tr))", nil, 0},
		"closes asked for":               {"BTCUSDT", "5m", head + "plot(request.security(\"TVC:SPX\", \"5\", close))", nil, 0},
		"a source left at the close":     {"TVC:SPX", "5m", head + "plot(input.source(close))", nil, 0},
		"a source that was set to hl2":   {"TVC:SPX", "5m", head + "plot(input.source(close))", source, 1},
		"a strategy, filled in the bars": {"TVC:SPX", "5m", "//@version=6\nstrategy(\"x\")\nif close > open\n    strategy.entry(\"a\", strategy.long)", nil, 1},
	} {
		res := plotsOf(t, eng, RunRequest{Symbol: c.symbol, TF: c.tf, Source: c.src, Inputs: c.inputs, Limit: 50})
		var got []Diagnostic
		for _, w := range res.Warnings {
			if strings.HasPrefix(w.Message, "SPX: highs and lows within the day") && strings.HasPrefix(w.Zh, "SPX：日内的最高、最低价") {
				got = append(got, w)
			}
		}
		if c.line == 0 && len(got) == 0 || c.line > 0 && len(got) == 1 && got[0].Line == c.line {
			continue
		}
		t.Errorf("%s: %+v, want line %d", name, got, c.line)
	}
	m.from = time.Date(2026, 1, 19, 5, 0, 0, 0, time.UTC).UnixMilli()
	res := plotsOf(t, eng, RunRequest{Symbol: "TVC:SPX", TF: "15m", Source: head + "plot(low)", Limit: 50})
	if len(res.Warnings) != 1 || !strings.Contains(res.Warnings[0].Message, "From 2026-01-19 on") || !strings.Contains(res.Warnings[0].Zh, "从 2026-01-19 起") {
		t.Errorf("%+v", res.Warnings)
	}
}
