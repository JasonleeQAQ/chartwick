//go:build network

package provider

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"strings"
	"testing"
	"time"

	"candle/market"
)

// TestBackupIsOfNowLive compares, for ten symbols of the seeded watchlist with
// Yahoo refused, the end of the chart with the quote, and both with Yahoo asked
// directly. While New York is open: go test -tags network -run OfNow ./internal/provider
func TestBackupIsOfNowLive(t *testing.T) {
	symbols := []string{"TVC:SPX", "CBOE:VIX", "CME:NQ", "US:SPY", "US:NVDA", "US:KO", "US:DIA", "US:AAPL", "US:TSLA", "US:QQQ"}
	p := NewUpstreamWithClient("", &http.Client{Transport: newYahoo429Transport(), Timeout: 20 * time.Second})
	yahoo := market.NewYahoo(&http.Client{Timeout: 20 * time.Second})
	yahoo.Backup = nil
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	now := time.Now()
	_, _, open := market.USSessionOf(now.UnixMilli())

	var sb strings.Builder
	pct := func(a, b float64) float64 { return (a/b - 1) * 100 }
	clock := func(ms int64) string { return time.UnixMilli(ms).In(newYork).Format("01-02 15:04") }
	for _, sym := range symbols {
		if _, err := p.Klines(ctx, sym, "1d", 0, 2); err != nil { // Yahoo rests from here on
			t.Errorf("%s: %v", sym, err)
			continue
		}
		quotes, qerr := p.backup.Quotes(ctx, []string{sym})
		days, derr := p.Klines(ctx, sym, "1d", 0, 5)
		weeks, werr := p.Klines(ctx, sym, "1w", 0, 5)
		m5, merr := p.Klines(ctx, sym, "5m", 0, 300)
		h4, herr := p.Klines(ctx, sym, "4h", 0, 300)
		if qerr != nil || derr != nil || werr != nil || merr != nil || herr != nil || len(quotes) != 1 || len(days) < 2 || len(m5) < 10 || len(weeks) == 0 {
			t.Errorf("%s: %v %v %v %v %v", sym, qerr, derr, werr, merr, herr)
			continue
		}
		q, day, bar := quotes[0], days[len(days)-1], m5[len(m5)-1]
		info, _ := Describe(ctx, p, sym, "5m", false)
		fmt.Fprintf(&sb, "%-9s quote %.2f (%s)  1D %.2f (%s, %+.3f%%)  1W %+.3f%%  5m %.2f (%s, %+.3f%%)  4h×%d  %s, late %d %s\n", sym, q.Last, clock(q.At),
			day.C, clock(day.T)[:5], pct(day.C, q.Last), pct(weeks[len(weeks)-1].C, q.Last), bar.C, clock(bar.T), pct(bar.C, q.Last), len(h4), info.Source, info.Delay, info.Missing)
		if math.Abs(pct(day.C, q.Last)) > 0.2 {
			t.Errorf("%s: the day ends at %g, the quote is %g", sym, day.C, q.Last)
		}
		if open && clock(day.T)[:5] != now.In(newYork).Format("01-02") {
			t.Errorf("%s: the last day is %s", sym, clock(day.T))
		}

		y5, err := yahoo.Klines(ctx, sym, "5m", 0, 300)
		yq, err2 := yahoo.Quotes(ctx, []string{sym})
		if err != nil || err2 != nil || len(yq) != 1 {
			t.Errorf("%s at Yahoo: %v %v", sym, err, err2)
			continue
		}
		at := map[int64]Bar{}
		for _, b := range y5 {
			at[b.T] = b
		}
		n, worst, sum, gaps := 0, 0.0, 0.0, 0
		for _, b := range m5[:len(m5)-1] {
			y, ok := at[b.T]
			if !ok {
				gaps++
				continue
			}
			d := math.Abs(pct(b.C, y.C))
			n, worst, sum = n+1, max(worst, d), sum+d
		}
		fmt.Fprintf(&sb, "%-9s Yahoo %.2f, quote %+.3f%%, close before %.2f and %.2f; %d closes of 5m differ by %.4f%%, at most %.4f%%; %d not at Yahoo\n", "", yq[0].Last,
			pct(q.Last, yq[0].Last), q.Open, yq[0].Open, n, sum/float64(max(n, 1)), worst, gaps)
	}
	t.Logf("at %s\n%s", clock(now.UnixMilli()), sb.String())
}

// The live stream goes on from the history: the same bar, at a price of now.
func TestBackupStreamGoesOnLive(t *testing.T) {
	p := NewUpstreamWithClient("", &http.Client{Transport: newYahoo429Transport(), Timeout: 20 * time.Second})
	for _, s := range [][2]string{{"TVC:SPX", "5m"}, {"TVC:SPX", "1d"}, {"US:AAPL", "1d"}, {"US:DIA", "4h"}, {"CBOE:VIX", "5m"}, {"CME:NQ", "1w"}} {
		ctx, cancel := context.WithTimeout(context.Background(), 14*time.Second)
		hist, err := p.Klines(ctx, s[0], s[1], 0, 3)
		if err != nil || len(hist) == 0 {
			t.Errorf("%v: %v", s, err)
			cancel()
			continue
		}
		last, n := hist[len(hist)-1], 0
		_ = p.Stream(ctx, s[0], s[1], func(b Bar, _ bool, _ int64) {
			n++
			if b.T < hist[max(len(hist)-2, 0)].T {
				t.Errorf("%v: an old bar %s", s, time.UnixMilli(b.T))
			}
			if b.T >= last.T {
				last = b
			}
		})
		cancel()
		q, err := p.backup.Quotes(context.Background(), []string{s[0]})
		if err != nil || len(q) != 1 || n == 0 {
			t.Errorf("%v: %d bars, quote %v %v", s, n, q, err)
			continue
		}
		off := (last.C/q[0].Last - 1) * 100
		t.Logf("%v: %d messages, the bar of %s at %g, the quote %g (%+.3f%%)", s, n, time.UnixMilli(last.T).In(newYork).Format("01-02 15:04"), last.C, q[0].Last, off)
		if math.Abs(off) > 0.3 {
			t.Errorf("%v is off", s)
		}
	}
}
