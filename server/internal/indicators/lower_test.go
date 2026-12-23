package indicators

import (
	"context"
	"math"
	"math/rand/v2"
	"testing"
	"time"

	"candle/market"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// scarce has five-minute bars as its shortest, and those only from a time on.
type scarce struct {
	fakeProvider
	five   []provider.Bar
	begin  int64 // of the five-minute bars a caller gets
	volume bool
}

func newScarce(now time.Time, begin int64, volume bool) *scarce {
	s := &scarce{begin: begin, volume: volume}
	r := rand.New(rand.NewPCG(1, 2))
	price := 100.0
	for t := now.AddDate(0, 0, -10).Truncate(time.Hour).UnixMilli(); t < now.UnixMilli(); t += 300_000 {
		b := provider.Bar{T: t, O: price}
		price = math.Round((price+float64(r.IntN(5)-2)/10)*10) / 10 // often as it was
		b.C, b.V = price, float64(1+r.IntN(1000))
		b.H, b.L = max(b.O, b.C), min(b.O, b.C)
		if !volume {
			b.V = 0
		}
		s.five = append(s.five, b)
	}
	return s
}

func (s *scarce) Klines(_ context.Context, _, interval string, end int64, limit int) ([]provider.Bar, error) {
	size := provider.IntervalMs(interval)
	if size < 300_000 {
		return nil, &market.NoBarsError{Interval: interval, Finest: "5m"}
	}
	var out []provider.Bar
	for _, b := range s.five {
		if end > 0 && b.T > end || size == 300_000 && b.T < s.begin {
			continue
		}
		if t := b.T - b.T%size; len(out) == 0 || out[len(out)-1].T != t {
			b.T = t
			out = append(out, b)
		} else {
			last := &out[len(out)-1]
			last.H, last.L, last.C, last.V = max(last.H, b.H), min(last.L, b.L), b.C, last.V+b.V
		}
	}
	return out[max(0, len(out)-limit):], nil
}

func scarceEngine(t *testing.T, s *scarce, now time.Time) *Engine {
	t.Helper()
	clock := func() time.Time { return now }
	store, err := bars.NewStore(s, bars.Config{Now: clock})
	if err != nil {
		t.Fatal(err)
	}
	mapper, _ := provider.LoadMapper("")
	return NewEngine(store, mapper, nil, Config{Now: clock})
}

// Up and down volume, its difference and their sum over the day are those of
// the five-minute bars; where these begin in the middle of an hour, that hour
// and all before it have no value.
func TestVolumeFromSmallerBars(t *testing.T) {
	now := time.Date(2026, 12, 22, 15, 30, 0, 0, time.UTC)
	begin := time.Date(2026, 12, 19, 7, 25, 0, 0, time.UTC).UnixMilli()
	s := newScarce(now, begin, true)
	eng := scarceEngine(t, s, now)
	run := func(id string) *RunResult {
		return plotsOf(t, eng, RunRequest{ID: id, Symbol: "BTCUSDT", TF: "1h", Limit: 200})
	}

	up, down := map[int64]float64{}, map[int64]float64{}
	last := math.NaN()
	for _, b := range s.five {
		if b.T < begin {
			continue
		}
		hour := (b.T - b.T%3_600_000) / 1000
		if b.C > b.O || b.C == b.O && b.C >= last {
			up[hour] += b.V
		} else {
			down[hour] += b.V
		}
		last = b.C
	}

	res := run("lib:up_down_volume")
	if want := (LowerBars{TF: "5m", From: begin / 1000, Volume: true}); res.Lower == nil || *res.Lower != want {
		t.Fatalf("from %+v", res.Lower)
	}
	whole, total, shown := begin/1000/3600*3600+3600, 0.0, 0
	cvd := run("lib:cvd").Candles[0]
	delta := run("lib:volume_delta").Candles[0]
	for i, at := range res.T {
		if at%86_400 == 0 {
			total = 0
		}
		got := []float64{res.Plots[0].Values[i], res.Plots[1].Values[i], res.Plots[2].Values[i], delta.C[i], cvd.C[i]}
		if at < whole {
			for k, v := range got {
				if !math.IsNaN(v) {
					t.Fatalf("value %d of %s is %g", k, time.Unix(at, 0).UTC(), v)
				}
			}
			continue
		}
		shown++
		d := up[at] - down[at]
		total += d
		for k, want := range []float64{up[at], -down[at], d, d, total} {
			if math.Abs(got[k]-want) > 1e-9 {
				t.Fatalf("value %d of %s is %g, not %g", k, time.Unix(at, 0).UTC(), got[k], want)
			}
		}
	}
	if shown != 80 {
		t.Errorf("%d hours with a value", shown)
	}
	if lu := BuildLiveUpdate("k", res, res); lu.Lower == nil {
		t.Error("a live update does not say where it is from")
	}
}

// A source without volume gives no values, not zeros.
func TestNoVolumeNoEstimate(t *testing.T) {
	now := time.Date(2026, 12, 22, 15, 30, 0, 0, time.UTC)
	eng := scarceEngine(t, newScarce(now, 0, false), now)
	res := plotsOf(t, eng, RunRequest{ID: "lib:up_down_volume", Symbol: "BTCUSDT", TF: "1h", Limit: 100})
	if res.Lower == nil || res.Lower.Volume {
		t.Errorf("from %+v", res.Lower)
	}
	for _, p := range res.Plots {
		for _, v := range p.Values {
			if !math.IsNaN(v) {
				t.Fatalf("%s is %g", p.Title, v)
			}
		}
	}
}

// A script of the user's own that asks for a minute is told that there is none.
func TestOwnScriptGetsTheBarsItAsksFor(t *testing.T) {
	now := time.Date(2026, 12, 22, 15, 30, 0, 0, time.UTC)
	eng := scarceEngine(t, newScarce(now, 0, true), now)
	src := "//@version=6\nindicator(\"x\")\nplot(array.size(request.security_lower_tf(syminfo.tickerid, \"1\", close)))"
	res, serr, err := eng.Run(context.Background(), RunRequest{Source: src, Symbol: "BTCUSDT", TF: "1h", Limit: 100})
	if err != nil || serr == nil {
		t.Errorf("%+v %v", res, err)
	}
}
