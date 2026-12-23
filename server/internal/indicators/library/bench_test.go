package library

import (
	"context"
	"math"
	"math/rand/v2"
	"slices"
	"sort"
	"sync"
	"syscall"
	"testing"
	"time"

	"candle/market"
	"candle/pine"
)

// The library on the longest series the server runs, 20,000 bars: from
// nothing, a tick of the newest bar, and a bar that closes and the next one
// that opens. cpu-ms/op is processor time, the collector's included, which a
// busy machine does not stretch as it does the time on the clock.

const longest = 20_000

func benchFixture(n int) fixture {
	r := rand.New(rand.NewPCG(20, 1))
	bars := make([]market.Bar, n)
	price, drift := 100.0, 0.0
	cent := func(v float64) float64 { return math.Round(v*100) / 100 }
	for i := range bars {
		if i%50 == 0 {
			drift = (r.Float64() - 0.5) * 0.004
			drift -= math.Log(price/100) * 0.002 // it stays near 100
		}
		o := price
		c := o * (1 + drift + (r.Float64()-0.5)*0.02)
		h, l := max(o, c)*(1+r.Float64()*0.005), min(o, c)*(1-r.Float64()*0.005)
		bars[i] = market.Bar{T: 1_600_000_000_000/hourMs*hourMs + int64(i)*hourMs, O: cent(o), H: cent(h), L: cent(l), C: cent(c), V: math.Floor(1000 + 4000*r.Float64())}
		price = c
	}
	return fixture{"bench", bars, pine.Env{
		ChartBG: pine.Pack(19, 23, 34, 255), ChartFG: pine.Pack(209, 212, 220, 255), Tick: 0.01, Ticker: "TEST:SYNTH",
		IntervalMs: hourMs, Period: "60", Loc: time.UTC, LastClosed: false, DayOf: func(t int64) int64 { return t / dayMs * dayMs },
	}}
}

func processorTime() time.Duration {
	var u syscall.Rusage
	if syscall.Getrusage(syscall.RUSAGE_SELF, &u) != nil {
		return 0
	}
	return time.Duration(u.Utime.Nano() + u.Stime.Nano())
}

// askedOnce is a source that makes the bars of a market up once: what is
// measured is the engine.
type askedOnce struct {
	source
	mu    sync.Mutex // several are asked for at a time
	known map[string][]market.Bar
}

func (a *askedOnce) Bars(ctx context.Context, symbol, interval string, from, to int64, opts pine.BarOptions) ([]market.Bar, pine.SymbolInfo, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	key := symbol + " " + interval
	bars, ok := a.known[key]
	if !ok {
		var err error
		if bars, _, err = a.source.Bars(ctx, symbol, interval, math.MinInt64, math.MaxInt64, opts); err != nil {
			return nil, pine.SymbolInfo{}, err
		}
		a.known[key] = bars
	}
	at := func(t int64) int { return sort.Search(len(bars), func(i int) bool { return bars[i].T >= t }) }
	i, j := at(from), at(to)
	return bars[i:j:j], pine.SymbolInfo{Timezone: a.f.env.Loc.String()}, nil
}

// benchRun is a run on f's bars that goes on from m, unless that is nil.
type benchRun func(m *pine.Machine, f fixture) *pine.Machine

func benchLibrary(b *testing.B, start func(run benchRun, f fixture) (once func())) {
	f := benchFixture(longest)
	for _, e := range All() {
		b.Run(e.ID, func(b *testing.B) {
			s, err := pine.Compile(e.Pine)
			if err != nil {
				b.Fatal(err)
			}
			f := f
			f.bars = slices.Clone(f.bars)
			requests := pine.Requests{Data: &askedOnce{source: source{f}, known: map[string][]market.Bar{}}}
			once := start(func(m *pine.Machine, f fixture) *pine.Machine {
				if m = s.RunData(context.Background(), m, f.bars, nil, 0, f.env, requests); m.Err != nil {
					b.Fatal(m.Err)
				}
				return m
			}, f)
			b.ReportAllocs()
			b.ResetTimer()
			cpu := processorTime()
			for b.Loop() {
				once()
			}
			b.ReportMetric(float64((processorTime()-cpu).Microseconds())/1000/float64(b.N), "cpu-ms/op")
		})
	}
}

func BenchmarkLibraryFull(b *testing.B) {
	benchLibrary(b, func(run benchRun, f fixture) func() {
		run(nil, f) // asks for the bars
		return func() { run(nil, f) }
	})
}

func BenchmarkLibraryTick(b *testing.B) {
	benchLibrary(b, func(run benchRun, f fixture) func() {
		m, last := run(nil, f), &f.bars[len(f.bars)-1]
		at, k := last.C, 0
		return func() {
			k++
			last.C = at + float64(k%5)*0.01
			last.H, last.L = max(last.H, last.C), min(last.L, last.C)
			m = run(m, f)
		}
	})
}

func BenchmarkLibraryClose(b *testing.B) {
	benchLibrary(b, func(run benchRun, f fixture) func() {
		all, n := f.bars, longest-1000
		f.bars = all[:n]
		m := run(nil, f)
		return func() {
			f.env.LastClosed = true
			m = run(m, f)
			if n++; n > len(all) { // the chart is full: begin again, a run in a thousand
				n, m = longest-1000, nil
			}
			f.bars, f.env.LastClosed = all[:n], false
			m = run(m, f)
		}
	})
}
