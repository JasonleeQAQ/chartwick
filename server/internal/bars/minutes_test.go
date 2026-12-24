package bars

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"chartwick/internal/provider"
)

// shortSource has the last bars of a minute only, as Sina has, and makes the
// longer ones of them.
type shortSource struct {
	provider.Provider
	all   []provider.Bar
	keeps int
	now   func() time.Time
	asked int
	down  bool
	empty bool
}

func (f *shortSource) Klines(_ context.Context, symbol, interval string, end int64, limit int) ([]provider.Bar, error) {
	f.asked++
	if f.down {
		return nil, errors.New("down")
	}
	if f.empty {
		return nil, nil
	}
	n := 0
	for n < len(f.all) && f.all[n].T <= f.now().UnixMilli() {
		n++
	}
	src := f.all[max(n-f.keeps, 0):n]
	size := provider.IntervalMs(interval)
	out := provider.GroupBars(src, size, provider.DayStart(symbol, interval))
	if len(src) > 0 && out[0].T < src[0].T {
		out = out[1:]
	}
	if end > 0 {
		out = slices.DeleteFunc(out, func(b provider.Bar) bool { return b.T > end })
	}
	return slices.Clone(out[max(len(out)-limit, 0):]), nil
}

// minuteDays are the regular minutes of weekdays from 7 December 2026.
func minuteDays(days int) []provider.Bar {
	var out []provider.Bar
	for d := time.Date(2026, 12, 7, 9, 30, 0, 0, newYork); days > 0; d = d.AddDate(0, 0, 1) {
		if d.Weekday() == time.Saturday || d.Weekday() == time.Sunday {
			continue
		}
		days--
		for m := range 390 {
			p := 100 + float64(len(out)%977)/10
			out = append(out, provider.Bar{T: d.Add(time.Duration(m) * time.Minute).UnixMilli(), O: p, H: p + 1, L: p - 1, C: p + .5, V: 10})
		}
	}
	return out
}

func TestMinutesGrowDayByDay(t *testing.T) {
	now := time.Date(2026, 12, 9, 21, 0, 0, 0, newYork)
	clock := func() time.Time { return now }
	src := &shortSource{all: minuteDays(10), keeps: 1023, now: clock}
	dir := t.TempDir()
	open := func() *Store {
		s, err := NewStore(src, Config{Dir: filepath.Join(dir, "bars"), Minutes: filepath.Join(dir, "minutes"), Now: clock, MaxDiskFiles: 2})
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	s := open()
	c := &Collector{Store: s, Symbols: func() []string { return []string{"US:NVDA", "BINANCE:BTCUSDT"} }, Now: clock}
	ctx := context.Background()
	for day := range 10 { // 9 to 18 December
		if day > 0 {
			now = now.AddDate(0, 0, 1)
		}
		weekend := now.Weekday() == time.Saturday || now.Weekday() == time.Sunday
		want := 1
		if weekend {
			want = 0
		}
		if got := c.round(ctx, map[string]int{}); got != want {
			t.Fatalf("%s: %d symbols asked for, want %d", now.Format("Mon 2"), got, want)
		}
		if got := c.round(ctx, map[string]int{}); got != 0 {
			t.Fatalf("%s: asked again the same evening", now.Format("Mon 2"))
		}
	}
	// 18 December is the tenth day; the source had two and a half on the third.
	kept := s.Cached("US:NVDA", minutesOf("US:NVDA"), MaxLimit)
	whole := 7*390 + 1023
	if len(kept) != whole {
		t.Fatalf("%d minutes kept, want %d", len(kept), whole)
	}

	// Other sizes begin where the minutes do, as if the source had them all.
	for _, interval := range []string{"1m", "3m", "15m"} {
		r, err := s.Fetch(ctx, Query{Symbol: "US:NVDA", Interval: interval, Limit: MaxLimit})
		if err != nil {
			t.Fatal(err)
		}
		want := provider.GroupBars(src.all[len(src.all)-whole:], provider.IntervalMs(interval), provider.DayStart("US:NVDA", interval))
		if want[0].T < kept[0].T {
			want = want[1:]
		}
		if !slices.Equal(r.Bars, want) || r.More {
			t.Errorf("%s: %d bars, more %v, want %d", interval, len(r.Bars), r.More, len(want))
		}
	}

	// Many other files do not push the minutes out, and they are there again
	// after a start.
	for _, sym := range []string{"US:A", "US:B", "US:C"} {
		if _, err := s.Fetch(ctx, Query{Symbol: sym, Interval: "1d"}); err != nil {
			t.Fatal(err)
		}
	}
	if got := open().Cached("US:NVDA", minutesOf("US:NVDA"), MaxLimit); len(got) != whole {
		t.Errorf("%d minutes after a start, want %d", len(got), whole)
	}
}

func TestMinutesOfBefore(t *testing.T) {
	now := time.Date(2026, 12, 9, 21, 0, 0, 0, newYork)
	clock := func() time.Time { return now }
	src := &shortSource{all: minuteDays(10), keeps: 1023, now: clock}
	dir := t.TempDir()
	bars, minutes := filepath.Join(dir, "bars"), filepath.Join(dir, "minutes")
	old, err := NewStore(src, Config{Dir: bars, Now: clock})
	if err != nil {
		t.Fatal(err)
	}
	key := minutesOf("US:NVDA")
	if _, err := old.Fetch(context.Background(), Query{Symbol: "US:NVDA", Interval: key, Limit: MaxLimit}); err != nil {
		t.Fatal(err)
	}
	now = now.AddDate(0, 0, 6) // nothing was fetched for four days of trading
	s, err := NewStore(src, Config{Dir: bars, Minutes: minutes, Now: clock})
	if err != nil {
		t.Fatal(err)
	}
	c := &Collector{Store: s, Symbols: func() []string { return []string{"US:NVDA"} }, Now: clock}
	if c.round(context.Background(), map[string]int{}) != 1 {
		t.Error("not taken over")
	}
	if got := s.Cached("US:NVDA", key, MaxLimit); len(got) != 2*1023 {
		t.Errorf("%d minutes, want those of before and the new ones", len(got))
	}
	if files, _ := os.ReadDir(minutes); len(files) != 1 {
		t.Errorf("%d files of minutes, want 1", len(files))
	}
}

func TestMinutesThatDoNotMeetStayApart(t *testing.T) {
	all := minuteDays(10)
	start := provider.DayStart("US:NVDA", "3m")
	late := provider.GroupBars(all[8*390:], 180_000, start)
	e := &cacheEntry{key: cacheKey{symbol: "US:NVDA", interval: "3m"}, bars: late, atStart: true}
	if got := grownFrom(madeOf(slices.Clone(all[:2*390]), e, 180_000), e); got != nil {
		t.Errorf("%d bars, with six days missing between them", len(got))
	}
	halved := slices.Clone(late)
	for i := range halved {
		b := &halved[i]
		b.O, b.H, b.L, b.C = b.O/2, b.H/2, b.L/2, b.C/2
	}
	e.bars = halved
	got := grownFrom(madeOf(slices.Clone(all), e, 180_000), e)
	if len(got) != 10*130 {
		t.Fatalf("%d bars, want 1300", len(got))
	}
	if first := all[0].O / 2; got[0].O != first {
		t.Errorf("first bar opens at %v after a split, want %v", got[0].O, first)
	}
}

func TestCollectDue(t *testing.T) {
	at := func(day, hour, minute int) time.Time { return time.Date(2026, 12, day, hour, minute, 0, 0, newYork) }
	for _, c := range []struct {
		now   time.Time
		twice bool
		want  time.Time
	}{
		{at(23, 20, 14), false, at(22, 20, 15)},
		{at(23, 20, 15), false, at(23, 20, 15)},
		{at(23, 9, 0), true, at(23, 8, 15)},
		{at(23, 8, 0), true, at(22, 20, 15)},
		{at(27, 12, 0), true, at(25, 20, 15)}, // a Sunday
		{at(28, 8, 0), false, at(25, 20, 15)},
	} {
		if got := collectDue(c.now, c.twice); !got.Equal(c.want) {
			t.Errorf("%s, twice %v: %s, want %s", c.now, c.twice, got, c.want)
		}
	}
}

// keptFor is a store with the minutes of the days up to now of its source.
func keptFor(t *testing.T, symbol string, src *shortSource, now *time.Time) (*Store, string) {
	t.Helper()
	src.now = func() time.Time { return *now }
	dir := t.TempDir()
	s, err := NewStore(src, Config{Dir: filepath.Join(dir, "bars"), Minutes: filepath.Join(dir, "minutes"), Now: src.now})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.collect(context.Background(), symbol); err != nil {
		t.Fatal(err)
	}
	return s, dir
}

func TestSplitKeepsTheMinutes(t *testing.T) {
	now := time.Date(2026, 12, 11, 21, 0, 0, 0, newYork)
	src := &shortSource{all: minuteDays(10), keeps: 5 * 390}
	s, _ := keptFor(t, "US:NVDA", src, &now)
	for i := range src.all { // two for one, all bars at new prices
		b := &src.all[i]
		b.O, b.H, b.L, b.C = b.O/2, b.H/2, b.L/2, b.C/2
	}
	now = now.AddDate(0, 0, 5) // Wednesday: two of the five days are still at the source
	key := minutesOf("US:NVDA")
	if _, err := s.Fetch(context.Background(), Query{Symbol: "US:NVDA", Interval: key, Limit: 500}); err != nil {
		t.Fatal(err)
	}
	if got := s.Cached("US:NVDA", key, MaxLimit); !slices.Equal(got, src.all[:8*390]) {
		t.Errorf("%d minutes after a split, want all %d at the new prices", len(got), 8*390)
	}
}

func TestDamagedMinutesArePutAside(t *testing.T) {
	now := time.Date(2026, 12, 9, 21, 0, 0, 0, newYork)
	src := &shortSource{all: minuteDays(10), keeps: 1023}
	s, dir := keptFor(t, "US:NVDA", src, &now)
	name := s.diskPath(cacheKey{symbol: "US:NVDA", interval: minutesOf("US:NVDA")})
	if err := os.WriteFile(name, []byte("OBARx"), 0o600); err != nil {
		t.Fatal(err)
	}
	again, err := NewStore(src, Config{Dir: filepath.Join(dir, "bars"), Minutes: filepath.Join(dir, "minutes"), Now: src.now})
	if err != nil {
		t.Fatal(err)
	}
	if err := again.collect(context.Background(), "US:NVDA"); err != nil {
		t.Fatal(err)
	}
	if bad, _ := filepath.Glob(name + ".*.bad"); len(bad) != 1 {
		t.Errorf("the damaged file was not kept: %v", bad)
	}
	if got := again.Cached("US:NVDA", minutesOf("US:NVDA"), MaxLimit); len(got) != 1023 {
		t.Errorf("%d minutes, want 1023 new ones", len(got))
	}
}

func TestLongerBarsBeginAfterAHole(t *testing.T) {
	now := time.Date(2026, 12, 8, 21, 0, 0, 0, newYork)
	src := &shortSource{all: minuteDays(10), keeps: 400}
	s, dir := keptFor(t, "US:NVDA", src, &now)
	ctx := context.Background()
	for _, day := range []int{11, 14, 15} { // nothing on the 9th and 10th
		now = time.Date(2026, 12, day, 21, 0, 0, 0, newYork)
		if err := s.collect(ctx, "US:NVDA"); err != nil {
			t.Fatal(err)
		}
	}
	s, err := NewStore(src, Config{Dir: filepath.Join(dir, "bars"), Minutes: filepath.Join(dir, "minutes"), Now: src.now})
	if err != nil {
		t.Fatal(err)
	}
	r, err := s.Fetch(ctx, Query{Symbol: "US:NVDA", Interval: "1h", Limit: 500})
	if err != nil {
		t.Fatal(err)
	}
	// 400 minutes back from the 11th's close is late on the 10th.
	want := provider.GroupBars(src.all[4*390:7*390], 3_600_000, provider.DayStart("US:NVDA", "1h"))
	if !slices.Equal(r.Bars, want) {
		t.Errorf("%d hours from %s, want %d from %s", len(r.Bars), time.UnixMilli(r.Bars[0].T).In(newYork), len(want), time.UnixMilli(want[0].T).In(newYork))
	}
}

func TestRegularBarsOfMinutesOfTheWholeDay(t *testing.T) {
	// 24 December closes at 13:00.
	var all []provider.Bar
	for _, day := range []int{22, 23, 24} {
		for m := range 16 * 60 {
			at := time.Date(2026, 12, day, 4, m, 0, 0, newYork)
			all = append(all, provider.Bar{T: at.UnixMilli(), O: 10, H: 11, L: 9, C: 10, V: 1})
		}
	}
	start := provider.DayStart("US:NVDA", "5m")
	last := time.Date(2026, 12, 24, 12, 50, 0, 0, newYork).UnixMilli()
	e := &cacheEntry{key: cacheKey{symbol: "US:NVDA", interval: "5m"}, atStart: true, bars: []provider.Bar{
		{T: last, O: 10, H: 11, L: 9, C: 10, V: 5}, {T: last + 300_000, O: 10, H: 11, L: 9, C: 10, V: 5}, {T: last + 86_400_000, O: 10, H: 11, L: 9, C: 10, V: 5}}}
	got := grownFrom(madeOf(all, e, 300_000), e)
	if start == nil || len(got) != 2*78+42+1 {
		t.Fatalf("%d bars, want two days of 78 and one of 42", len(got))
	}
	for _, b := range got[:len(got)-1] {
		if at := time.UnixMilli(b.T).In(newYork); at.Hour() >= 16 || at.Day() == 24 && at.Hour() >= 13 || at.Hour()*60+at.Minute() < 570 {
			t.Errorf("a bar at %s", at)
		}
	}
}

func TestOnlyListedSymbolsAreKeptForGood(t *testing.T) {
	now := time.Date(2026, 12, 9, 21, 0, 0, 0, newYork)
	src := &shortSource{all: minuteDays(5), keeps: 1023}
	s, dir := keptFor(t, "US:NVDA", src, &now)
	s.Listed(func() []string { return []string{"US:AAPL"} })
	for _, symbol := range []string{"US:NVDA", "US:AAPL", "US:MSFT"} { // the first is there already
		if err := s.collect(context.Background(), symbol); err != nil {
			t.Fatal(err)
		}
	}
	for folder, want := range map[string]int{"minutes": 2, "bars": 1} {
		if files, _ := os.ReadDir(filepath.Join(dir, folder)); len(files) != want {
			t.Errorf("%d files in %s, want %d", len(files), folder, want)
		}
	}
}

func TestNoAnswerIsAskedAgain(t *testing.T) {
	now := time.Date(2026, 12, 8, 21, 0, 0, 0, newYork)
	src := &shortSource{all: minuteDays(10), keeps: 1023}
	s, _ := keptFor(t, "US:NVDA", src, &now)
	c := &Collector{Store: s, Symbols: func() []string { return []string{"US:NVDA"} }, Now: src.now}
	now = time.Date(2026, 12, 9, 22, 30, 0, 0, newYork)
	src.down = true
	tries := map[string]int{}
	for range collectTries {
		if c.round(context.Background(), tries) != 1 {
			t.Fatal("not asked again after no answer")
		}
		now = now.Add(collectEvery)
	}
	if c.round(context.Background(), tries) != 0 {
		t.Error("asked for ever")
	}
	if got := s.Cached("US:NVDA", minutesOf("US:NVDA"), MaxLimit); len(got) != 2*390 {
		t.Errorf("%d minutes, want those of before", len(got))
	}
	src.down = false
	now = time.Date(2026, 12, 10, 21, 0, 0, 0, newYork)
	if c.round(context.Background(), tries) != 1 || len(s.Cached("US:NVDA", minutesOf("US:NVDA"), MaxLimit)) != 4*390 {
		t.Error("the next evening did not bring the rest")
	}
}

func TestAnEmptyAnswerIsNone(t *testing.T) {
	now := time.Date(2026, 12, 8, 21, 0, 0, 0, newYork)
	src := &shortSource{all: minuteDays(10), keeps: 1023}
	s, _ := keptFor(t, "US:NVDA", src, &now)
	c := &Collector{Store: s, Symbols: func() []string { return []string{"US:NVDA"} }, Now: src.now}
	now = now.AddDate(0, 0, 1)
	src.empty = true
	tries := map[string]int{}
	c.round(context.Background(), tries)
	src.empty = false
	now = now.Add(collectEvery)
	if c.round(context.Background(), tries) != 1 || len(s.Cached("US:NVDA", minutesOf("US:NVDA"), MaxLimit)) != 3*390 {
		t.Error("nothing was asked again after an empty answer")
	}
}

// Files of the version before can have holes nobody noted.
func TestNothingIsMadeOfHolesOfBefore(t *testing.T) {
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, newYork)
	src := &shortSource{all: minuteDays(10), keeps: 400, now: func() time.Time { return now }}
	dir := t.TempDir()
	key, ctx := minutesOf("US:NVDA"), context.Background()
	s, err := NewStore(src, Config{Dir: filepath.Join(dir, "bars"), Now: src.now})
	if err != nil {
		t.Fatal(err)
	}
	e, err := s.loadLatest(ctx, cacheKey{symbol: "US:NVDA", interval: key}, MaxLimit)
	if err != nil {
		t.Fatal(err)
	}
	now = time.Date(2026, 12, 17, 12, 0, 0, 0, newYork) // the version before joined what it got
	got, _ := src.Klines(ctx, "US:NVDA", key, 0, MaxLimit)
	e.bars = mergeBars(e.bars, got)
	s.putEntry(e, true)

	if s, err = NewStore(src, Config{Dir: filepath.Join(dir, "bars"), Minutes: filepath.Join(dir, "minutes"), Now: src.now}); err != nil {
		t.Fatal(err)
	}
	quarter := func() []provider.Bar {
		r, err := s.Fetch(ctx, Query{Symbol: "US:NVDA", Interval: "15m", Limit: MaxLimit})
		if err != nil {
			t.Fatal(err)
		}
		return r.Bars
	}
	first := got[0].T
	if b := quarter(); b[0].T < first {
		t.Errorf("before the first collection a bar at %s", time.UnixMilli(b[0].T).In(newYork))
	}
	if err := s.collect(ctx, "US:NVDA"); err != nil {
		t.Fatal(err)
	}
	now = now.Add(time.Hour)
	if b := quarter(); b[0].T < first {
		t.Errorf("after it a bar at %s", time.UnixMilli(b[0].T).In(newYork))
	}
	if n := len(s.Cached("US:NVDA", key, MaxLimit)); n < 800 {
		t.Errorf("%d minutes, want those of before too", n)
	}
}
