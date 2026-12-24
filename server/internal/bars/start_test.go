package bars

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"chartwick/internal/provider"
)

type site func(*http.Request) string

func (f site) RoundTrip(r *http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(f(r))), Request: r}, nil
}

// Binance gives 1000 bars at most, however many it is asked for. A strategy
// over 5000 must not end the chart's history there, nor may a file that was
// written when it did.
func TestAHistoryOfAnExchangeGoesOn(t *testing.T) {
	const hour, many = int64(3_600_000), 9000
	now := time.Now()
	newest := now.UnixMilli() / hour * hour
	prov := provider.NewUpstreamWithClient("", &http.Client{Transport: site(func(r *http.Request) string {
		q := r.URL.Query()
		limit, _ := strconv.Atoi(q.Get("limit"))
		end, err := strconv.ParseInt(q.Get("endTime"), 10, 64)
		if err != nil {
			end = newest
		}
		var rows []string
		for at := max(newest-(many-1)*hour, end/hour*hour-int64(min(limit, 1000)-1)*hour); at <= min(end, newest); at += hour {
			rows = append(rows, fmt.Sprintf(`[%d,"1","2","0.5","1.5","10",0]`, at))
		}
		return "[" + strings.Join(rows, ",") + "]"
	})})
	ctx, dir := context.Background(), t.TempDir()
	open := func() *Store {
		st, err := NewStore(prov, Config{Dir: dir, Now: func() time.Time { return now }})
		if err != nil {
			t.Fatal(err)
		}
		return st
	}
	st := open()
	r, err := st.Fetch(ctx, Query{Symbol: "BTCUSDT", Interval: "1h", Limit: 5000})
	if err != nil || len(r.Bars) != 5000 || !r.More {
		t.Fatalf("%d bars, more %v, %v", len(r.Bars), r.More, err)
	}
	files, _ := filepath.Glob(filepath.Join(dir, "*.bin"))
	if len(files) != 1 {
		t.Fatalf("files %v", files)
	}
	// The file as 0.10 left it: 1000 bars, and that the history begins there.
	key := cacheKey{symbol: "BTCUSDT", interval: "1h"}
	cut := &cacheEntry{key: key, bars: r.Bars[4000:], atStart: true, updatedAt: now}
	if err := writeDiskFile(files[0], cut); err != nil {
		t.Fatal(err)
	}
	if e, err := readDiskFile(files[0], key); err != nil || !e.atStart {
		t.Fatalf("a beginning that was seen is not known any more: %v", err)
	}
	data, err := os.ReadFile(files[0])
	if err != nil {
		t.Fatal(err)
	}
	data[5] = 1
	if err := os.WriteFile(files[0], data, 0o600); err != nil {
		t.Fatal(err)
	}
	if r, err = open().Fetch(ctx, Query{Symbol: "BTCUSDT", Interval: "1h", Limit: 20_000}); err != nil || len(r.Bars) != many || r.More {
		t.Fatalf("after a file of before: %d bars, more %v, %v", len(r.Bars), r.More, err)
	}
}
