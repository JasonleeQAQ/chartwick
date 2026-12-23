// Package derivs is data of exchanges that scripts ask for as symbols: open
// interest, funding, long and short shares, mark and index prices and forced
// orders of Binance's perpetual contracts ("BTCUSDT.P_OI"), and the weekly
// report of the CFTC ("COT:133741_COMMERCIAL_NET"). All of it is public.
package derivs

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"candle/market"
	"candle/pine"
)

var (
	perpID = regexp.MustCompile(`^(?:BINANCE:)?([A-Z0-9]{2,24}?)(?:\.P)?_(OI|FUNDING|LIQ_LONG|LIQ_SHORT|LSR_ACCOUNTS|LSR_TOP_ACCOUNTS|LSR_TOP_POSITIONS|LSR_TAKER|MARK|INDEX)$`)
	cotID  = regexp.MustCompile(`^COT:([0-9A-Z+]{5,6})_(NONCOMMERCIAL|COMMERCIAL|NONREPORTABLE)_NET$`)
)

const (
	pagesAtMost   = 12 // of one series in one call
	seriesAtMost  = 200
	pointsAtMost  = 40_000 // kept of one series
	requestsEvery = 200 * time.Millisecond
	restAfterFail = 30 * time.Second
	day           = int64(86_400_000)
)

// how is the way values become bars.
type how int

const (
	level how = iota // a level: the bar goes from the value at its open to that at its close
	step             // holds until the next one
	last             // the newest within the bar, na without
	ohlc             // bars already
)

// A feed is one kind of data: pages of it, the newest at or before end, the
// oldest first.
type feed struct {
	how   how
	limit int
	since int64 // how far back there is any, in milliseconds, 0 for no limit
	fresh time.Duration
	page  func(ctx context.Context, symbol, period string, end int64) ([]market.Bar, error)
	// periods are the lengths it comes in, nil for one of its own.
	periods map[string]int64
}

type key struct{ symbol, kind, period string }

type series struct {
	mu      sync.Mutex
	bars    []market.Bar
	begin   bool // nothing older is to be had
	asked   time.Time
	failed  time.Time
	used    time.Time // under Source.mu
	lastErr error
}

// Source answers indicators.DerivSource.
type Source struct {
	HTTP    *http.Client
	Futures string // base addresses, for tests
	CFTC    string
	Now     func() time.Time
	// Orders follows the forced orders of a contract until ctx ends.
	Orders func(ctx context.Context, symbol string, fn func(market.ForceOrder)) error

	feeds map[string]feed

	mu     sync.Mutex
	series map[key]*series
	next   time.Time // when the next request may go out

	forced forced
}

// New is a Source on the public addresses.
func New() *Source {
	s := &Source{HTTP: &http.Client{Timeout: 10 * time.Second}, Futures: "https://fapi.binance.com", CFTC: "https://publicreporting.cftc.gov", Now: time.Now}
	s.Orders = market.Perp{HTTP: s.HTTP}.StreamForceOrders
	s.init()
	return s
}

func (s *Source) init() {
	s.series = map[key]*series{}
	s.feeds = s.kinds()
}

// Has is whether symbol is one of the data here.
func (s *Source) Has(symbol string) bool {
	return perpID.MatchString(symbol) || cotID.MatchString(symbol)
}

// Bars are the data of symbol in bars of size opening from from to before to,
// all in milliseconds.
func (s *Source) Bars(ctx context.Context, symbol string, size, from, to int64) ([]market.Bar, error) {
	name, kind := "", ""
	if m := perpID.FindStringSubmatch(symbol); m != nil {
		name, kind = m[1], m[2]
	} else if m := cotID.FindStringSubmatch(symbol); m != nil {
		name, kind = m[1], m[2]
	} else {
		return nil, pine.ErrNoSymbol
	}
	if size <= 0 || from >= to {
		return nil, nil
	}
	if side, ok := strings.CutPrefix(kind, "LIQ_"); ok {
		return s.forced.bars(s, name, side == "LONG", size, from, to), nil
	}
	f := s.feeds[kind]
	period, n := pick(f.periods, size)
	now := s.Now().UnixMilli()
	want := from - n
	if f.how == step { // the one that holds as the first bar opens
		want = from - 31*day
	}
	if f.since > 0 {
		want = max(want, now-f.since)
	}
	list, err := s.load(ctx, key{name, kind, period}, f, want, min(to, now))
	if len(list) == 0 {
		return nil, err
	}
	// What is kept answers when the source fails for a moment.
	return toBars(list, f.how, size, from, min(to, now+1)), nil
}

// pick is the longest period that is no longer than size.
func pick(periods map[string]int64, size int64) (string, int64) {
	best, n := "", int64(math.MaxInt64)
	for name, ms := range periods {
		if ms <= size && (best == "" || n > size || ms > n) || ms > size && (best == "" || n > size && ms < n) {
			best, n = name, ms
		}
	}
	if best == "" {
		return "", 0
	}
	return best, n
}

// load is the values of k from from to to, out of what is kept where it can.
func (s *Source) load(ctx context.Context, k key, f feed, from, to int64) ([]market.Bar, error) {
	se := s.at(k)
	se.mu.Lock()
	defer se.mu.Unlock()
	now := s.Now()
	if now.Sub(se.failed) < restAfterFail {
		return window(se.bars, from, to), se.lastErr
	}
	fail := func(err error) ([]market.Bar, error) {
		if ctx.Err() == nil {
			se.failed, se.lastErr = now, err
		}
		return window(se.bars, from, to), err
	}
	pages := 0
	if len(se.bars) == 0 || now.Sub(se.asked) >= f.fresh {
		// The newest, back to what is there already.
		var fresh []market.Bar
		end := now.UnixMilli()
		for ; pages < pagesAtMost; pages++ {
			got, err := s.get(ctx, k, f, end)
			if err != nil {
				return fail(err)
			}
			fresh = join(got, fresh)
			if len(got) < f.limit/2 || got[0].T <= from || len(se.bars) > 0 && got[0].T <= se.bars[len(se.bars)-1].T {
				se.begin = se.begin || len(se.bars) == 0 && len(got) < f.limit/2
				break
			}
			end = got[0].T - 1
		}
		if n := len(se.bars); n > 0 && len(fresh) > 0 && fresh[0].T > se.bars[n-1].T && pages >= pagesAtMost {
			se.bars = nil // too long ago to be joined
		}
		se.bars, se.asked = join(se.bars, fresh), now
	}
	for ; pages < pagesAtMost && !se.begin && len(se.bars) > 0 && se.bars[0].T > from && len(se.bars) < pointsAtMost; pages++ {
		got, err := s.get(ctx, k, f, se.bars[0].T-1)
		if err != nil {
			return fail(err)
		}
		if len(got) < f.limit/2 || got[0].T >= se.bars[0].T {
			se.begin = true
		}
		se.bars = join(got, se.bars)
	}
	se.lastErr = nil
	return window(se.bars, from, to), nil
}

func (s *Source) at(k key) *series {
	s.mu.Lock()
	defer s.mu.Unlock()
	se := s.series[k]
	if se == nil {
		if len(s.series) >= seriesAtMost {
			var oldest key
			for o, v := range s.series {
				if s.series[oldest] == nil || v.used.Before(s.series[oldest].used) {
					oldest = o
				}
			}
			delete(s.series, oldest)
		}
		se = &series{}
		s.series[k] = se
	}
	se.used = s.Now()
	return se
}

// get asks for one page, not more often than requestsEvery.
func (s *Source) get(ctx context.Context, k key, f feed, end int64) ([]market.Bar, error) {
	s.mu.Lock()
	now := time.Now()
	wait := s.next.Sub(now)
	s.next = now.Add(max(wait, 0) + requestsEvery)
	s.mu.Unlock()
	if wait > 0 {
		t := time.NewTimer(wait)
		defer t.Stop()
		select {
		case <-t.C:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	got, err := f.page(ctx, k.symbol, k.period, end)
	if err != nil {
		return nil, fmt.Errorf("%s of %s: %w", strings.ToLower(k.kind), k.symbol, err)
	}
	return got, nil
}

func window(list []market.Bar, from, to int64) []market.Bar {
	i := sort.Search(len(list), func(i int) bool { return list[i].T >= from })
	j := sort.Search(len(list), func(i int) bool { return list[i].T > to })
	return list[i:max(i, j)]
}

// join is a and b by time, b's where both have one. It makes a new list: the
// old one may still be read.
func join(a, b []market.Bar) []market.Bar {
	if len(a) == 0 {
		return b
	}
	out := make([]market.Bar, 0, len(a)+len(b))
	for len(a) > 0 && len(b) > 0 {
		switch {
		case a[0].T < b[0].T:
			out, a = append(out, a[0]), a[1:]
		case a[0].T > b[0].T:
			out, b = append(out, b[0]), b[1:]
		default:
			a = a[1:]
		}
	}
	return append(append(out, a...), b...)
}

// toBars makes bars of size of list.
func toBars(list []market.Bar, by how, size, from, to int64) []market.Bar {
	var out []market.Bar
	i := 0
	held := math.NaN()
	for _, t := range opens(size, from, to) {
		for ; i < len(list) && list[i].T < t; i++ {
			held = list[i].C
		}
		end := nextOpen(size, t)
		b := market.Bar{T: t}
		some := false
		add := func(p market.Bar) {
			if !some {
				b.O, b.H, b.L, some = p.O, p.H, p.L, true
			}
			b.H, b.L, b.C = math.Max(b.H, p.H), math.Min(b.L, p.L), p.C
			b.V += p.V
		}
		if by == level && !math.IsNaN(held) && (i == len(list) || list[i].T > t) {
			add(market.Bar{O: held, H: held, L: held, C: held})
		}
		j := i
		for ; j < len(list) && list[j].T < end; j++ {
			add(list[j])
		}
		if by == level && some && j < len(list) && list[j].T == end {
			add(list[j]) // taken as this bar closes
		}
		if by == step && !math.IsNaN(held) && !some {
			add(market.Bar{O: held, H: held, L: held, C: held})
		}
		if some {
			out = append(out, b)
		}
	}
	return out
}

// opens are when bars of size open from from to before to: whole steps of it
// since 1970, weeks from Monday, months from the first.
func opens(size, from, to int64) []int64 {
	var out []int64
	t := openOf(size, from)
	if t < from {
		t = nextOpen(size, t)
	}
	for ; t < to; t = nextOpen(size, t) {
		out = append(out, t)
	}
	return out
}

func openOf(size, t int64) int64 {
	switch {
	case size >= 28*day:
		at := time.UnixMilli(t).UTC()
		return time.Date(at.Year(), at.Month(), 1, 0, 0, 0, 0, time.UTC).UnixMilli()
	case size%(7*day) == 0:
		return (t-4*day)/size*size + 4*day
	}
	return t / size * size
}

func nextOpen(size, t int64) int64 {
	if size >= 28*day {
		return time.UnixMilli(t).UTC().AddDate(0, max(int(size/(28*day)), 1), 0).UnixMilli()
	}
	return t + size
}
