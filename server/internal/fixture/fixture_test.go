package fixture

import (
	"context"
	"slices"
	"testing"
	"time"

	"chartwick/internal/provider"
)

func get(t *testing.T, p *Provider, sym, iv string, end int64, limit int) []provider.Bar {
	t.Helper()
	got, err := p.Klines(context.Background(), sym, iv, end, limit)
	if err != nil {
		t.Fatalf("%s %s: %v", sym, iv, err)
	}
	return got
}

func TestSameOnEveryRunAndSound(t *testing.T) {
	a, b := New(DefaultNow, 0), New(DefaultNow, 0)
	now := DefaultNow.UnixMilli()
	for _, s := range known {
		for _, iv := range []string{"1m", "5m", "45m", "4h", "1d", "3d", "1w", "1M", "12M"} {
			x, y := get(t, a, s.symbol, iv, 0, 5000), get(t, b, s.symbol, iv, 0, 5000)
			if len(x) == 0 || !slices.Equal(x, y) {
				t.Fatalf("%s %s: %d and %d bars, or not the same", s.symbol, iv, len(x), len(y))
			}
			for i, c := range x {
				if c.T > now || i > 0 && c.T <= x[i-1].T || c.L > min(c.O, c.C) || c.H < max(c.O, c.C) || c.L <= 0 || c.V < 0 {
					t.Fatalf("%s %s bar %d: %+v", s.symbol, iv, i, c)
				}
			}
			// Any window is a part of the whole.
			if n := len(x); n > 40 {
				if w := get(t, a, s.symbol, iv, x[n-20].T, 15); !slices.Equal(w, x[n-34:n-19]) {
					t.Fatalf("%s %s: a window differs", s.symbol, iv)
				}
			}
		}
		if d := get(t, a, s.symbol, "1d", 0, 5000); time.UnixMilli(d[0].T).Year() != 2016 {
			t.Errorf("%s days begin %v", s.symbol, time.UnixMilli(d[0].T))
		}
	}
}

func TestForgetsMarketsButNotPricesSetByHand(t *testing.T) {
	p := New(DefaultNow, 0)
	was := get(t, p, "US:AAPL", "5m", 0, 100)
	if err := p.Push("US:TEST", 77); err != nil {
		t.Fatal(err)
	}
	for i := range mostSeries + 20 {
		get(t, p, "US:"+string([]byte{'Q', byte('A' + i/26), byte('A' + i%26)}), "1d", 0, 1)
	}
	if n := len(p.series); n != mostSeries || p.series["US:AAPL"] != nil {
		t.Errorf("%d markets are kept, AAPL %v", n, p.series["US:AAPL"] != nil)
	}
	if got := get(t, p, "US:AAPL", "5m", 0, 100); !slices.Equal(got, was) {
		t.Error("AAPL is another after it was forgotten")
	}
	if got := get(t, p, "US:TEST", "1m", 0, 1); got[0].C != 77 {
		t.Errorf("the price set by hand is gone: %+v", got)
	}
}

func TestSessions(t *testing.T) {
	p := New(DefaultNow, 0)
	ny, _ := time.LoadLocation("America/New_York")
	hours := func(sym, iv string) (first, last string) {
		first, last = "99:99", ""
		for _, b := range get(t, p, sym, iv, 0, 20000) {
			at := time.UnixMilli(b.T).In(ny)
			first, last = min(first, at.Format("15:04")), max(last, at.Format("15:04"))
			if at.Weekday() == time.Saturday {
				t.Fatalf("%s trades on %v", sym, at)
			}
		}
		return first, last
	}
	for _, c := range [][4]string{
		{"US:AAPL", "1m", "09:30", "15:59"}, {"US:AAPL", "1m+eth", "04:00", "19:59"},
		{"US:AAPL", "2h", "09:30", "15:30"}, {"US:AAPL", "4h", "09:30", "13:30"},
		{"CME:NQ", "1m", "00:00", "23:59"}, {"CME:NQ", "1m+rth", "09:30", "16:14"},
		{"TVC:SPX", "1m", "09:30", "15:59"},
	} {
		if first, last := hours(c[0], c[1]); first != c[2] || last != c[3] {
			t.Errorf("%s %s: %s to %s, want %s to %s", c[0], c[1], first, last, c[2], c[3])
		}
	}
	// Today's day bar is today's minutes.
	day := get(t, p, "US:AAPL", "1d", 0, 1)[0]
	min := get(t, p, "US:AAPL", "1m", 0, 20000)
	i := slices.IndexFunc(min, func(b provider.Bar) bool { return b.T >= day.T })
	sum := provider.GroupBars(min[i:], 1<<40, func(int64) int64 { return day.T })
	if len(sum) != 1 || sum[0] != day {
		t.Errorf("day %+v, its minutes %+v", day, sum)
	}
}

// The day after Thanksgiving ends at one, late trading at five, a future's day at
// the last minute it can be. The days around it stay as they are.
func TestShortDays(t *testing.T) {
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	whole, short := New(now, 0), New(now, 0)
	short.ShortDays = true
	for _, c := range []struct{ symbol, interval, ends string }{
		{"US:AAPL", "1m", "12:59"}, {"US:AAPL", "1m+eth", "16:59"}, {"TVC:SPX", "1m", "12:59"}, {"CBOE:VIX", "1m", "13:14"}, {"CME:ES", "1m", "13:59"},
	} {
		ny, _ := time.LoadLocation("America/New_York")
		last, rest := "", [2][]provider.Bar{}
		for k, p := range []*Provider{whole, short} {
			for _, b := range get(t, p, c.symbol, c.interval, 0, 5000) {
				at := time.UnixMilli(b.T).In(ny)
				if at.Format("01-02") != "11-27" || at.Hour() >= 18 {
					rest[k] = append(rest[k], b)
				} else if k == 1 {
					last = at.Format("15:04")
				}
			}
		}
		n := min(len(rest[0]), len(rest[1]), 700)
		if last != c.ends || n < 300 || !slices.Equal(rest[0][len(rest[0])-n:], rest[1][len(rest[1])-n:]) {
			t.Errorf("%s %s ends at %s, want %s; %d bars of other days compared", c.symbol, c.interval, last, c.ends, n)
		}
	}
}

func TestStreamGoesOnWhereKlinesEnd(t *testing.T) {
	p := New(DefaultNow.Add(55*time.Second), 5*time.Millisecond)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var closed, open provider.Bar
	n := 0
	_ = p.Stream(ctx, "US:TEST", "1m", func(b provider.Bar, done bool, _ int64) {
		n++
		if done {
			closed = b
		} else if open = b; closed.T != 0 {
			cancel()
		}
	})
	if closed.T == 0 || open.T != closed.T+60_000 {
		t.Fatalf("after %d: closed %+v, open %+v", n, closed, open)
	}
	if got := get(t, p, "US:TEST", "1m", closed.T, 1); got[0] != closed {
		t.Fatalf("streamed %+v, loaded %+v", closed, got[0])
	}
	if _, err := p.Klines(context.Background(), "US:NONE", "1d", 0, 5); err == nil {
		t.Fatal("US:NONE has bars")
	}
}
