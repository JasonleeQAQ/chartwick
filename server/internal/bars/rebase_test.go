package bars

import (
	"context"
	"math"
	"os"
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
	if st.MergeLive("US:AAPL", "1d", src.bars[701], false) {
		t.Fatal("a new session, and the caller is not told to look again")
	}
	list := get()
	if list[599].C != 26 || math.Abs(list[598].C-src.bars[700].C) > 1e-9 || math.Abs(list[0].C-src.bars[102].C) > 1e-9 {
		t.Fatalf("%+v %+v", list[598], list[599])
	}
	asked := src.asked
	if !st.MergeLive("US:AAPL", "1d", src.bars[701], false) || src.asked != asked {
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

// Files from before the dividends were put right are of no use for a stock.
func TestOldFiles(t *testing.T) {
	dir := t.TempDir()
	for symbol, want := range map[string]bool{"US:COST": false, "TVC:SPX": true, "BITSTAMP:BTCUSD": true} {
		key := cacheKey{symbol: symbol, interval: "1d"}
		path := dir + "/x.bin"
		if err := writeDiskFile(path, &cacheEntry{key: key, bars: wave(5, daily, 9*daily)}); err != nil {
			t.Fatal(err)
		}
		if _, err := readDiskFile(path, key); err != nil {
			t.Fatal(err)
		}
		rewriteVersion(t, path, 1)
		if _, err := readDiskFile(path, key); (err == nil) != want {
			t.Errorf("%s: %v", symbol, err)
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
