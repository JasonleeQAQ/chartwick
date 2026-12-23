package fixture

import (
	"context"
	"math"
	"testing"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

func near(a, b float64) bool { return math.Abs(a-b) <= 1e-9*max(math.Abs(a), math.Abs(b), 1) }

func byTime(list []provider.Bar) map[int64]provider.Bar {
	m := map[int64]provider.Bar{}
	for _, b := range list {
		m[b.T] = b
	}
	return m
}

func TestSpreadBars(t *testing.T) {
	ctx := context.Background()
	p := provider.Spreads{Provider: New(DefaultNow, 0)}
	for _, iv := range []string{"1m", "1h", "1d", "1w", "1M", "5m+eth"} {
		got, err := p.Klines(ctx, "US:AAPL/US:MSFT", iv, 0, 400)
		if err != nil || len(got) < 100 {
			t.Fatalf("%s: %d bars, %v", iv, len(got), err)
		}
		a, _ := p.Klines(ctx, "US:AAPL", iv, 0, 400)
		m, _ := p.Klines(ctx, "US:MSFT", iv, 0, 400)
		if len(got) != len(a) {
			t.Errorf("%s: %d bars of %d", iv, len(got), len(a))
		}
		am, mm := byTime(a), byTime(m)
		for i, b := range got {
			x, y := am[b.T], mm[b.T]
			if !near(b.O, x.O/y.O) || !near(b.C, x.C/y.C) || b.H < max(b.O, b.C, x.H/y.H) || b.L > min(b.O, b.C, x.L/y.L) || b.V != 0 {
				t.Fatalf("%s: bar %+v of %+v and %+v", iv, b, x, y)
			}
			if i > 0 && b.T <= got[i-1].T {
				t.Fatalf("%s: times do not rise", iv)
			}
		}
	}
}

// A stock and a coin: the stock's days, each with the coin's bar of its date.
func TestSpreadOfOtherCalendars(t *testing.T) {
	ctx := context.Background()
	p := provider.Spreads{Provider: New(DefaultNow, 0)}
	const sym = "BITSTAMP:BTCUSD/US:AAPL"
	got, err := p.Klines(ctx, sym, "1d", 0, 300)
	if err != nil || len(got) != 300 {
		t.Fatalf("%d bars, %v", len(got), err)
	}
	coin, _ := p.Klines(ctx, "BITSTAMP:BTCUSD", "1d", 0, 500)
	stock, _ := p.Klines(ctx, "US:AAPL", "1d", 0, 300)
	cm, sm := byTime(coin), byTime(stock)
	for _, b := range got {
		at := time.UnixMilli(b.T).UTC()
		c := cm[time.Date(at.Year(), at.Month(), at.Day(), 0, 0, 0, 0, time.UTC).UnixMilli()]
		s, ok := sm[b.T]
		if !ok || !near(b.C, c.C/s.C) {
			t.Fatalf("%s: %+v of %+v and %+v", at, b, c, s)
		}
	}
	if z := p.Zone(sym); z != "America/New_York" {
		t.Errorf("zone %s", z)
	}
	// Hours of the stock begin on the half hour, the coin's on the hour.
	got, err = p.Klines(ctx, sym, "1h", 0, 50)
	if err != nil || len(got) != 50 {
		t.Fatalf("hours: %d bars, %v", len(got), err)
	}
}

func TestSpreadPages(t *testing.T) {
	ctx := context.Background()
	p := New(DefaultNow, 0)
	s := provider.Spreads{Provider: p}
	st, err := bars.NewStore(s, bars.Config{Dir: t.TempDir(), Now: p.Now})
	if err != nil {
		t.Fatal(err)
	}
	const sym = "2*US:AAPL-US:MSFT"
	all, _ := s.Klines(ctx, sym, "1d", 0, 5000)
	var got []provider.Bar
	q := bars.Query{Symbol: sym, Interval: "1d", Limit: 700}
	for range 20 {
		r, err := st.Fetch(ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		got = append(append([]provider.Bar{}, r.Bars...), got...)
		if !r.More || len(r.Bars) == 0 {
			break
		}
		q.To = r.Bars[0].T - 1
	}
	if len(got) != len(all) || len(all) < 2000 {
		t.Fatalf("paged %d bars of %d", len(got), len(all))
	}
	for i := range got {
		if got[i] != all[i] {
			t.Fatalf("bar %d: %+v, want %+v", i, got[i], all[i])
		}
	}
}

func TestSpreadStreamAndQuotes(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	p := provider.Spreads{Provider: New(DefaultNow, time.Millisecond)}
	const sym = "US:AAPL/US:MSFT"
	seen, over := map[int64]bool{}, 0
	sctx, stop := context.WithCancel(ctx)
	_ = p.Stream(sctx, sym, "1m", func(b provider.Bar, closed bool, _ int64) {
		if b.H < b.L || b.O > b.H || b.C < b.L || b.C > 2 || b.C < 0.1 {
			t.Errorf("bar %+v", b)
		}
		seen[b.T] = true
		if closed {
			over++
		}
		if len(seen) > 4 {
			stop()
		}
	})
	stop()
	if len(seen) < 5 || over < 3 {
		t.Errorf("%d bars, %d closed", len(seen), over)
	}
	wctx, stop := context.WithCancel(ctx)
	defer stop()
	got := map[string]float64{}
	_ = p.Watch(wctx, []string{sym, "US:NVDA", "1/US:AAPL"}, func(q provider.Ticker) {
		got[q.Symbol] = q.Last
		if len(got) == 3 {
			stop()
		}
	})
	if len(got) != 3 || got[sym] < 0.1 || got[sym] > 2 {
		t.Errorf("quotes %v", got)
	}
}

func TestSpreadFailsWithALeg(t *testing.T) {
	p := provider.Spreads{Provider: New(DefaultNow, 0)}
	if _, err := p.Klines(context.Background(), "US:AAPL/US:NONE", "1d", 0, 10); err == nil {
		t.Error("no error")
	}
	if err := p.Stream(context.Background(), "US:AAPL/US:NONE", "1d", nil); err == nil {
		t.Error("no error of the stream")
	}
}

func TestSpreadSearchAndInfo(t *testing.T) {
	ctx := context.Background()
	p := provider.Spreads{Provider: New(DefaultNow, 0)}
	for q, want := range map[string]string{
		"aapl/msft": "US:AAPL/US:MSFT",
		"2*AAPL-MS": "2*US:AAPL-US:MSFT",
		"AAPL-MS":   "US:AAPL-US:MSFT", "1/BTC": "1/BITSTAMP:BTCUSD",
		"US:AAPL/US:MSFT":    "US:AAPL/US:MSFT",
		"(AAPL + MSFT)/NVDA": "(US:AAPL+US:MSFT)/US:NVDA",
	} {
		got, err := p.Search(ctx, provider.SearchQuery{Text: q, Limit: 10})
		if err != nil || len(got) == 0 || got[0].Symbol != want || got[0].Kind != provider.KindSpread {
			t.Errorf("%q finds %v, %v", q, got, err)
		}
	}
	info, err := p.Info(ctx, "US:AAPL-US:MSFT", true)
	if err != nil || info.Kind != "spread" || info.Code != "AAPL-MSFT" || info.HasVolume || info.Currency != "USD" || info.Tick == nil || len(info.Sessions) != 2 {
		t.Errorf("%+v, %v", info, err)
	}
	if info, _ = p.Info(ctx, "US:AAPL/BITSTAMP:BTCUSD", true); info.Tick != nil || info.Hours.AllDay || len(info.Sessions) != 1 || info.Timezone != "America/New_York" {
		t.Errorf("%+v", info)
	}
}
