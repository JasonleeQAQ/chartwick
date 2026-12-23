package main

import (
	"context"
	"hash/fnv"
	"math"
	"math/rand/v2"
	"strconv"
	"time"

	"candle/market"
	"candle/pine"
)

const (
	minuteMs = int64(60_000)
	hourMs   = 60 * minuteMs
	dayMs    = 24 * hourMs
)

// chart is a series scripts run on: the last extra bars come one by one.
type chart struct {
	name  string
	bars  []market.Bar
	extra int
	env   pine.Env
	data  pine.Data
}

// walk is n bars of a price that wanders, those skip holds for left out.
func walk(seed uint64, n int, start, step int64, price, tick float64, skip func(t time.Time) bool) []market.Bar {
	r := rand.New(rand.NewPCG(seed, 7))
	round := func(v float64) float64 { return math.Round(v/tick) * tick }
	out := make([]market.Bar, 0, n)
	drift := 0.0
	for t := start; len(out) < n; t += step {
		if skip != nil && skip(time.UnixMilli(t)) {
			continue
		}
		if r.IntN(60) == 0 {
			drift = (r.Float64() - 0.5) * 0.006
		}
		o := price * (1 + (r.Float64()-0.5)*0.004)
		c := o * (1 + drift + (r.Float64()-0.5)*0.02)
		h := max(o, c) * (1 + r.Float64()*0.006)
		l := min(o, c) * (1 - r.Float64()*0.006)
		v := math.Floor(1000 + r.Float64()*5000)
		out = append(out, market.Bar{T: t, O: round(o), H: round(h), L: round(l), C: round(c), V: v, Buy: math.Floor(v * r.Float64())})
		price = c
	}
	return out
}

func newYork() *time.Location {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		return time.FixedZone("EST", -5*3600)
	}
	return loc
}

func env(period string, ms int64, loc *time.Location, ticker string) pine.Env {
	return pine.Env{
		ChartBG: pine.Pack(19, 23, 34, 255), ChartFG: pine.Pack(209, 212, 220, 255),
		Tick: 0.01, Ticker: ticker, IntervalMs: ms, Period: period, Loc: loc,
		DayOf: func(t int64) int64 {
			at := time.UnixMilli(t).In(loc)
			return time.Date(at.Year(), at.Month(), at.Day(), 0, 0, 0, 0, loc).UnixMilli()
		},
		Now: func() int64 { return 1_800_000_000_000 },
		// A busy machine must not decide where a script ends.
		MaxSteps: 3_000_000, MaxArrayElems: 3_000_000,
	}
}

// charts are the series every script runs on.
func charts() []chart {
	ny := newYork()
	weekend := func(t time.Time) bool { d := t.In(ny).Weekday(); return d == time.Saturday || d == time.Sunday }
	session := func(t time.Time) bool {
		at := t.In(ny)
		m := at.Hour()*60 + at.Minute()
		return weekend(t) || m < 570 || m >= 960
	}
	first := time.Date(2024, 1, 8, 9, 30, 0, 0, ny).UnixMilli()
	info := &pine.SymbolInfo{Type: "stock", Description: "Made up", Currency: "USD", Hours: "0930-1600", MinTick: 0.01,
		Numbers: map[string]float64{"target_price_high": 300, "target_price_average": 250.5, "target_price_low": 180.25}}

	daily := chart{name: "daily", bars: walk(1, 640, first-900*dayMs, dayMs, 100, 0.01, weekend), extra: 4, env: env("D", dayMs, ny, "US:TEST"), data: feed{}}
	daily.env.Info = info
	daily.env.VisibleFrom, daily.env.VisibleTo = daily.bars[500].T, daily.bars[620].T
	hourly := chart{name: "hourly", bars: walk(2, 1100, 1_700_000_000_000/hourMs*hourMs, hourMs, 25_000, 0.5, nil), extra: 6, env: env("60", hourMs, time.UTC, "TEST:COIN"), data: feed{}}
	// The sessions leave gaps, and there is nobody to ask for other data.
	minutes := chart{name: "minutes", bars: walk(3, 500, first, 5*minuteMs, 40, 0.01, session), extra: 3, env: env("5", 5*minuteMs, ny, "US:TEST")}
	minutes.env.Info = info
	// Prices so coarse that most are equal to others.
	ties := chart{name: "ties", bars: walk(4, 420, first, dayMs, 20, 1, weekend), extra: 3, env: env("D", dayMs, ny, "US:TIES"), data: feed{}}

	holes := chart{name: "na", bars: walk(5, 420, first/hourMs*hourMs, hourMs, 1.2, 0.0001, nil), extra: 3, env: env("60", hourMs, time.UTC, "FX:HOLES"), data: feed{}}
	holes.env.Tick = 0.0001
	for i := range holes.bars {
		b := &holes.bars[i]
		switch {
		case i%37 == 5:
			b.C = math.NaN()
		case i%41 == 7:
			b.O, b.H, b.L, b.C = math.NaN(), math.NaN(), math.NaN(), math.NaN()
		case i%29 == 3:
			b.V = 0
		case i%53 == 9:
			b.V = math.NaN()
		case i%31 == 11:
			b.O, b.H, b.L = b.C, b.C, b.C
		}
	}
	flat := chart{name: "flat", bars: walk(6, 260, first, dayMs, 10, 0.01, nil), extra: 2, env: env("D", dayMs, time.UTC, "TEST:FLAT"), data: feed{}}
	for i := range flat.bars {
		if b := &flat.bars[i]; i < 200 {
			*b = market.Bar{T: b.T, O: 10, H: 10, L: 10, C: 10}
		} else if i%7 == 0 {
			b.O, b.C = -b.O, -b.C
			b.L = min(b.O, b.C) - 1
		}
	}
	out := []chart{daily, hourly, minutes, ties, holes, flat}
	for _, n := range []int{1, 2, 7, 33} {
		short := chart{name: "short" + strconv.Itoa(n), bars: walk(uint64(10+n), n+2, first, 7*dayMs, 50, 0.01, nil), extra: 2, env: env("W", 7*dayMs, ny, "US:SHORT"), data: feed{}}
		out = append(out, short)
	}
	return out
}

// feed has every symbol but those named NONE, their bars made up of the name.
type feed struct{}

func seedOf(s string) uint64 {
	h := fnv.New64a()
	h.Write([]byte(s))
	return h.Sum64()
}

func (feed) Bars(_ context.Context, symbol, interval string, from, to int64, opt pine.BarOptions) ([]market.Bar, pine.SymbolInfo, error) {
	ms := map[string]int64{"D": dayMs, "1D": dayMs, "W": 7 * dayMs, "1W": 7 * dayMs, "M": 30 * dayMs, "1M": 30 * dayMs, "30S": 30_000}[interval]
	if n, err := strconv.ParseInt(interval, 10, 64); err == nil {
		ms = n * minuteMs
	}
	if symbol == "NONE" || ms == 0 {
		return nil, pine.SymbolInfo{}, pine.ErrNoSymbol
	}
	limit := int64(3000)
	if opt.Limit > 0 {
		limit = min(limit, int64(opt.Limit))
	}
	first := (from + ms - 1) / ms * ms
	if n := (to - first + ms - 1) / ms; n > limit {
		first += (n - limit) * ms
	}
	var out []market.Bar
	seed := seedOf(symbol + interval)
	for t := first; t < to; t += ms {
		r := rand.New(rand.NewPCG(seed, uint64(t/ms)))
		o := 100 * (1.5 + math.Sin(float64(t/ms)/17) + 0.02*r.Float64())
		c := o * (1 + 0.02*(r.Float64()-0.5))
		out = append(out, market.Bar{T: t, O: o, H: max(o, c) * 1.004, L: min(o, c) * 0.996, C: c, V: math.Floor(1000 * r.Float64())})
	}
	if len(out) == 0 {
		return nil, pine.SymbolInfo{}, pine.ErrNoSymbol
	}
	return out, pine.SymbolInfo{Currency: "EUR", MinTick: 0.01, Timezone: "UTC"}, nil
}

func (feed) Values(_ context.Context, q pine.ValueQuery) ([]pine.Value, error) {
	if q.Kind == "earnings" {
		return nil, pine.ErrNoSource
	}
	var out []pine.Value
	for t := q.From / (90 * dayMs) * (90 * dayMs); t < q.To; t += 90 * dayMs {
		out = append(out, pine.Value{T: t, V: 1 + math.Mod(float64(t/dayMs), 7)/10})
	}
	return out, nil
}
