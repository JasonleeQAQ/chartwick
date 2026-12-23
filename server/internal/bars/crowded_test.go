package bars

import (
	"context"
	"errors"
	"runtime"
	"testing"
	"time"

	"chartwick/internal/provider"
)

// ticking has a bar every step ms from first on.
type ticking struct {
	provider.Provider
	first, step int64
	pages       int
}

func (f *ticking) Klines(_ context.Context, _, _ string, end int64, limit int) ([]provider.Bar, error) {
	f.pages++
	if end == 0 {
		end = crowdedNow.UnixMilli()
	}
	end -= end % f.step
	out := make([]provider.Bar, 0, limit)
	for t := max(end-int64(limit-1)*f.step, f.first); t <= end; t += f.step {
		out = append(out, provider.Bar{T: t, O: 1, H: 1, L: 1, C: 1})
	}
	return out, nil
}

var crowdedNow = time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)

func crowdedStore(t *testing.T, p provider.Provider) *Store {
	t.Helper()
	s, err := NewStore(p, Config{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	s.now = func() time.Time { return crowdedNow }
	return s
}

func TestBarsThatLieTooCloseEnd(t *testing.T) {
	src := &ticking{step: 1}
	s := crowdedStore(t, src)
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	r, err := s.Fetch(t.Context(), Query{Symbol: "BINANCE:BTCUSDT", Interval: "1m", From: crowdedNow.AddDate(0, 0, -500).UnixMilli(), Limit: MaxLimit})
	runtime.ReadMemStats(&after)
	if mb := (after.TotalAlloc - before.TotalAlloc) >> 20; !errors.Is(err, errCrowded) || len(r.Bars) != 0 || src.pages > 20 || mb > 128 {
		t.Errorf("%d bars in %d pages, %d MB, %v", len(r.Bars), src.pages, mb, err)
	}
}

// A market that began long after the day asked for: the search for its first
// bar looks further each time, and finds more than there may be at once.
func TestAnEmptyYearBeforeTheFirstBar(t *testing.T) {
	began := crowdedNow.AddDate(-1, 0, 0).UnixMilli()
	src := &ticking{step: 60_000, first: began}
	s := crowdedStore(t, src)
	r, err := s.Fetch(t.Context(), Query{Symbol: "BINANCE:BTCUSDT", Interval: "1m", From: crowdedNow.AddDate(-2, 0, 0).UnixMilli(), Limit: MaxLimit})
	if err != nil || len(r.Bars) != MaxLimit || r.Bars[0].T != began || src.pages > 60 {
		t.Fatalf("%d bars in %d pages, %v", len(r.Bars), src.pages, err)
	}
}

// All minutes of ninety days, page after page, as a chart of the longest range asks.
func TestDeepHistoryStillLoads(t *testing.T) {
	src := &ticking{step: 60_000}
	s := crowdedStore(t, src)
	from := crowdedNow.AddDate(0, 0, -90).UnixMilli()
	to, n := crowdedNow.UnixMilli(), 0
	for to > from {
		r, err := s.Fetch(t.Context(), Query{Symbol: "BINANCE:BTCUSDT", Interval: "1m", To: to, Limit: 10_000})
		if err != nil || len(r.Bars) == 0 {
			t.Fatal(err, n, r.More, r.Newer, time.UnixMilli(to).UTC())
		}
		n += len(r.Bars)
		if to = r.Bars[0].T - 1; r.Bars[len(r.Bars)-1].T-r.Bars[0].T != int64(len(r.Bars)-1)*60_000 {
			t.Fatal("a hole")
		}
	}
	if n < 90*1440 {
		t.Errorf("%d bars", n)
	}
}
