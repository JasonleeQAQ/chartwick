package markets

import (
	"context"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func webOn(t *testing.T, h http.HandlerFunc) *Web {
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	w := NewWeb(t.TempDir())
	w.sec, w.pause = srv.URL, 0
	w.now = func() time.Time { return time.Date(2026, 12, 22, 17, 0, 0, 0, time.UTC) }
	return w
}

func TestEarnings(t *testing.T) {
	var asked atomic.Int32
	w := webOn(t, func(rw http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		if r.UserAgent() != userAgent {
			t.Errorf("client name %q", r.UserAgent())
		}
		if strings.HasSuffix(r.URL.Path, "/EarningsPerShareDiluted/USD-per-shares/CY2026.json") {
			_, _ = rw.Write([]byte(`{"data":[{"cik":320193,"start":"2025-09-28","end":"2026-09-26","val":8.98}]}`))
			return
		}
		if !strings.Contains(r.URL.Path, "/NetIncomeLoss/USD/") || !strings.HasSuffix(r.URL.Path, "/CY2026.json") {
			http.NotFound(rw, r)
			return
		}
		_, _ = rw.Write([]byte(`{"data":[{"cik":320193,"start":"2025-09-28","end":"2026-09-26","val":112},{"cik":2,"start":"","end":"x","val":1}]}`))
	})
	got, err := w.Earnings(context.Background())
	x := got[320193]
	if err != nil || len(got) != 1 || len(x.Income) != 1 || x.Income[0] != 112 || x.End != "2026-09-26" || x.Share == nil || *x.Share != (PerShare{EPS: 8.98, End: "2026-09-26"}) {
		t.Errorf("%v %v", got, err)
	}
	if n := asked.Load(); n != 40 {
		t.Errorf("%d requests", n)
	}
}

func TestEarningsEndWithTheFirstRefusal(t *testing.T) {
	for _, status := range []int{403, 429, 502, 302} {
		var asked atomic.Int32
		w := webOn(t, func(rw http.ResponseWriter, _ *http.Request) {
			if asked.Add(1) == 2 {
				rw.Header().Set("Location", "/captcha")
				rw.WriteHeader(status)
				return
			}
			_, _ = rw.Write([]byte(`{"data":[]}`))
		})
		if _, err := w.Earnings(context.Background()); err == nil || asked.Load() != 2 {
			t.Errorf("%d: %v after %d requests", status, err, asked.Load())
		}
	}
}

func TestFrames(t *testing.T) {
	for now, want := range map[string]string{
		"2026-12-22": "CY2025 CY2026 CY2025Q1 CY2025Q2 CY2025Q3 CY2025Q4 CY2026Q1 CY2026Q2 CY2026Q3",
		"2027-02-10": "CY2026 CY2025 CY2025Q1 CY2025Q2 CY2025Q3 CY2025Q4 CY2026Q1 CY2026Q2 CY2026Q3 CY2026Q4",
		"2027-07-01": "CY2026 CY2027 CY2026Q1 CY2026Q2 CY2026Q3 CY2026Q4 CY2027Q1",
	} {
		at, _ := time.Parse(time.DateOnly, now)
		if got := strings.Join(frames(at, 25), " "); got != want {
			t.Errorf("%s: %s", now, got)
		}
	}
	// Micron's quarter to 3 December is in the frame of the last quarter.
	at := time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC)
	if got := strings.Join(frames(at, -45), " "); got != "CY2025 CY2026 CY2025Q1 CY2025Q2 CY2025Q3 CY2025Q4 CY2026Q1 CY2026Q2 CY2026Q3 CY2026Q4" {
		t.Errorf("before its end: %s", got)
	}
}

func TestShares(t *testing.T) {
	var asked []string
	refuse := ""
	w := webOn(t, func(rw http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/api/xbrl/frames/")
		asked = append(asked, path)
		if refuse != "" && strings.Contains(path, refuse) {
			rw.WriteHeader(http.StatusForbidden)
			return
		}
		_, _ = rw.Write([]byte(map[string]string{
			"dei/EntityCommonStockSharesOutstanding/shares/CY2026Q2I.json":                 `{"data":[{"cik":1,"end":"2026-07-30","val":90},{"cik":2,"end":"2026-07-30","val":70}]}`,
			"dei/EntityCommonStockSharesOutstanding/shares/CY2026Q3I.json":                 `{"data":[{"cik":1,"end":"2026-10-30","val":100}]}`,
			"us-gaap/CommonStockSharesOutstanding/shares/CY2026Q3I.json":                   `{"data":[{"cik":1,"end":"2026-09-30","val":101},{"cik":3,"end":"2026-09-30","val":0}]}`,
			"us-gaap/WeightedAverageNumberOfDilutedSharesOutstanding/shares/CY2026Q3.json": `{"data":[{"cik":1,"start":"2026-07-01","end":"2026-09-30","val":104}]}`,
		}[path]))
	})
	got, err := w.Shares(context.Background())
	if err != nil || len(asked) != 4 || got[1].Cover != 100 || got[2].Cover != 70 || len(got[1].Other) != 2 || got[1].Other[1] != 104 || got[3].Other != nil {
		t.Errorf("%+v %v, asked %v", got, err, asked)
	}
	asked, refuse = nil, "Q3I"
	if _, err := w.Shares(context.Background()); err == nil || len(asked) != 2 {
		t.Errorf("%v after %d requests", err, len(asked))
	}
}

func TestAFrameTakesLittleMemory(t *testing.T) {
	body := func(n int) string {
		return `{"taxonomy":"us-gaap","data":[` + strings.Repeat("{},", n) + `{"cik":7}],"pts":3}`
	}
	if got, err := readFrame(strings.NewReader(body(20_000))); err != nil || len(got) != 20_001 || got[20_000].CIK != 7 {
		t.Errorf("%d %v", len(got), err)
	}
	long := body(2_500_000)
	var a, b runtime.MemStats
	runtime.ReadMemStats(&a)
	_, err := readFrame(strings.NewReader(long))
	runtime.ReadMemStats(&b)
	took := (b.TotalAlloc - a.TotalAlloc) >> 20
	t.Logf("%d MB for %d, err=%v", took, len(long)>>20, err)
	if err == nil || took > 40 {
		t.Errorf("%d MB, err=%v", took, err)
	}
	for _, bad := range []string{"", "[]", `{"data":{}}`, `{"data":[1]}`, `{"data":[{}`, `{"data":[]`} {
		if _, err := readFrame(strings.NewReader(bad)); err == nil {
			t.Errorf("%q was taken", bad)
		}
	}
}
