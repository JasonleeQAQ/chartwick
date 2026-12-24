package bars_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// TestAChartThatStaysOpenWritesSeldom: the file of a run is written whole, so
// not with every bar that comes in while somebody has the chart open.
func TestAChartThatStaysOpenWritesSeldom(t *testing.T) {
	now := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
	const n, seconds = 600, 3500
	all := makeBars(now.Unix()-n+1, 1, n+seconds)
	fp := &fakeProvider{data: map[string][]provider.Bar{"X|1s": all[:n]}}
	dir := t.TempDir()
	cfg := bars.Config{Dir: dir, Now: func() time.Time { return now }}
	st, err := bars.NewStore(fp, cfg)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := st.Get(context.Background(), "X", "1s", 0, 500); err != nil {
		t.Fatal(err)
	}
	file := func() os.FileInfo {
		t.Helper()
		names, _ := filepath.Glob(filepath.Join(dir, "*.bin"))
		if len(names) != 1 {
			t.Fatalf("files %v", names)
		}
		fi, err := os.Stat(names[0])
		if err != nil {
			t.Fatal(err)
		}
		return fi
	}
	was, writes := file(), 0
	for _, b := range all[n:] {
		now = now.Add(time.Second)
		if !st.MergeLive("X", "1s", b) {
			t.Fatal("a bar was refused")
		}
		if fi := file(); !os.SameFile(fi, was) || fi.Size() != was.Size() {
			was = fi
			writes++
		}
	}
	if writes < 6 || writes > 12 {
		t.Fatalf("written %d times in an hour", writes)
	}
	st.Flush()
	again, err := bars.NewStore(&fakeProvider{}, cfg)
	if err != nil {
		t.Fatal(err)
	}
	got, _, err := again.Get(context.Background(), "X", "1s", 0, 500)
	if err != nil || len(got) != 500 || got[499].T != all[len(all)-1].T {
		t.Fatalf("after the end %d bars, %v", len(got), err)
	}
}
