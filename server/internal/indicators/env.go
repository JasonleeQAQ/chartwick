package indicators

import (
	"strconv"
	"strings"
	"time"

	"candle/market"
	"candle/pine"

	"chartwick/internal/provider"
)

func buildPineEnv(symbol, interval string, barList []provider.Bar, theme string) pine.Env {
	size, _ := provider.SplitInterval(interval)
	base := provider.BaseSymbol(symbol)
	ivMs := provider.IntervalMs(size)
	if ivMs <= 0 {
		ivMs = 86_400_000
	}
	var bg, fg float64
	if theme == "light" {
		bg = pine.Pack(255, 255, 255, 255)
		fg = pine.Pack(19, 23, 34, 255)
	} else {
		bg = pine.Pack(19, 23, 34, 255)
		fg = pine.Pack(209, 212, 220, 255)
	}
	tick := 0.01
	if len(barList) > 0 {
		c := barList[len(barList)-1].C
		switch {
		case c > 0 && c < 0.01:
			tick = 0.00001
		case c > 0 && c < 2:
			tick = 0.0001
		}
	}
	env := pine.Env{
		ChartBG:    bg,
		ChartFG:    fg,
		Tick:       tick,
		Ticker:     symbol,
		IntervalMs: ivMs,
		Period:     scriptPeriod(size),
		Loc:        time.UTC,
		DayOf:      utcMidnight,
	}
	if in, ok := market.InstrumentOf(base); ok {
		if in.Tick > 0 && base == symbol {
			env.Tick = in.Tick
		}
		env.DayOf = provider.DayStart(symbol, interval)
		env.Loc = locNewYork
		switch {
		case in.Loc != nil:
			env.Loc = in.Loc
		case in.Future:
			env.Loc = locChicago
		}
	}
	env.Info = symbolInfo(symbol, interval)
	return env
}

// envAt is what a script finds around list as it is at now.
func (e *Engine) envAt(series provider.Series, list []provider.Bar, theme string, now time.Time) pine.Env {
	env := buildPineEnv(series.Symbol, series.Interval, list, theme)
	if n := len(list); n > 0 {
		_, env.LastClosed = e.Settled(series.Symbol, series.Interval, pine.BarEnd(env, list[n-1].T), now.UnixMilli())
	}
	return env
}

const dayMs = int64(86_400_000)

// closing gives when a bar of a series that opens at t is complete, both in
// Unix ms: at the end of its session if that comes before the next opening.
func closing(symbol, interval string) func(t int64) int64 {
	env := buildPineEnv(symbol, interval, nil, "")
	return func(t int64) int64 { return pine.BarEnd(env, t) }
}

// BarEnd is when the bar of a series that opens at t is complete.
func BarEnd(symbol, interval string, t int64) int64 { return closing(symbol, interval)(t) }

func utcMidnight(t int64) int64 {
	const day = int64(86_400_000)
	if t >= 0 {
		return t / day * day
	}
	return ((t - day + 1) / day) * day
}

// scriptPeriod is timeframe.period: "5S", "240", "1D" as "D", "3D", "W", "12M".
func scriptPeriod(size string) string {
	iv, ok := market.ParseInterval(size)
	if !ok {
		return "D"
	}
	n := strconv.Itoa(iv.N)
	switch iv.Unit {
	case 's':
		return n + "S"
	case 'm':
		return n
	case 'h':
		return strconv.Itoa(iv.N * 60)
	}
	unit := strings.ToUpper(string(iv.Unit))
	if iv.N == 1 {
		return unit
	}
	return n + unit
}
