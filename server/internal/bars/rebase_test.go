package bars

import (
	"context"
	"math"
	"os"
	"slices"
	"testing"
	"time"

	"chartwick/internal/provider"
)

// market is a source whose stock pays a dividend or splits: adjust is what it
// makes of the prices of a time.
type market struct {
	provider.Provider
	bars   []provider.Bar
	adjust func(t int64, p float64) float64
	asked  int
	back   int // how many it has, 0 for all
}

func (m *market) Klines(_ context.Context, _, _ string, end int64, limit int) ([]provider.Bar, error) {
	m.asked++
	var out []provider.Bar
	for i, b := range m.bars {
		if (end == 0 || b.T <= end) && (m.back == 0 || i >= len(m.bars)-m.back) {
			b.O, b.H, b.L, b.C = m.adjust(b.T, b.O), m.adjust(b.T, b.H), m.adjust(b.T, b.L), m.adjust(b.T, b.C)
			out = append(out, b)
		}
	}
	return out[max(len(out)-limit, 0):], nil
}

func plain(_ int64, p float64) float64 { return p }

// wave are n closed bars up to t and one that is being made.
func wave(n int, size, t int64) []provider.Bar {
	var out []provider.Bar
	for i := range n + 1 {
		p := 100 + 5*math.Sin(float64(i)/9)
		out = append(out, provider.Bar{T: t - int64(n-i)*size, O: p, H: p + 1, L: p - 1, C: p + 0.5, V: 10})
	}
	return out
}

func noJump(t *testing.T, list []provider.Bar, n int) {
	t.Helper()
	if len(list) != n {
		t.Fatalf("%d bars, want %d", len(list), n)
	}
	for i := 1; i < len(list); i++ {
		if r := list[i].O / list[i-1].O; r < 0.985 || r > 1.015 {
			t.Fatalf("a jump of %g at bar %d of %d", r, i, len(list))
		}
	}
}

const daily = 86_400_000

// A split comes while the chart is open: the bars there are cannot stay.
func TestSplitWhileTheChartIsOpen(t *testing.T) {
	now := time.Date(2026, 12, 21, 15, 0, 0, 0, time.UTC)
	src := &market{bars: wave(700, daily, now.UnixMilli()), adjust: plain}
	st, _ := NewStore(src, Config{Now: func() time.Time { return now }, Dir: t.TempDir()})
	get := func() []provider.Bar {
		t.Helper()
		got, _, err := st.Get(context.Background(), "US:AAPL", "1d", 0, 600)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	noJump(t, get(), 600)

	// Four for one: today's bar is a quarter, and so is all before it.
	now = now.Add(24 * time.Hour)
	src.bars = append(src.bars, provider.Bar{T: now.UnixMilli(), O: 26, H: 26.2, L: 25.8, C: 26, V: 1})
	for i := range src.bars[:701] {
		b := &src.bars[i]
		b.O, b.H, b.L, b.C = b.O/4, b.H/4, b.L/4, b.C/4
	}
	if st.MergeLive("US:AAPL", "1d", src.bars[701]) {
		t.Fatal("a new session, and the caller is not told to look again")
	}
	list := get()
	if list[599].C != 26 || math.Abs(list[598].C-src.bars[700].C) > 1e-9 || math.Abs(list[0].C-src.bars[102].C) > 1e-9 {
		t.Fatalf("%+v %+v", list[598], list[599])
	}
	asked := src.asked
	if !st.MergeLive("US:AAPL", "1d", src.bars[701]) || src.asked != asked {
		t.Fatal("asked again with every bar")
	}
}

// A dividend, and a source that has only the last minutes: those from before
// are kept and moved along, whichever way it adjusts.
func TestDividendMovesTheMinutesKept(t *testing.T) {
	const size = 300_000
	for name, adjust := range map[string]func(float64) float64{
		"ratio": func(p float64) float64 { return p * 0.99 },
		"sum":   func(p float64) float64 { return p - 1 },
	} {
		now := time.Date(2026, 12, 21, 15, 0, 0, 0, time.UTC)
		src := &market{bars: wave(900, size, now.UnixMilli()), adjust: plain}
		st, _ := NewStore(src, Config{Now: func() time.Time { return now }})
		get := func() []provider.Bar {
			t.Helper()
			got, _, err := st.Get(context.Background(), "US:AAPL", "5m", 0, 900)
			if err != nil {
				t.Fatal(err)
			}
			return got
		}
		get()
		ex := now.UnixMilli() + size
		for i := range 40 {
			src.bars = append(src.bars, provider.Bar{T: ex + int64(i)*size, O: 100, H: 101, L: 99, C: 100, V: 1})
		}
		src.adjust = func(t int64, p float64) float64 {
			if t < ex {
				return adjust(p)
			}
			return p
		}
		src.back = 600
		now = now.Add(200 * time.Minute)
		list := get()
		if len(list) != 900 {
			t.Fatalf("%s: %d bars", name, len(list))
		}
		for _, b := range list {
			i := int((b.T - src.bars[0].T) / size)
			if want := src.adjust(b.T, src.bars[i].C); math.Abs(b.C-want) > 2e-3 {
				t.Fatalf("%s: bar %d is %g, want %g", name, i, b.C, want)
			}
		}
	}
}

func TestCorrectionsAreNoDividend(t *testing.T) {
	old := wave(20, daily, 20*daily)
	one := wave(20, daily, 20*daily)
	one[3].H += 2
	one[4].C -= 1
	if rebased(old, one[3:]) {
		t.Error("two prices were corrected")
	}
	if rebased(old, wave(20, daily, 20*daily)) {
		t.Error("nothing changed")
	}
	small := wave(20, daily, 20*daily)
	for i := range small {
		b := &small[i]
		b.O, b.H, b.L, b.C = b.O*0.9995, b.H*0.9995, b.L*0.9995, b.C*0.9995
	}
	if !rebased(old, small[10:]) {
		t.Error("a dividend of a twentieth of a percent")
	}
}

// Files from before the dividends were put right are of no use for a stock, and
// days of Yahoo's from before the empty ones were seen for none of its markets.
func TestOldFiles(t *testing.T) {
	dir := t.TempDir()
	for _, x := range []struct {
		symbol, interval string
		first, second    bool // whether files of version 1 and 2 are read
	}{
		{"US:COST", "1d", false, false}, {"US:COST", "1h", false, true},
		{"TVC:SPX", "1d", false, false}, {"TVC:SPX", "1w", false, false}, {"TVC:SPX", "1h", true, true},
		{"BITSTAMP:BTCUSD", "1d", true, true},
	} {
		key := cacheKey{symbol: x.symbol, interval: x.interval}
		path := dir + "/x.bin"
		if err := writeDiskFile(path, &cacheEntry{key: key, inShares: true, bars: wave(5, provider.IntervalMs(x.interval), 63*daily)}); err != nil {
			t.Fatal(err)
		}
		if _, err := readDiskFile(path, key); err != nil {
			t.Fatal(err)
		}
		for v, want := range map[byte]bool{1: x.first, 2: x.second} {
			rewriteVersion(t, path, v)
			if _, err := readDiskFile(path, key); (err == nil) != want {
				t.Errorf("%s %s, version %d: %v", x.symbol, x.interval, v, err)
			}
		}
	}
}

func rewriteVersion(t *testing.T, path string, v byte) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	data[4] = v
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestWithoutLeftOut(t *testing.T) {
	b := wave(5, daily, 9*daily)
	got := append(slices.Clone(b[1:4]), b[5])
	if out := withoutLeftOut(b, got, "1m"); len(out) != 6 {
		t.Error("a minute without a trade was taken away")
	}
	if out := withoutLeftOut(b, got, "1d"); len(out) != 5 || out[4] != b[5] {
		t.Errorf("days: %+v", out)
	}
	if out := withoutLeftOut(b, b[1:4], "1d"); len(out) != 6 {
		t.Error("days after the source's last were taken away")
	}
}

// Until 0.11 the volumes before a split were those of the shares of then. What
// is on the disk from that time is put right: days are read again, and of
// shorter bars those the source has no more are counted anew.
func TestVolumesBeforeASplit(t *testing.T) {
	const size = 3_600_000
	now := time.Date(2026, 12, 21, 15, 0, 0, 0, time.UTC)
	dir := t.TempDir()
	split := now.UnixMilli() - 300*size
	volume := func(i int) float64 { return 10_000 + 1000*float64(i%7) }
	src := &market{bars: wave(900, size, now.UnixMilli()), adjust: plain, back: 500}
	then := slices.Clone(src.bars)
	for i := range src.bars {
		then[i].V, src.bars[i].V = volume(i), volume(i)
		if src.bars[i].T < split { // eight for one
			src.bars[i].V *= 8
		}
	}
	store := func() *Store {
		st, err := NewStore(src, Config{Now: func() time.Time { return now }, Dir: dir})
		if err != nil {
			t.Fatal(err)
		}
		return st
	}
	key := cacheKey{symbol: "US:AAPL", interval: "1h"}
	old := &cacheEntry{key: key, bars: then, atStart: true, updatedAt: now.Add(-time.Minute)}
	if err := store().writeDisk(key, old); err != nil {
		t.Fatal(err)
	}
	for range 2 { // the second time from the file it has written
		got, _, err := store().Get(context.Background(), "US:AAPL", "1h", 0, 901)
		if err != nil || !slices.Equal(got, src.bars) {
			t.Fatalf("%d bars, %v; the first has %g, want %g", len(got), err, got[0].V, src.bars[0].V)
		}
	}
	if _, err := readDiskFile(store().diskPath(key), key); err != nil {
		t.Fatal(err)
	}

	days := cacheKey{symbol: "US:AAPL", interval: "1d"}
	path := dir + "/days.bin"
	for _, right := range []bool{false, true} {
		if err := writeDiskFile(path, &cacheEntry{key: days, inShares: right, bars: wave(5, daily, 63*daily)}); err != nil {
			t.Fatal(err)
		}
		if e, err := readDiskFile(path, days); (err == nil) != right || right && !e.inShares {
			t.Errorf("days with volumes put right %v: %v", right, err)
		}
	}
}

func TestSharesOfASplit(t *testing.T) {
	with := func(v ...float64) []provider.Bar {
		out := wave(len(v)-1, daily, 20*daily)
		for i := range out {
			out[i].V = v[i]
		}
		return out
	}
	old := with(10_000, 20_000, 30_000, 40_000)
	for _, c := range []struct {
		what string
		got  []provider.Bar
		want float64
	}{
		{"eight for one", with(80_000, 160_000, 240_000, 320_000), 8},
		{"one for ten", with(1000, 2000, 3000, 4000), 0.1},
		{"the same", old, 1},
		{"another source", with(9000, 21_000, 25_000, 41_000), 1},
		{"a correction of one", with(80_000, 20_000, 30_000, 40_000), 1},
		{"without volumes", with(0, 0, 0, 0), 1},
	} {
		if got := movedBy(old, c.got).shares(); math.Abs(got-c.want) > 1e-9 {
			t.Errorf("%s: %g, want %g", c.what, got, c.want)
		}
	}
	// Before the open next to nothing is traded: later ones tell.
	if got := movedBy(with(0, 12, 700, 20_000, 0, 30_000, 40_000), with(0, 96, 5600, 160_000, 0, 240_000, 320_000)).shares(); got != 8 {
		t.Errorf("from the fourth on: %g", got)
	}
}

// What was kept of the S&P 500 before 0.11 counts its volume in thousands. All
// of it is put in shares at the first answer, once, also the minutes that its
// source has no more.
func TestThousandsBecomeShares(t *testing.T) {
	for _, interval := range []string{"1d", "1m", "5m"} {
		size := provider.IntervalMs(interval)
		now := time.Date(2026, 12, 22, 17, 0, 0, 0, time.UTC)
		src := &market{bars: wave(60, size, now.UnixMilli()), adjust: plain}
		for i := range src.bars {
			src.bars[i].V = 685_540_000 + 1_234_000*float64(i)
		}
		shares := slices.Clone(src.bars)
		for i := range src.bars {
			src.bars[i].V /= 1000
		}
		dir := t.TempDir()
		open := func() *Store {
			st, err := NewStore(src, Config{Dir: dir, Now: func() time.Time { return now }})
			if err != nil {
				t.Fatal(err)
			}
			return st
		}
		get := func(st *Store) []provider.Bar {
			got, _, err := st.Get(context.Background(), "TVC:SPX", interval, 0, 100)
			if err != nil {
				t.Fatal(err)
			}
			return got
		}
		st := open()
		get(st)
		st.Flush()
		src.bars = shares
		if interval != "1d" {
			src.back = 25 // the older are only here
		}
		for i := range 3 {
			now = now.Add(2 * time.Hour)
			if got := get(open()); !slices.Equal(got, shares) {
				t.Fatalf("%s, answer %d: volumes %g to %g, want %g to %g", interval, i, got[0].V, got[len(got)-1].V, shares[0].V, shares[len(shares)-1].V)
			}
		}
	}
}
