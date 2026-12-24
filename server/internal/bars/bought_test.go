package bars

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"chartwick/internal/provider"
)

// told is bars of a minute that say how much of them was bought.
func told(n int) []provider.Bar {
	out := make([]provider.Bar, n)
	for i := range out {
		out[i] = provider.Bar{T: int64(i+1) * 60_000, O: 10, H: 12, L: 9, C: 11, V: float64(i) + 0.1, Buy: float64(i) / 3}
	}
	return out
}

func TestBoughtVolumeOnDisk(t *testing.T) {
	path := filepath.Join(t.TempDir(), "x.bin")
	key := cacheKey{symbol: "BTCUSDT", interval: "1m"}
	bars := told(6)
	bars[2].Buy = provider.BuyUnknown
	if err := writeDiskFile(path, &cacheEntry{key: key, bars: bars}); err != nil {
		t.Fatal(err)
	}
	with, _ := os.ReadFile(path)
	if err := writeBought(path+boughtExt, bars); err != nil {
		t.Fatal(err)
	}
	read := func() []provider.Bar {
		t.Helper()
		e, err := readDiskFile(path, key)
		if err != nil {
			t.Fatal(err)
		}
		return e.bars
	}
	if got := read(); !slices.Equal(got, bars) {
		t.Errorf("read %+v", got)
	}

	// The file of the bars is what it was before there was the other one: the
	// version before reads it.
	plain := slices.Clone(bars)
	for i := range plain {
		plain[i].Buy = 0
	}
	if err := writeDiskFile(path, &cacheEntry{key: key, bars: plain}); err != nil {
		t.Fatal(err)
	}
	if without, _ := os.ReadFile(path); !bytes.Equal(with, without) || with[4] != 3 {
		t.Error("the file of the bars has changed")
	}

	// That version goes on with the bars and leaves the other file as it is:
	// a bar it changed is not believed, nor one it added.
	newer := append(slices.Clone(plain), provider.Bar{T: 7 * 60_000, O: 1, H: 1, L: 1, C: 1, V: 5})
	newer[5].V = 99
	if err := writeDiskFile(path, &cacheEntry{key: key, bars: newer[1:]}); err != nil {
		t.Fatal(err)
	}
	got := read()
	want := []float64{bars[1].Buy, -1, bars[3].Buy, bars[4].Buy, -1, -1}
	for i, w := range want {
		if got[i].Buy != w {
			t.Errorf("bar %d: bought %v, want %v", i, got[i].Buy, w)
		}
	}

	// A damaged file says nothing, and the bars are still there.
	for _, data := range [][]byte{nil, []byte("OB"), []byte("nonsense that is long enough to be a record"), append([]byte("OBUY\x02\x00\x00\x00"), make([]byte, 48)...)} {
		if err := os.WriteFile(path+boughtExt, data, 0o600); err != nil {
			t.Fatal(err)
		}
		if got := read(); len(got) != 6 || slices.ContainsFunc(got, func(b provider.Bar) bool { return b.Buy >= 0 }) {
			t.Errorf("%q: %+v", data, got)
		}
	}
}

// asked is a market that counts how often it is asked.
type asked struct {
	provider.Provider
	bars  []provider.Bar
	times int
}

func (a *asked) Klines(_ context.Context, _, _ string, end int64, limit int) ([]provider.Bar, error) {
	a.times++
	list := a.bars
	for end > 0 && len(list) > 0 && list[len(list)-1].T > end {
		list = list[:len(list)-1]
	}
	return slices.Clone(list[max(len(list)-limit, 0):]), nil
}

// Bars from before are filled in once, and stay so.
func TestBoughtVolumeOfOldBars(t *testing.T) {
	dir, src := t.TempDir(), &asked{bars: told(50)}
	now := time.UnixMilli(50*60_000 + 1000)
	open := func() *Store {
		t.Helper()
		s, err := NewStore(src, Config{Dir: dir, Now: func() time.Time { return now }})
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	fetch := func(s *Store) []provider.Bar {
		t.Helper()
		res, err := s.Fetch(context.Background(), Query{Symbol: "BTCUSDT", Interval: "1m", Limit: 50})
		if err != nil || len(res.Bars) != 50 {
			t.Fatalf("%d bars, %v", len(res.Bars), err)
		}
		return res.Bars
	}
	s := open()
	fetch(s)
	s.Flush()
	side, _ := filepath.Glob(filepath.Join(dir, "*"+boughtExt))
	if len(side) != 1 {
		t.Fatalf("files %v", side)
	}
	if err := os.Remove(side[0]); err != nil {
		t.Fatal(err)
	}
	s = open()
	if got := fetch(s); slices.ContainsFunc(got, untold) || got[30].Buy != 10 {
		t.Errorf("not filled: %+v", got[30])
	}
	times := src.times
	fetch(s)
	if src.times != times {
		t.Error("asked again for what is known")
	}
	s.Flush()
	s = open()
	if got := s.Cached("BTCUSDT", "1m", 50); len(got) != 50 || slices.ContainsFunc(got, untold) {
		t.Error("what was filled in was not kept")
	}
}

func TestBoughtFilesGoWithTheirBars(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"a.bin", "a.bin.buy", "b.bin.buy"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	f, err := openFolder(dir, 1)
	if err != nil {
		t.Fatal(err)
	}
	there := func(name string) bool { _, err := os.Stat(filepath.Join(dir, name)); return err == nil }
	if !there("a.bin.buy") || there("b.bin.buy") {
		t.Error("the wrong one was removed")
	}
	_ = os.Chtimes(filepath.Join(dir, "a.bin"), time.Unix(1, 0), time.Unix(1, 0))
	_ = os.WriteFile(filepath.Join(dir, "c.bin"), []byte("x"), 0o600)
	f.wrote("c.bin")
	if there("a.bin") || there("a.bin.buy") || !there("c.bin") {
		t.Error("the oldest and what belongs to it should be gone")
	}
}

func TestColumnsOfBoughtVolume(t *testing.T) {
	if provider.TellsBought("US:SPY") || provider.TellsBought("BITSTAMP:BTCUSD") || provider.TellsBought("BTCUSDT/ETHUSDT") || !provider.TellsBought("BTCUSDT.P") {
		t.Error("whose source tells it")
	}
}
