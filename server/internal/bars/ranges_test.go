package bars

import (
	"cmp"
	"context"
	"math"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"chartwick/internal/provider"
)

// indexSource is a source of an index: the minutes of the newest session, with
// the prices seen in them while it is followed, and longer bars that go back for
// months and are made of the closes of the minutes.
type indexSource struct {
	shortSource
	seen bool
}

// SessionSeen says that every session was followed and right.
func (f *indexSource) SessionSeen(string, int64) (int64, float64, float64) {
	return 1, math.MaxFloat64, 0
}

func ofCloses(b provider.Bar) provider.Bar {
	b.H, b.L = max(b.O, b.C), min(b.O, b.C)
	return b
}

func (f *indexSource) Klines(_ context.Context, symbol, interval string, end int64, limit int) ([]provider.Bar, error) {
	f.asked++
	n := 0
	for n < len(f.all) && f.all[n].T <= f.now().UnixMilli() {
		n++
	}
	first := max(n-390, 0)
	today := slices.Clone(f.all[first:n])
	if !f.seen {
		for i := range today {
			today[i] = ofCloses(today[i])
		}
	}
	size, start := provider.IntervalMs(interval), provider.DayStart(symbol, interval)
	src := today
	if size > 60_000 {
		older := slices.Clone(f.all[:first])
		for i := range older {
			older[i].O, older[i].H, older[i].L = older[i].C, older[i].C, older[i].C
		}
		src = mergeBars(provider.GroupBars(older, size, start), provider.GroupBars(today, size, start))
	}
	if end > 0 {
		src = slices.DeleteFunc(src, func(b provider.Bar) bool { return b.T > end })
	}
	return src[max(len(src)-limit, 0):], nil
}

// What was seen of an index within its minutes stays, though the source's own
// bars of that day have less the next morning: in the bars of a chart that is
// opened every day, in those made of the minutes collected, and after a start.
func TestRangesSeenStay(t *testing.T) {
	now := time.Date(2026, 12, 7, 21, 0, 0, 0, newYork)
	clock := func() time.Time { return now }
	src := &indexSource{shortSource: shortSource{all: minuteDays(10), now: clock}}
	dir := t.TempDir()
	open := func() *Store {
		s, err := NewStore(src, Config{Dir: filepath.Join(dir, "bars"), Minutes: filepath.Join(dir, "minutes"), Now: clock})
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	s, ctx := open(), context.Background()
	c := &Collector{Store: s, Symbols: func() []string { return []string{"TVC:SPX"} }, Now: clock}
	from := time.Date(2026, 12, 9, 0, 0, 0, 0, newYork).UnixMilli() // followed since that day
	get := func(symbol, interval string) (before, since []provider.Bar) {
		t.Helper()
		r, err := s.Fetch(ctx, Query{Symbol: symbol, Interval: interval, Limit: MaxLimit})
		if err != nil {
			t.Fatal(err)
		}
		i := slices.IndexFunc(r.Bars, func(b provider.Bar) bool { return b.T >= from })
		return r.Bars[:i], r.Bars[i:]
	}
	for range 12 { // to Friday the 18th
		src.seen = now.UnixMilli() >= from
		c.round(ctx, map[string]int{})
		if src.seen {
			get("TVC:DJI", "5m") // on no list
			get("TVC:DJI", "1h")
		}
		now = now.AddDate(0, 0, 1)
	}
	src.seen = false
	want := func(symbol, interval string) []provider.Bar {
		all := hoursOfTrades(src.all, symbol, interval)
		all = all[slices.IndexFunc(all, func(b provider.Bar) bool { return b.T >= from }):]
		if interval != "1m" { // the opens are the source's own, of days that are over other ones
			told, _ := src.Klines(ctx, symbol, interval, 0, MaxLimit)
			for i := range all {
				all[i].O = told[slices.IndexFunc(told, func(b provider.Bar) bool { return b.T == all[i].T })].O
			}
		}
		return all
	}
	for _, when := range []string{"at the end", "after a start"} {
		for _, interval := range []string{"1m", "3m", "5m", "15m", "1h", "2h", "4h"} {
			before, since := get("TVC:SPX", interval)
			w := want("TVC:SPX", interval)
			if interval != "1m" { // the last may not be over, as far as the minutes tell
				since, w = since[:len(since)-1], w[:len(w)-1]
			}
			if !slices.Equal(since, w) {
				i := 0
				for i < min(len(since), len(w)) && since[i] == w[i] {
					i++
				}
				t.Errorf("%s, %s of the minutes kept: %d bars, want %d, not what was seen from %d on: %+v, want %+v", when, interval, len(since), len(w), i, since[min(i, len(since)-1)], w[min(i, len(w)-1)])
			}
			for _, b := range before {
				if b.H > max(b.O, b.C)+1 && interval == "1m" {
					t.Fatalf("%s: more than was seen: %+v", interval, b)
				}
			}
		}
		for _, interval := range []string{"5m", "1h"} {
			if _, since := get("TVC:DJI", interval); !slices.Equal(since, want("TVC:DJI", interval)) {
				t.Errorf("%s, %s looked at every day: a closed bar changed", when, interval)
			}
		}
		s.Flush()
		s = open()
	}
}

func TestKeepRanges(t *testing.T) {
	seen := provider.Bar{T: 1, O: 7000, H: 7012, L: 6991, C: 7005}
	day := func(from int64, high, low float64) func(int64) (int64, float64, float64) {
		return func(int64) (int64, float64, float64) { return from, high, low }
	}
	yesterday := keeping{size: 60_000, from: math.MaxInt64, mins: []int64{0, 60_001}, today: 2, over: 1, asked: 50, seen: day(50, 7012, 6991)}
	today, running, early, high, low, unknown := yesterday, yesterday, yesterday, yesterday, yesterday, yesterday
	today.today, running.over, early.asked = 1, 0, 49
	high.seen, low.seen, unknown.seen = day(50, 7011, 6991), day(50, 7012, 6992), day(0, 0, 0)
	for name, c := range map[string]struct {
		k         keeping
		got, want provider.Bar
	}{
		"of closes":                    {today, provider.Bar{T: 1, O: 7000, H: 7007, L: 6999, C: 7005, V: 5}, provider.Bar{T: 1, O: 7000, H: 7012, L: 6991, C: 7005, V: 5}},
		"a source that is a point off": {today, provider.Bar{T: 1, O: 7000, H: 7007, L: 6999, C: 7006}, provider.Bar{T: 1, O: 7000, H: 7012, L: 6991, C: 7006}},
		"another close":                {today, provider.Bar{T: 1, O: 7000, H: 7030, L: 6999, C: 7025}, provider.Bar{T: 1, O: 7000, H: 7030, L: 6999, C: 7025}},
		"a higher high is news":        {today, provider.Bar{T: 1, O: 7000, H: 7020, L: 6999, C: 7005}, provider.Bar{T: 1, O: 7000, H: 7020, L: 6991, C: 7005}},
		"a wider one":                  {today, provider.Bar{T: 1, O: 7000, H: 7020, L: 6980, C: 7005}, provider.Bar{T: 1, O: 7000, H: 7020, L: 6980, C: 7005}},
		"another bar":                  {today, provider.Bar{T: 2, O: 7000, H: 7007, L: 6999, C: 7005}, provider.Bar{T: 2, O: 7000, H: 7007, L: 6999, C: 7005}},
		"another open today":           {today, provider.Bar{T: 1, O: 7002, H: 7007, L: 6999, C: 7005}, provider.Bar{T: 1, O: 7002, H: 7007, L: 6999, C: 7005}},
		"another open of a day before": {yesterday, provider.Bar{T: 1, O: 7002, H: 7007, L: 6999, C: 7005}, provider.Bar{T: 1, O: 7002, H: 7012, L: 6991, C: 7005}},
		"and the bar was not over":     {running, provider.Bar{T: 1, O: 7002, H: 7007, L: 6999, C: 7005}, provider.Bar{T: 1, O: 7002, H: 7007, L: 6999, C: 7005}},
		"nor the session known":        {early, provider.Bar{T: 1, O: 7002, H: 7007, L: 6999, C: 7005}, provider.Bar{T: 1, O: 7002, H: 7007, L: 6999, C: 7005}},
		"its high is not the day's":    {high, provider.Bar{T: 1, O: 7002, H: 7007, L: 6999, C: 7005}, provider.Bar{T: 1, O: 7002, H: 7007, L: 6999, C: 7005}},
		"its low is not the day's":     {low, provider.Bar{T: 1, O: 7002, H: 7007, L: 6999, C: 7005}, provider.Bar{T: 1, O: 7002, H: 7007, L: 6999, C: 7005}},
		"nothing known of the day":     {unknown, provider.Bar{T: 1, O: 7002, H: 7007, L: 6999, C: 7005}, provider.Bar{T: 1, O: 7002, H: 7007, L: 6999, C: 7005}},
	} {
		got := []provider.Bar{c.got}
		if changed := keepRanges(got, []provider.Bar{seen}, c.k); got[0] != c.want || changed != (c.got != c.want) {
			t.Errorf("%s: %+v, want %+v", name, got[0], c.want)
		}
	}
}

// Switched off after a session, the bars kept go back to what the source has: the
// minutes noted and the longer bars that have them, and no others.
func TestRangesTakenOutAgain(t *testing.T) {
	now := time.Date(2026, 12, 7, 21, 0, 0, 0, newYork)
	clock := func() time.Time { return now }
	src := &indexSource{shortSource: shortSource{all: minuteDays(10), now: clock}, seen: true}
	dir := t.TempDir()
	open := func(cfg Config) *Store {
		cfg.Dir, cfg.Minutes, cfg.Now = filepath.Join(dir, "bars"), filepath.Join(dir, "minutes"), clock
		s, err := NewStore(src, cfg)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	ctx := context.Background()
	get := func(s *Store, interval string) []provider.Bar {
		t.Helper()
		r, err := s.Fetch(ctx, Query{Symbol: "TVC:SPX", Interval: interval, Limit: MaxLimit})
		if err != nil {
			t.Fatal(err)
		}
		return r.Bars
	}
	s := open(Config{})
	for range 3 { // Monday to Wednesday
		(&Collector{Store: s, Symbols: func() []string { return []string{"TVC:SPX"} }, Now: clock}).round(ctx, map[string]int{})
		get(s, "5m")
		now = now.AddDate(0, 0, 1)
	}
	was := map[string][]provider.Bar{"1m": get(s, "1m"), "5m": get(s, "5m")}
	s.Flush()

	// Only Wednesday and Thursday are known as noted: Monday and Tuesday are, say,
	// of a source that has the prices between.
	wed := time.Date(2026, 12, 9, 0, 0, 0, 0, newYork).UnixMilli()
	noted := slices.DeleteFunc(slices.Clone(src.all), func(b provider.Bar) bool { return b.T < wed })
	src.seen = false
	for _, when := range []string{"at once", "after another start"} {
		s = open(Config{NoRanges: true, Noted: map[string][]provider.Bar{"TVC:SPX": noted}})
		for _, interval := range []string{"1m", "5m"} {
			narrower := 0
			for i, b := range get(s, interval) {
				a := was[interval][i]
				switch {
				case b.T != a.T || b.C != a.C || b.V != a.V:
					t.Fatalf("%s, %s: another bar: %+v, was %+v", when, interval, b, a)
				case b.T < wed && b != a:
					t.Fatalf("%s, %s: one from before was changed: %+v, was %+v", when, interval, b, a)
				case b.T >= wed && interval == "1m" && b != ofCloses(b):
					t.Fatalf("%s: not as the source has it: %+v", when, b)
				case b.T >= wed && (b.H < a.H || b.L > a.L):
					narrower++
				}
			}
			if narrower < 60 {
				t.Errorf("%s, %s: only %d bars went back", when, interval, narrower)
			}
		}
		s.Flush()
	}
}

// liveIndex is an index while it trades: its minutes with the prices seen, longer
// bars made of them at the same moment, and the minutes whose prices were taken back.
type liveIndex struct {
	provider.Provider
	mins []provider.Bar
	from int64 // 0 none
	back []int64
}

func (f *liveIndex) Klines(_ context.Context, symbol, interval string, end int64, limit int) ([]provider.Bar, error) {
	out := provider.GroupBars(slices.Clone(f.mins), provider.IntervalMs(interval), provider.DayStart(symbol, interval))
	if end > 0 {
		return nil, nil
	}
	return out[max(len(out)-limit, 0):], nil
}

func (f *liveIndex) Doubted(string) (int64, []int64) {
	return cmp.Or(f.from, math.MaxInt64), f.back
}

// The minutes kept can know a price that the longer bars missed. It goes into
// those that are loaded, but not into one that was followed and is over: an alert
// at its close may have been judged.
func TestAClosedBarTakesNothingOfTheMinutes(t *testing.T) {
	at := time.Date(2026, 12, 21, 10, 0, 0, 0, newYork)
	now := at
	src := &liveIndex{}
	for i := range int64(30) {
		src.mins = append(src.mins, provider.Bar{T: at.UnixMilli() + (i-30)*60_000, O: 7000, H: 7001, L: 6999, C: 7000, V: 1})
	}
	dir := t.TempDir()
	open := func() *Store {
		s, err := NewStore(src, Config{Dir: filepath.Join(dir, "bars"), Minutes: filepath.Join(dir, "minutes"), Now: func() time.Time { return now }})
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	s := open()
	get := func(interval string, t0 int64) provider.Bar {
		t.Helper()
		r, err := s.Fetch(context.Background(), Query{Symbol: "TVC:SPX", Interval: interval, Limit: 100})
		if err != nil {
			t.Fatal(err)
		}
		i := slices.IndexFunc(r.Bars, func(b provider.Bar) bool { return b.T == t0 })
		if i < 0 {
			t.Fatalf("%s: no bar", interval)
		}
		return r.Bars[i]
	}
	bar := at.UnixMilli()
	for sec := 0; sec < 25*60; sec += 5 {
		now = at.Add(time.Duration(sec) * time.Second)
		if sec%60 == 0 {
			src.mins = append(src.mins, provider.Bar{T: now.UnixMilli(), O: 7000, H: 7001, L: 6999, C: 7000, V: 1})
		}
		if sec == 65 { // for a moment one of its minutes has more, and only that series looks
			src.mins[len(src.mins)-1].H = 7009
			if b := get("1m", bar+60_000); b.H != 7009 {
				t.Fatalf("%+v", b)
			}
			src.mins[len(src.mins)-1].H = 7001
			continue
		}
		if b := get("5m", bar); b.H != 7001 && sec > 330 {
			t.Fatalf("%d seconds after its end the bar became %+v", sec-300, b)
		}
		get("1m", bar)
	}
	s.Flush()
	s = open()
	now = now.Add(20 * time.Minute)
	if b := get("5m", bar); b.H != 7001 {
		t.Errorf("after a start it became %+v", b)
	}
	if b := get("15m", bar); b.H != 7009 {
		t.Errorf("a series loaded now has all that is known: %+v", b)
	}
}

// Where prices were taken back the source is right, not the bar kept, for the
// minute and for the longer bars that have it; all others keep what was seen.
func TestTakenBackTheSourceIsRight(t *testing.T) {
	at := time.Date(2026, 12, 21, 10, 0, 0, 0, newYork)
	now := at.Add(11*time.Minute + 10*time.Second)
	src := &liveIndex{}
	for i := range int64(12) {
		src.mins = append(src.mins, provider.Bar{T: at.UnixMilli() + i*60_000, O: 7000, H: 7004, L: 6996, C: 7000, V: 1})
	}
	wrong := at.UnixMilli() + 10*60_000
	src.mins[10].L = 6900
	s, err := NewStore(src, Config{Dir: t.TempDir(), Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	get := func(interval string) []provider.Bar {
		t.Helper()
		r, err := s.Fetch(context.Background(), Query{Symbol: "TVC:SPX", Interval: interval, Limit: 100})
		if err != nil || len(r.Bars) == 0 {
			t.Fatalf("%v %v", r.Bars, err)
		}
		return r.Bars
	}
	for _, interval := range []string{"1m", "5m"} {
		get(interval)
	}
	for i := range src.mins { // the source has the closes alone now
		src.mins[i].H, src.mins[i].L = 7000, 7000
	}
	src.back = []int64{wrong}
	now = now.Add(20 * time.Second)
	for _, b := range get("1m") {
		if low := map[bool]float64{true: 7000, false: 6996}[b.T == wrong]; b.L != low {
			t.Errorf("1m: %+v, want a low of %v", b, low)
		}
	}
	five := get("5m")
	if a, b := five[1], five[2]; a.L != 6996 || b.T != wrong || b.L != 7000 {
		t.Errorf("5m: %+v %+v", a, b)
	}

	// Nor is anything kept preferred while a session's prices may not be its own.
	src.mins[11].O, src.mins[11].L = 6900, 6900
	now = now.Add(6 * time.Second)
	if b := get("1m")[11]; b.L != 6900 {
		t.Fatalf("the case is not made: %+v", b)
	}
	src.mins[11].O, src.mins[11].L = 7000, 7000
	src.from = src.mins[11].T
	now = now.Add(6 * time.Second)
	if b := get("1m")[11]; b.O != 7000 || b.L != 7000 {
		t.Errorf("%+v, the source has it right", b)
	}
}

// Another source of an index counts its volumes in another way. That is no split: the
// older bars take the volumes, and keep their prices.
func TestAnIndexHasNoSplits(t *testing.T) {
	at := time.Date(2026, 12, 21, 10, 0, 0, 0, newYork)
	now := at.Add(time.Hour)
	bar := func(i int64, more, volume float64) provider.Bar {
		return provider.Bar{T: at.UnixMilli() + i*60_000, O: 7000, H: 7004 + more, L: 6996, C: 7001, V: volume}
	}
	for symbol, want := range map[string]float64{"TVC:SPX": 7001, "US:SPY": 7001.3} {
		src := &liveIndex{}
		for i := range int64(60) {
			src.mins = append(src.mins, bar(i, 0, 2000))
		}
		now = at.Add(time.Hour)
		s, err := NewStore(src, Config{Dir: t.TempDir(), Now: func() time.Time { return now }})
		if err != nil {
			t.Fatal(err)
		}
		get := func() []provider.Bar {
			t.Helper()
			r, err := s.Fetch(context.Background(), Query{Symbol: symbol, Interval: "1m", Limit: 100})
			if err != nil {
				t.Fatal(err)
			}
			return r.Bars
		}
		get()
		src.mins = nil
		for i := int64(30); i < 63; i++ {
			src.mins = append(src.mins, bar(i, 0.6, 20_000))
		}
		now = now.Add(3 * time.Minute)
		got := get()
		if len(got) != 63 || got[0].V != 20_000 || math.Abs(got[0].C-want) > 0.01 {
			t.Errorf("%s: %d bars, the first %+v, want a close of %v", symbol, len(got), got[0], want)
		}
	}
}
