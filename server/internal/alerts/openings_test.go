package alerts

import (
	"context"
	"math"
	"testing"
	"time"

	"chartwick/internal/fixture"
	"chartwick/internal/provider"
)

func utcMs(s string) int64 {
	t, err := time.Parse("2006-01-02T15:04Z", s)
	if err != nil {
		panic(err)
	}
	return t.UnixMilli()
}

// Of a long run of bars only some are there: the places of the others must be
// where they are in the whole run.
func TestOpenings(t *testing.T) {
	// The last weeks before the first holiday and short day the fixture has
	// otherwise than the exchange; the clocks change on 1 November.
	end := utcMs("2026-11-25T22:00Z")
	prov := fixture.New(time.UnixMilli(end), 0)
	for _, c := range []struct {
		symbol, interval string
		limit            int
	}{
		{"US:AAPL", "5m", 5000}, {"US:AAPL", "15m", 1500}, {"US:AAPL", "1h", 400}, {"US:AAPL", "4h", 100}, {"US:AAPL", "15m+eth", 3500},
		{"US:AAPL", "1d", 55}, {"US:AAPL", "1w", 60}, {"US:AAPL", "1M", 24}, {"CME:NQ", "15m", 5000}, {"CME:NQ", "1h", 1200}, {"CME:NQ", "1d", 55},
		{"BTCUSD", "1h", 1000}, {"BTCUSD", "1d", 300}, {"BTCUSD", "1M", 60},
	} {
		all, err := prov.Klines(context.Background(), c.symbol, c.interval, end, c.limit)
		if err != nil || len(all) < 24 {
			t.Fatalf("%s %s: %d bars, %v", c.symbol, c.interval, len(all), err)
		}
		i, k := len(all)/3, len(all)/2
		x := newAxis(all[i:k], provider.IntervalMs(c.interval))
		x.open = openingsOf(c.symbol, c.interval)
		wrong := 0
		for n, b := range all {
			if at := x.at(b.T); math.Abs(at-float64(n-i)) > 1e-6 && wrong < 3 {
				wrong++
				t.Errorf("%s %s: %s is at %v, want %d", c.symbol, c.interval, time.UnixMilli(b.T).UTC().Format(time.RFC3339), at, n-i)
			}
		}
	}
}

// The same as in the page's openings.test.ts.
func TestOpeningsOverChristmas(t *testing.T) {
	o := openingsOf("US:AAPL", "1h")
	friday := utcMs("2026-12-18T20:30Z")
	for at, want := range map[string]float64{
		"2026-12-19T12:00Z": 0, "2026-12-21T14:29Z": 0, "2026-12-21T14:30Z": 1, "2026-12-21T15:29Z": 1, "2026-12-28T14:30Z": 1 + 3*7 + 4,
	} {
		if v, ok := o.from(friday, utcMs(at)); !ok || math.Floor(v) != want {
			t.Errorf("%s: %v, %v; want %v", at, v, ok, want)
		}
	}
	if _, ok := o.from(friday, 9e14); ok {
		t.Error("a time in thirty thousand years has a place")
	}
	if openingsOf("BTCUSD", "1h") != nil || openingsOf("NO:SUCH", "1h") != nil {
		t.Error("openings where bars simply follow each other")
	}
}

// A line that ends tomorrow has the same price now as it will have when
// tomorrow's bars are there.
func TestLineAcrossTheNight(t *testing.T) {
	end := utcMs("2026-11-18T22:00Z")
	prov := fixture.New(time.UnixMilli(end), 0)
	all, err := prov.Klines(context.Background(), "US:AAPL", "5m", end, 200)
	if err != nil || len(all) != 200 {
		t.Fatal(len(all), err)
	}
	now, later := 110, 180 // of 78 bars a day
	line := Drawing{Shape: ShapeLine, Points: []Anchor{{all[100].T / 1000, 100}, {all[later].T / 1000, 180}}}
	x := newAxis(all[:now+1], 300_000)
	x.open = openingsOf("US:AAPL", "5m")
	early, _ := line.bounds(x, all[now].T)
	late, _ := line.bounds(newAxis(all, 300_000), all[now].T)
	if math.Abs(early-110) > 1e-6 || math.Abs(late-110) > 1e-6 {
		t.Errorf("%v before, %v after the night; want 110", early, late)
	}
}

// Prices wait while lines are judged: the days of old ones are counted before,
// each once however many lines there are, and not again at the next look.
func TestOldLinesAreCountedOnce(t *testing.T) {
	const hour = 3_600_000
	o, slow := openingsOf("US:AAPL", "1m"), openingsOf("US:AAPL", "1m")
	asked := map[int]int{}
	o.till.of = func(day int) int64 { asked[day]++; return o.count(day) }
	bar := utcMs("2026-12-16T15:30Z")
	for i := range int64(400) {
		o.from(bar, bar-(20*365*24+i)*hour)
		o.from(bar+i*60_000, bar+i*hour)
	}
	for day, n := range asked {
		if n != 1 {
			t.Fatalf("day %d was counted %d times", day, n)
		}
	}
	if len(asked) < 20*365 {
		t.Fatalf("%d days counted", len(asked))
	}
	for _, days := range []int{-400, -1, 0, 1, 90} {
		var want int64
		base := o.dayAt(bar)
		for d := min(base, base+days); d < max(base, base+days); d++ {
			want += slow.count(d)
		}
		if days < 0 {
			want = -want
		}
		if got := o.till.before(base+days) - o.till.before(base); got != want {
			t.Errorf("%d days on: %d bars, want %d", days, got, want)
		}
	}

	b := newBench(t)
	b.bars = flat(5, 100)
	b.create(on("US:SPY", "1m", TriggerBarClose, Condition{Left: price(), Op: OpCrossing, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{
		Shape: ShapeLine, Points: []Anchor{{testStart.AddDate(-1, 0, 0).Unix(), 90}, {testStart.Unix() + 86_400, 120}}}}}))
	b.judgeBars()
	var g *group
	for _, g = range b.groups {
	}
	lock := b.lockOf(g.series)
	b.look(context.Background(), g, lock, 0)
	first := lock.open
	if first == nil || len(first.till.earlier)+len(first.till.later) < 360 {
		t.Fatal("the days are left to be counted where prices wait")
	}
	if b.look(context.Background(), g, lock, 0); lock.open != first {
		t.Error("the days are counted anew with every look")
	}
}
