package bars_test

import (
	"context"
	"fmt"
	"os"
	"testing"
	"testing/synctest"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// A long list of small charts leaves the owner's own histories where they are.
func TestBriefKeepsOutOfTheCache(t *testing.T) { synctest.Test(t, briefKeepsOut) }

func briefKeepsOut(t *testing.T) {
	dir, now, ctx := t.TempDir(), time.Unix(1_800_000_000, 0), context.Background()
	data := map[string][]provider.Bar{"US:OWN|1d": makeBars(1_700_000_000, 86400, 900)}
	for i := range 400 {
		data[fmt.Sprintf("SSE:%d|1d", 600000+i)] = makeBars(1_700_000_000, 86400, 300)
	}
	fp := &fakeProvider{data: data}
	st, err := bars.NewStore(fp, bars.Config{Dir: dir, MaxDiskFiles: 3, Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := st.Get(ctx, "US:OWN", "1d", 0, 800); err != nil {
		t.Fatal(err)
	}
	used := st.UsedBytes()
	for i := range 400 {
		time.Sleep(1500 * time.Millisecond) // 40 in a minute
		r, err := st.Brief(ctx, fmt.Sprintf("SSE:%d", 600000+i), "1d", 63)
		if err != nil || len(r.Bars) != 63 || !r.More {
			t.Fatalf("%d bars, more=%v, err=%v", len(r.Bars), r.More, err)
		}
	}
	files, _ := os.ReadDir(dir)
	if len(files) != 1 || st.EntryCount() != 1 || st.UsedBytes() != used {
		t.Fatalf("%d files, %d entries, %d bytes and not %d", len(files), st.EntryCount(), st.UsedBytes(), used)
	}
	calls := len(fp.calls)
	for range 2 { // what is kept, and what the cache has
		for _, sym := range []string{"SSE:600399", "US:OWN"} {
			if r, err := st.Brief(ctx, sym, "1d", 63); err != nil || len(r.Bars) != 63 {
				t.Fatalf("%s: %d bars, err=%v", sym, len(r.Bars), err)
			}
		}
	}
	if len(fp.calls) != calls {
		t.Fatalf("asked %d times more", len(fp.calls)-calls)
	}
	now = now.Add(31 * time.Minute)
	time.Sleep(time.Minute)
	if _, err := st.Brief(ctx, "SSE:600399", "1d", 63); err != nil || len(fp.calls) != calls+1 {
		t.Fatalf("an old one is asked for again: %d, err=%v", len(fp.calls)-calls, err)
	}
	if _, err := st.Brief(ctx, "SSE:600398", "1d", 252); err != nil || len(fp.calls) != calls+2 {
		t.Fatalf("a longer one is asked for: %d, err=%v", len(fp.calls)-calls, err)
	}
}
