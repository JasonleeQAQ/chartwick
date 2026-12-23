package bars_test

import (
	"context"
	"math/rand/v2"
	"slices"
	"testing"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// sessionBars are 5-minute bars of a US stock's regular hours, Monday to
// Friday, from start to end.
func sessionBars(start, end time.Time) []provider.Bar {
	var out []provider.Bar
	for d := start; d.Before(end); d = d.AddDate(0, 0, 1) {
		if d.Weekday() == time.Saturday || d.Weekday() == time.Sunday {
			continue
		}
		for m := range 78 {
			at := d.Add(14*time.Hour + 30*time.Minute + time.Duration(m)*5*time.Minute)
			if at.After(end) {
				break
			}
			px := float64(len(out) + 1)
			out = append(out, provider.Bar{T: at.UnixMilli(), O: px, H: px, L: px, C: px, V: 1})
		}
	}
	return out
}

// TestRangesAnswerAsAFullHistoryWould asks for random ranges, pages and live
// updates and compares each answer with the whole series.
func TestRangesAnswerAsAFullHistoryWould(t *testing.T) {
	now := time.Date(2026, 12, 9, 17, 2, 0, 0, time.UTC)
	all := sessionBars(time.Date(2026, 1, 5, 0, 0, 0, 0, time.UTC), now)
	for seed := range uint64(20) {
		rng := rand.New(rand.NewPCG(seed, 1))
		fp := &fakeProvider{data: map[string][]provider.Bar{"US:SPY|5m": all}}
		st, err := bars.NewStore(fp, bars.Config{Now: func() time.Time { return now }})
		if err != nil {
			t.Fatal(err)
		}
		for step := range 40 {
			q := bars.Query{Symbol: "US:SPY", Interval: "5m", Limit: 1 + rng.IntN(1500)}
			at := func() int64 {
				return all[0].T + rng.Int64N(now.UnixMilli()-all[0].T+10*86_400_000) - 5*86_400_000
			}
			switch rng.IntN(5) {
			case 0:
			case 1:
				q.To = at()
			case 2:
				q.From = at()
			case 3:
				q.From = at()
				q.To = q.From + rng.Int64N(20*86_400_000)
			case 4: // a page from a bar on, as scrolling asks
				b := all[rng.IntN(len(all))]
				if rng.IntN(2) == 0 {
					q.To = b.T - 1
				} else {
					q.From = b.T + 1
				}
			}
			r, err := st.Fetch(context.Background(), q)
			if err != nil {
				t.Fatalf("seed %d step %d %+v: %v", seed, step, q, err)
			}
			lo, hi := 0, len(all)
			if q.From > 0 {
				lo = slices.IndexFunc(all, func(b provider.Bar) bool { return b.T >= q.From })
				if lo < 0 {
					lo = len(all)
				}
			}
			if q.To > 0 {
				if hi = slices.IndexFunc(all, func(b provider.Bar) bool { return b.T > q.To }); hi < 0 {
					hi = len(all)
				}
			}
			hi = max(hi, lo)
			if q.From > 0 {
				hi = min(hi, lo+q.Limit)
			} else {
				lo = max(lo, hi-q.Limit)
			}
			if !slices.Equal(r.Bars, all[lo:hi]) {
				t.Fatalf("seed %d step %d %+v: %d bars, want %d", seed, step, q, len(r.Bars), hi-lo)
			}
			if lo > 0 && lo < hi && !r.More {
				t.Fatalf("seed %d step %d %+v: says history begins here", seed, step, q)
			}
			if hi < len(all) && lo < hi && !r.Newer {
				t.Fatalf("seed %d step %d %+v: says these are the newest", seed, step, q)
			}
			if hi == len(all) && lo < hi && r.Newer {
				t.Fatalf("seed %d step %d %+v: says there are newer", seed, step, q)
			}
		}
	}
}

func TestOldDateLoadsAWindowOnly(t *testing.T) {
	now := time.Date(2026, 12, 9, 17, 0, 0, 0, time.UTC)
	all := makeBars(now.Unix()-300_000*60, 60, 300_000)
	fp := &fakeProvider{data: map[string][]provider.Bar{"X|1m": all}}
	st, _ := bars.NewStore(fp, bars.Config{Now: func() time.Time { return now }})
	if _, _, err := st.Get(context.Background(), "X", "1m", 0, 500); err != nil {
		t.Fatal(err)
	}
	old := all[1000].T
	for _, q := range []bars.Query{{To: old}, {From: old}} {
		q.Symbol, q.Interval, q.Limit = "X", "1m", 1000
		r, err := st.Fetch(context.Background(), q)
		if err != nil || len(r.Bars) != 1000 || !r.Newer {
			t.Fatalf("%+v: %d bars, newer %v, %v", q, len(r.Bars), r.Newer, err)
		}
	}
	asked := 0
	for _, c := range fp.calls {
		asked += c.limit
	}
	if asked > 5000 {
		t.Fatalf("asked the source for %d bars", asked)
	}
	if used := st.UsedBytes(); used > 5000*48 {
		t.Fatalf("%d bytes kept", used)
	}
}

func TestMergeLiveAndCatchingUpLeaveNoHole(t *testing.T) {
	now := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
	const n = 20_000
	all := makeBars(now.Unix()-n*60+60, 60, n+9_000)
	fp := &fakeProvider{data: map[string][]provider.Bar{}}
	see := func() { // what the source has at now
		i := slices.IndexFunc(all, func(b provider.Bar) bool { return b.T > now.UnixMilli() })
		fp.data["X|1m"] = all[:i]
	}
	see()
	st, _ := bars.NewStore(fp, bars.Config{Now: func() time.Time { return now }})
	check := func(limit int) {
		t.Helper()
		got, _, err := st.Get(context.Background(), "X", "1m", 0, limit)
		if err != nil || len(got) != limit {
			t.Fatalf("%d bars, %v", len(got), err)
		}
		for i := range got[1:] {
			if got[i+1].T-got[i].T != 60_000 {
				t.Fatalf("hole of %d minutes", (got[i+1].T-got[i].T)/60_000-1)
			}
		}
		if last := fp.data["X|1m"][len(fp.data["X|1m"])-1]; got[limit-1].T != last.T {
			t.Fatalf("last bar is %d minutes old", (last.T-got[limit-1].T)/60_000)
		}
	}
	check(500)

	next := all[n]
	now = now.Add(time.Minute)
	see()
	if !st.MergeLive("X", "1m", next, false) {
		t.Fatal("the next bar was refused")
	}
	next.C = 7
	st.MergeLive("X", "1m", next, false)
	if got := st.Cached("X", "1m", 1); got[0].C != 7 {
		t.Fatalf("not updated: %+v", got)
	}

	for _, gap := range []time.Duration{3 * time.Hour, 5 * 24 * time.Hour} {
		now = now.Add(gap)
		see()
		newest := fp.data["X|1m"][len(fp.data["X|1m"])-1]
		if st.MergeLive("X", "1m", newest, false) {
			t.Fatal("a bar after a hole was taken")
		}
		check(500)
	}
}

// TestSecondsAskForOnePage: whoever asks for bars of seconds makes the source
// read 30,000 bars of one second at most, and gets what is kept besides.
func TestSecondsAskForOnePage(t *testing.T) {
	now := time.Date(2026, 12, 9, 17, 2, 0, 0, time.UTC)
	all := make([]provider.Bar, 40_000)
	for i := range all {
		all[i] = provider.Bar{T: now.UnixMilli() - int64(len(all)-i)*30_000, C: float64(i)}
	}
	fp := &fakeProvider{data: map[string][]provider.Bar{"X|30s": all}}
	st, err := bars.NewStore(fp, bars.Config{Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	page := bars.PageLimit("30s")
	asked := func(what string, do func() int, want int) {
		t.Helper()
		fp.calls = nil
		n, sum := do(), 0
		for _, c := range fp.calls {
			sum += c.limit
		}
		if sum > page*12/10 || n < want {
			t.Errorf("%s: %d bars, asked for %d", what, n, sum)
		}
	}
	fetch := func(q bars.Query) func() int {
		q.Symbol, q.Interval = "X", "30s"
		return func() int {
			r, err := st.Fetch(context.Background(), q)
			if err != nil {
				t.Fatal(err)
			}
			for i := 1; i < len(r.Bars); i++ {
				if r.Bars[i].T-r.Bars[i-1].T != 30_000 {
					t.Fatalf("%+v: a hole at %d", q, i)
				}
			}
			if len(r.Bars) > 0 && !r.More && r.Bars[0].T > all[0].T {
				t.Errorf("%+v: says there is nothing older", q)
			}
			return len(r.Bars)
		}
	}
	asked("newest", fetch(bars.Query{Limit: 20_000}), page)
	asked("newest again", fetch(bars.Query{Limit: 20_000}), 2*page)
	asked("the page before", fetch(bars.Query{Limit: 500, To: all[len(all)-2*page].T - 1}), 500)
	asked("long ago", fetch(bars.Query{Limit: 20_000, To: all[20_000].T}), page)
	asked("long ago again", fetch(bars.Query{Limit: 20_000, To: all[20_000].T}), 2*page)
	asked("from a time on", fetch(bars.Query{Limit: 20_000, From: all[5_000].T}), page/2)
	asked("history", func() int {
		list, cut, err := st.History(context.Background(), bars.HistoryQuery{Symbol: "X", Interval: "30s", Max: 200_000})
		if err != nil || !cut {
			t.Errorf("history: cut %v, %v", cut, err)
		}
		return len(list)
	}, 2*page)
	now = now.Add(24 * time.Hour)
	asked("a day later", fetch(bars.Query{Limit: 20_000}), page)
}

func TestPagesOfSecondsAreShorter(t *testing.T) {
	for interval, want := range map[string]int{"1s": 20_000, "5s": 6000, "10s": 3000, "15s": 2000, "30s": 1000, "59s": 508, "1m": 20_000, "1d": 20_000, "": 20_000} {
		if got := bars.PageLimit(interval); got != want {
			t.Errorf("%q: %d bars, not %d", interval, got, want)
		}
	}
}
