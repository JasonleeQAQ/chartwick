package bars

import (
	"context"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"chartwick/internal/provider"
)

// closesSource is Sina with one of the younger shares: its bars of a minute are
// of the trades, and so are the longer ones of the last sessions. The older are
// made of the closes of their minutes.
type closesSource struct{ shortSource }

func (f *closesSource) Klines(_ context.Context, symbol, interval string, end int64, limit int) ([]provider.Bar, error) {
	f.asked++
	n := 0
	for n < len(f.all) && f.all[n].T <= f.now().UnixMilli() {
		n++
	}
	size, first := provider.IntervalMs(interval), max(n-f.keeps, 0)
	src := slices.Clone(f.all[:n])
	if size == 60_000 {
		src = src[first:]
	} else {
		start := provider.DayStart(symbol, interval)
		made := provider.GroupBars(src[first:], size, start)
		if made[0].T < src[first].T {
			made = made[1:]
		}
		for i := range src {
			b := &src[i]
			b.O, b.H, b.L = b.C, b.C, b.C
		}
		src = provider.GroupBars(src, size, start)
		src = mergeBars(src, made)
	}
	if end > 0 {
		src = slices.DeleteFunc(src, func(b provider.Bar) bool { return b.T > end })
	}
	return src[max(len(src)-limit, 0):], nil
}

func hoursOfTrades(src []provider.Bar, symbol, interval string) []provider.Bar {
	return provider.GroupBars(slices.Clone(src), provider.IntervalMs(interval), provider.DayStart(symbol, interval))
}

// A bar that has closed stays what it was, whoever looks when: with a chart
// opened every day, and with one that was not opened for a week while the
// minutes were collected.
func TestAClosedBarStays(t *testing.T) {
	now := time.Date(2026, 12, 7, 21, 0, 0, 0, newYork)
	clock := func() time.Time { return now }
	src := &closesSource{shortSource{all: minuteDays(10), keeps: 1023, now: clock}}
	dir := t.TempDir()
	open := func() *Store {
		s, err := NewStore(src, Config{Dir: filepath.Join(dir, "bars"), Minutes: filepath.Join(dir, "minutes"), Now: clock})
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	s, ctx := open(), context.Background()
	c := &Collector{Store: s, Symbols: func() []string { return []string{"US:RKLB"} }, Now: clock}
	get := func(symbol, interval string) []provider.Bar {
		t.Helper()
		r, err := s.Fetch(ctx, Query{Symbol: symbol, Interval: interval, Limit: MaxLimit})
		if err != nil {
			t.Fatal(err)
		}
		return r.Bars
	}
	for range 12 { // to Friday the 18th
		c.round(ctx, map[string]int{})
		for _, interval := range []string{"5m", "1h", "4h"} {
			get("US:HOOD", interval) // on no list: nothing but its charts is kept
		}
		now = now.AddDate(0, 0, 1)
	}
	for range 2 {
		for _, interval := range []string{"5m", "15m", "1h", "2h", "4h"} {
			if got, want := get("US:RKLB", interval), hoursOfTrades(src.all, "US:RKLB", interval); !slices.Equal(got, want) {
				t.Errorf("%s of the minutes kept: %d bars, not the %d of the trades", interval, len(got), len(want))
			}
		}
		for _, interval := range []string{"5m", "1h", "4h"} {
			if got, want := get("US:HOOD", interval), hoursOfTrades(src.all, "US:HOOD", interval); !slices.Equal(got, want) {
				t.Errorf("%s looked at every day: a closed bar changed", interval)
			}
		}
		s.Flush()
		s = open() // and after a start
	}
}

func TestKeepTrades(t *testing.T) {
	right := provider.Bar{T: 1, O: 10, H: 12, L: 9, C: 11, V: 5000}
	closes := provider.Bar{T: 1, O: 10.4, H: 11.5, L: 9.5, C: 11, V: 5000}
	for name, c := range map[string]struct{ got, want provider.Bar }{
		"the same prices": {closes, right},
		"after a split of two for one": {
			provider.Bar{T: 1, O: 5.2, H: 5.75, L: 4.75, C: 5.5, V: 10000}, provider.Bar{T: 1, O: 5, H: 6, L: 4.5, C: 5.5, V: 10000}},
		"another close is a correction": {provider.Bar{T: 1, O: 10.4, H: 12.5, L: 9.5, C: 12.4, V: 5000}, provider.Bar{T: 1, O: 10.4, H: 12.5, L: 9.5, C: 12.4, V: 5000}},
		"more was traded":               {provider.Bar{T: 1, O: 10.4, H: 11.5, L: 9.5, C: 11, V: 5100}, provider.Bar{T: 1, O: 10.4, H: 11.5, L: 9.5, C: 11, V: 5100}},
		"a higher high is news":         {provider.Bar{T: 1, O: 10, H: 12.5, L: 9, C: 11, V: 5000}, provider.Bar{T: 1, O: 10, H: 12.5, L: 9, C: 11, V: 5000}},
		"another bar":                   {provider.Bar{T: 2, O: 10.4, H: 11.5, L: 9.5, C: 11, V: 5000}, provider.Bar{T: 2, O: 10.4, H: 11.5, L: 9.5, C: 11, V: 5000}},
	} {
		got := []provider.Bar{c.got}
		if changed := keepTrades(got, []provider.Bar{right}); got[0] != c.want || changed != (c.got != c.want) {
			t.Errorf("%s: %+v, want %+v", name, got[0], c.want)
		}
	}
}

// A future's day began where its quote said while it went on; the list has the
// close before in its place when the day is over.
func TestAFuturesOpenStays(t *testing.T) {
	const day = int64(86_400_000)
	known := []provider.Bar{{T: day, O: 100, H: 110, L: 90, C: 105}, {T: 2 * day, O: 107, H: 112, L: 101, C: 104}, {T: 3 * day, O: 104, H: 109, L: 99, C: 108}, {T: 5 * day, O: 99, H: 109, L: 99, C: 108}}
	for name, c := range map[string]struct {
		got  provider.Bar
		want float64
	}{
		"the close before":            {provider.Bar{T: 2 * day, O: 105, H: 112, L: 101, C: 104.5}, 107},
		"a higher high is news":       {provider.Bar{T: 2 * day, O: 105, H: 113, L: 101, C: 104.5}, 105},
		"what was kept is no better":  {provider.Bar{T: 3 * day, O: 106, H: 109, L: 99, C: 108}, 106},
		"kept at the edge of the day": {provider.Bar{T: 5 * day, O: 103, H: 109, L: 99, C: 108}, 103},
		"none before it to tell by":   {provider.Bar{T: day, O: 101, H: 110, L: 90, C: 105}, 101},
		"a new day":                   {provider.Bar{T: 4 * day, O: 108, H: 109, L: 99, C: 108}, 108},
	} {
		got := []provider.Bar{c.got}
		if keepOpens(got, known); got[0].O != c.want {
			t.Errorf("%s: %g, want %g", name, got[0].O, c.want)
		}
	}
}

// daySource has the days of a share, and may tell another high of the last one.
type daySource struct {
	provider.Provider
	bars []provider.Bar
}

func (f *daySource) Klines(_ context.Context, _, _ string, end int64, limit int) ([]provider.Bar, error) {
	list := slices.Clone(f.bars)
	if end > 0 {
		list = slices.DeleteFunc(list, func(b provider.Bar) bool { return b.T > end })
	}
	return list[max(len(list)-limit, 0):], nil
}

// In the evening a day is put together with the quote, which may have a print
// that never counted. The list of the next day corrects it, and has the last word.
func TestADayThatIsCorrected(t *testing.T) {
	now := time.Date(2026, 12, 16, 21, 0, 0, 0, newYork)
	src := &daySource{}
	for d := time.Date(2026, 11, 30, 0, 0, 0, 0, newYork); !d.After(now); d = d.AddDate(0, 0, 1) {
		if w := d.Weekday(); w != time.Saturday && w != time.Sunday {
			src.bars = append(src.bars, provider.Bar{T: d.UnixMilli(), O: 100, H: 101.2, L: 99, C: 100.5, V: 1e6})
		}
	}
	last := len(src.bars) - 1
	src.bars[last].H, src.bars[last].L = 130, 80
	dir := t.TempDir()
	for i, want := range []float64{130, 101.2, 101.2} {
		s, err := NewStore(src, Config{Dir: dir, Now: func() time.Time { return now }})
		if err != nil {
			t.Fatal(err)
		}
		r, err := s.Fetch(context.Background(), Query{Symbol: "US:HOOD", Interval: "1d", Limit: 100})
		if err != nil {
			t.Fatal(err)
		}
		if b := r.Bars[last]; b.H != want {
			t.Errorf("look %d: high %v, low %v, want %v", i+1, b.H, b.L, want)
		}
		src.bars[last].H, src.bars[last].L = 101.2, 99
		now = now.Add(13 * time.Hour)
	}
}
