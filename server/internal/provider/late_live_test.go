//go:build network

package provider

import (
	"cmp"
	"context"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// How long after a minute has ended its bar still changes, from Yahoo and from
// what stands in for it: closings have to cover it. LATE_OF names the symbols and LATE_FOR how long to look. Its
// numbers are the ones in closings.
func TestLiveLateness(t *testing.T) {
	symbols := strings.Fields(cmp.Or(os.Getenv("LATE_OF"), "CME:NQ"))
	long, err := time.ParseDuration(cmp.Or(os.Getenv("LATE_FOR"), "75s"))
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name string
		tr   http.RoundTripper
	}{{"without Yahoo", newYahoo429Transport()}, {"as it is", http.DefaultTransport}} {
		p := Spreads{Provider: NewUpstreamWithClient("", &http.Client{Transport: c.tr, Timeout: 20 * time.Second})}
		for _, symbol := range symbols {
			t.Run(symbol+" "+c.name, func(t *testing.T) {
				t.Parallel()
				watchCloses(t, p, symbol, long)
			})
		}
	}
}

func watchCloses(t *testing.T, p Spreads, symbol string, long time.Duration) {
	ctx, cancel := context.WithTimeout(context.Background(), long)
	defer cancel()
	type life struct {
		first, changed, next time.Time // seen first, changed last, the next one seen
		priced               time.Time // its prices changed last
		bar, atNext          Bar
	}
	var mu sync.Mutex
	bars := map[int64]*life{}
	var newest int64
	began := time.Now()
	for ctx.Err() == nil {
		_ = p.Stream(ctx, symbol, "1m", func(b Bar, _ bool, _ int64) {
			mu.Lock()
			defer mu.Unlock()
			now := time.Now()
			l := bars[b.T]
			if l == nil {
				l = &life{first: now, changed: now, priced: now, bar: b}
				bars[b.T] = l
			}
			if l.bar != b {
				if v := l.bar.V; l.bar != (Bar{T: b.T, O: b.O, H: b.H, L: b.L, C: b.C, V: v}) {
					l.priced = now
				}
				l.bar, l.changed = b, now
			}
			if b.T > newest {
				if was := bars[newest]; was != nil {
					was.next, was.atNext = now, was.bar
				}
				newest = b.T
			}
		})
		time.Sleep(time.Second)
	}
	info, _ := Describe(context.Background(), p, symbol, "1m", false)
	late := LatenessOf(p, symbol, "1m").Source
	var times []int64
	for at := range bars {
		times = append(times, at)
	}
	slices.Sort(times)
	for _, at := range times {
		l, end := bars[at], time.UnixMilli(at).Add(time.Minute+late)
		if l.first.Sub(began) < 5*time.Second || l.next.IsZero() {
			continue // it was not seen whole
		}
		since := func(at time.Time) time.Duration { return at.Sub(end).Round(100 * time.Millisecond) }
		off := func(then, last float64) float64 { return 100 * (then/last - 1) }
		t.Logf("%s, %s late: %s first %s, last price %s, last volume %s, next bar %s after its end; when that came its high, low and close were %.4g, %.4g, %.4g %% off",
			info.Source, late, time.UnixMilli(at).UTC().Format("15:04"), since(l.first), since(l.priced), since(l.changed), since(l.next),
			off(l.atNext.H, l.bar.H), off(l.atNext.L, l.bar.L), off(l.atNext.C, l.bar.C))
	}
	if len(bars) == 0 {
		t.Error("no bars")
	}
}
