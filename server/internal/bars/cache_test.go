package bars_test

import (
	"context"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

type fakeProvider struct {
	mu    sync.Mutex
	data  map[string][]provider.Bar // key = symbol + "|" + interval
	calls []klineCall
}

type klineCall struct {
	symbol, interval string
	end              int64
	limit            int
}

func (f *fakeProvider) Klines(_ context.Context, symbol, interval string, end int64, limit int) ([]provider.Bar, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, klineCall{symbol, interval, end, limit})
	all := f.data[symbol+"|"+interval]
	var filtered []provider.Bar
	for _, b := range all {
		if end == 0 || b.T <= end {
			filtered = append(filtered, b)
		}
	}
	if len(filtered) > limit {
		filtered = filtered[len(filtered)-limit:]
	}
	out := make([]provider.Bar, len(filtered))
	copy(out, filtered)
	return out, nil
}

func (f *fakeProvider) Stream(ctx context.Context, _, _ string, _ func(provider.Bar, bool, int64)) error {
	<-ctx.Done()
	return ctx.Err()
}
func (f *fakeProvider) Watch(ctx context.Context, _ []string, _ func(provider.Ticker)) error {
	<-ctx.Done()
	return ctx.Err()
}
func (f *fakeProvider) Search(_ context.Context, _ provider.SearchQuery) ([]provider.SearchResult, error) {
	return nil, nil
}
func (f *fakeProvider) Group(string) string { return "fake" }
func (f *fakeProvider) Zone(string) string  { return "UTC" }

func makeBars(startSec, stepSec int64, n int) []provider.Bar {
	out := make([]provider.Bar, n)
	for i := range n {
		px := 100.0 + float64(i)
		out[i] = provider.Bar{
			T: (startSec + int64(i)*stepSec) * 1000,
			O: px, H: px + 2, L: px - 1, C: px + 1, V: 1000 + float64(i),
		}
	}
	return out
}

func TestCacheHitDiskPersistenceIncrementalAndBefore(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 20, 15, 0, 0, 0, time.UTC)
	fp := &fakeProvider{
		data: map[string][]provider.Bar{
			"US:SPY|1d": makeBars(1700000000, 86400, 1200),
		},
	}

	st, err := bars.NewStore(fp, bars.Config{Dir: dir, Now: func() time.Time { return now }})
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}

	// 1. Cold fetch hits provider once for 500 latest bars.
	got, more, err := st.Get(context.Background(), "US:SPY", "1d", 0, 300)
	if err != nil {
		t.Fatalf("Get cold: %v", err)
	}
	if len(got) != 300 || !more {
		t.Fatalf("len=%d more=%v, want 300 true", len(got), more)
	}
	if len(fp.calls) != 1 {
		t.Fatalf("calls=%d, want 1", len(fp.calls))
	}

	// Columnar shape uses Unix seconds.
	col := bars.Columnar("US:SPY", "1D", got, more)
	if col.T[0] != got[0].T/1000 || len(col.O) != 300 || len(col.V) != 300 {
		t.Fatalf("unexpected columnar payload: len=%d t0=%d", len(col.T), col.T[0])
	}

	// 2. Immediate repeat is a memory cache hit (0 extra provider calls).
	got2, _, err := st.Get(context.Background(), "US:SPY", "1d", 0, 300)
	if err != nil || len(got2) != 300 || len(fp.calls) != 1 {
		t.Fatalf("expected cache hit: err=%v len=%d calls=%d", err, len(got2), len(fp.calls))
	}

	// 3. Reopen store (empty memory): reads from disk cache (still 0 provider calls while fresh).
	st2, err := bars.NewStore(fp, bars.Config{Dir: dir, Now: func() time.Time { return now.Add(10 * time.Second) }})
	if err != nil {
		t.Fatalf("NewStore2: %v", err)
	}
	got3, _, err := st2.Get(context.Background(), "US:SPY", "1d", 0, 300)
	if err != nil || len(got3) != 300 || len(fp.calls) != 1 {
		t.Fatalf("expected disk cache hit: err=%v len=%d calls=%d", err, len(got3), len(fp.calls))
	}

	// 4. Advance clock past TTL -> incremental tail refresh (small limit, merges new bar).
	lastT := fp.data["US:SPY|1d"][1199].T
	fp.data["US:SPY|1d"] = append(fp.data["US:SPY|1d"], provider.Bar{
		T: lastT + 86400_000, O: 999, H: 1005, L: 995, C: 1002, V: 5000,
	})
	now = now.Add(2 * time.Minute)
	got4, _, err := st2.Get(context.Background(), "US:SPY", "1d", 0, 300)
	if err != nil {
		t.Fatalf("refresh: %v", err)
	}
	if len(fp.calls) != 2 {
		t.Fatalf("expected 1 incremental call, total calls=%d", len(fp.calls))
	}
	if got4[len(got4)-1].C != 1002 {
		t.Fatalf("expected refreshed close 1002, got %v", got4[len(got4)-1].C)
	}

	// 5. Lazy load older bars with `before` (Unix seconds).
	firstCachedSec := got4[0].T / 1000
	older, moreOlder, err := st2.Get(context.Background(), "US:SPY", "1d", firstCachedSec, 400)
	if err != nil {
		t.Fatalf("before: %v", err)
	}
	if len(older) != 400 || !moreOlder {
		t.Fatalf("older len=%d more=%v, want 400 true", len(older), moreOlder)
	}
	if older[len(older)-1].T >= got4[0].T {
		t.Fatalf("older bars overlap: %d >= %d", older[len(older)-1].T, got4[0].T)
	}

	// 6. Scroll all the way to the beginning -> more becomes false.
	earliest, moreEarliest, err := st2.Get(context.Background(), "US:SPY", "1d", older[0].T/1000, 1000)
	if err != nil {
		t.Fatalf("earliest: %v", err)
	}
	if len(earliest) == 0 || moreEarliest {
		t.Fatalf("expected remaining bars with more=false, got len=%d more=%v", len(earliest), moreEarliest)
	}
}

func TestLRUEviction(t *testing.T) {
	fp := &fakeProvider{
		data: map[string][]provider.Bar{
			"US:A|1d": makeBars(1700000000, 86400, 100),
			"US:B|1d": makeBars(1700000000, 86400, 100),
			"US:C|1d": makeBars(1700000000, 86400, 100),
		},
	}
	// Each 100-bar entry is 5728 bytes; cap at 12000 bytes so at most 2 fit in RAM.
	st, err := bars.NewStore(fp, bars.Config{MaxBytes: 12000})
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	for _, sym := range []string{"US:A", "US:B", "US:C"} {
		if _, _, err := st.Get(context.Background(), sym, "1d", 0, 100); err != nil {
			t.Fatalf("Get %s: %v", sym, err)
		}
	}
	if st.EntryCount() > 2 || st.UsedBytes() > 12000 {
		t.Fatalf("LRU did not evict: entries=%d bytes=%d", st.EntryCount(), st.UsedBytes())
	}
}

func TestDiskCacheFileCap(t *testing.T) {
	dir := t.TempDir()
	data := map[string][]provider.Bar{}
	for i := range 6 {
		sym := fmt.Sprintf("US:SYM%d", i)
		data[sym+"|1d"] = makeBars(1700000000, 86400, 20)
	}
	fp := &fakeProvider{data: data}
	st, err := bars.NewStore(fp, bars.Config{Dir: dir, MaxDiskFiles: 3})
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	for i := range 6 {
		sym := fmt.Sprintf("US:SYM%d", i)
		if _, _, err := st.Get(context.Background(), sym, "1d", 0, 20); err != nil {
			t.Fatalf("Get %s: %v", sym, err)
		}
		time.Sleep(5 * time.Millisecond)
	}
	ents, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	bins := 0
	for _, e := range ents {
		if strings.HasSuffix(e.Name(), ".bin") {
			bins++
		}
	}
	if bins > 3 {
		t.Fatalf("expected at most 3 disk cache .bin files, got %d", bins)
	}
}
