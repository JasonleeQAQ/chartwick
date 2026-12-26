// Package fixture is a market-data provider that needs no network: made-up
// markets that are the same on every run, for the browser tests and for
// working on the front end. It must never be part of the production binary
// (see cmd/chartwick's import test).
package fixture

import (
	"context"
	"fmt"
	"math"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"candle/market"

	"chartwick/internal/provider"
)

// DefaultNow is a Wednesday, 10:30 in New York.
var DefaultNow = time.Date(2026, 12, 16, 15, 30, 0, 0, time.UTC)

const (
	minuteHistory = 60 * 24 * time.Hour
	dayHistory    = 10 // years
	ahead         = 10 // days the clock may run on

	// mostSeries are kept, half a MB each: more than are ever watched at once
	// (300), fewer than the stocks whose reports are read for the tables.
	mostSeries = 320
)

// Provider makes the bars and quotes up.
type Provider struct {
	// ShortDays makes the days end early that do so in New York. It is for before
	// the first question; without it every day is a whole one.
	ShortDays bool

	start time.Time
	tick  time.Duration
	boot  time.Time

	offset atomic.Int64 // what Advance added, as a time.Duration
	feeds  sync.Map     // Feed by symbol

	mu     sync.Mutex
	series map[string]*series
	uses   int64
	wake   chan struct{} // closed when a price was pushed or the clock moved
}

// New is a provider whose clock begins at start and goes on by a second each
// tick; 0 stops it.
func New(start time.Time, tick time.Duration) *Provider {
	return &Provider{start: start.Truncate(time.Second), tick: tick, boot: time.Now(), series: map[string]*series{}, wake: make(chan struct{})}
}

// Now is the fixture's clock.
func (p *Provider) Now() time.Time {
	now := p.start.Add(time.Duration(p.offset.Load()))
	if p.tick <= 0 {
		return now
	}
	return now.Add(time.Since(p.boot) / p.tick * time.Second)
}

func (p *Provider) of(sym string) (*series, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.uses++
	if w := p.series[sym]; w != nil {
		w.used.Store(p.uses)
		return w, nil
	}
	s, ok := specOf(sym)
	if !ok {
		return nil, fmt.Errorf("fixture: no market %q", sym)
	}
	w := newSeries(s, p.start.AddDate(0, 0, ahead))
	if p.ShortDays {
		w.shorten()
	}
	w.used.Store(p.uses)
	if len(p.series) >= mostSeries {
		p.forgetLocked()
	}
	p.series[sym] = w
	return w, nil
}

// forgetLocked drops the market longest unused. It is made up the same way when
// it is needed again, but for the prices set by hand: one with those stays.
func (p *Provider) forgetLocked() {
	oldest := ""
	for sym, w := range p.series {
		if !w.byHand.Load() && (oldest == "" || w.used.Load() < p.series[oldest].used.Load()) {
			oldest = sym
		}
	}
	delete(p.series, oldest)
}

// minutesUpTo are d's minutes that opened by t, the one t is in as it stands
// at now.
func (w *series) minutesUpTo(d day, t, now int64) []provider.Bar {
	t = min(t, now)
	all := w.dayMinutes(d)
	n, _ := slices.BinarySearchFunc(all, t+1, func(b provider.Bar, t int64) int {
		if b.T < t {
			return -1
		}
		return 1
	})
	all = all[:n]
	if n > 0 && all[n-1].T+60_000 > now {
		all = slices.Clone(all)
		all[n-1] = w.within(all[n-1], int((now-all[n-1].T)/1000))
	}
	return w.pushed(all, d, now)
}

func (p *Provider) Klines(ctx context.Context, symbol, interval string, end int64, limit int) ([]provider.Bar, error) {
	if provider.BackAdjusted(interval) {
		return provider.BackKlines(ctx, symbol, interval, end, limit, p.Klines, p.Rolls)
	}
	w, err := p.of(symbol)
	if err != nil {
		return nil, err
	}
	size, session := provider.SplitInterval(interval)
	iv, ok := market.ParseInterval(size)
	if !ok || !provider.HasBars(symbol, size) {
		return nil, provider.ErrNoTimeframe
	}
	now := p.Now().UnixMilli()
	if end <= 0 || end > now {
		end = now
	}
	if limit <= 0 {
		return nil, nil
	}
	var bars []provider.Bar
	if iv.Intraday() {
		bars = w.intraday(interval, session, iv.Ms(), end, now, limit)
	} else {
		bars = w.daily(iv, now)
		for len(bars) > 0 && bars[len(bars)-1].T > end {
			bars = bars[:len(bars)-1]
		}
	}
	bars = slices.Clone(bars[max(len(bars)-limit, 0):])
	if provider.SplitsOnly(interval) {
		w.withDividends(bars, p.Now())
	}
	return bars, ctx.Err()
}

func (w *series) intraday(interval, session string, size, end, now int64, limit int) []provider.Bar {
	keep := func(d day, t int64) bool { return t >= d.regular[0] && t < d.regular[1] }
	switch {
	case session == provider.SessionETH && w.cal == calStock:
		keep = func(day, int64) bool { return true }
	case session == provider.SessionRTH && w.cal == calFuture:
		keep = func(_ day, t int64) bool { return market.InRTH(t) }
	}
	start := provider.DayStart(w.symbol, interval)
	if start == nil {
		start = func(t int64) int64 { return t - t%86_400_000 }
	}
	floor := now - minuteHistory.Milliseconds()
	var parts [][]provider.Bar
	total := 0
	for i := len(w.days) - 1; i >= 0 && total < limit; i-- {
		d := w.days[i]
		from := d.regular[0]
		if d.pre[0] > 0 {
			from = d.pre[0]
		}
		if from > end {
			continue
		}
		if from < floor {
			break
		}
		var src []provider.Bar
		// To the end of the bar end is in.
		for _, b := range w.minutesUpTo(d, end+size, now) {
			if keep(d, b.T) {
				src = append(src, b)
			}
		}
		got := src
		if size < 60_000 {
			got = seconds(w, src, size, now)
		} else if size > 60_000 {
			got = provider.GroupBars(src, size, start)
		}
		for len(got) > 0 && got[len(got)-1].T > end {
			got = got[:len(got)-1]
		}
		if len(got) > 0 {
			parts = append(parts, got)
			total += len(got)
		}
	}
	slices.Reverse(parts)
	return slices.Concat(parts...)
}

func (w *series) dayBar(d day, now int64) (provider.Bar, bool) {
	if d.regular[0] > now {
		return provider.Bar{}, false
	}
	if d.regular[0] < now-minuteHistory.Milliseconds() {
		return provider.Bar{T: d.label, O: d.open, H: d.high, L: d.low, C: d.close, V: d.dayVolume, Buy: w.bought(d.dayVolume, d.open, d.close)}, true
	}
	var out provider.Bar
	for _, b := range w.minutesUpTo(d, d.regular[1]-1, now) {
		switch {
		case b.T < d.regular[0]:
		case out.T == 0:
			out = b
			out.T = d.label
		default:
			out.H, out.L, out.C, out.V, out.Buy = max(out.H, b.H), min(out.L, b.L), b.C, out.V+b.V, out.Buy+b.Buy
		}
	}
	return out, out.T != 0
}

// seconds are the bars of size ms, less than a minute, that minutes are made of.
func seconds(w *series, minutes []provider.Bar, size, now int64) []provider.Bar {
	var out []provider.Bar
	for _, m := range minutes {
		n := min(60_000, now-m.T+1000) / 1000 // of a minute that still runs
		price := func(s int64) float64 {
			if n < 60 { // its close is that of now
				return w.round(m.O + (m.C-m.O)*float64(s)/float64(n))
			}
			return w.within(m, int(s)).C
		}
		for from := int64(0); from < n; from += size / 1000 {
			to := min(from+size/1000, n)
			b := provider.Bar{T: m.T + from*1000, O: price(from), C: price(to), V: math.Round(m.V * float64(to-from) / float64(n))}
			b.H, b.L, b.Buy = max(b.O, b.C), min(b.O, b.C), w.bought(b.V, b.O, b.C)
			out = append(out, b)
		}
	}
	return out
}

// daily are the bars of days and longer, all of them.
func (w *series) daily(iv market.Interval, now int64) []provider.Bar {
	from := time.UnixMilli(now).AddDate(-dayHistory, 0, 0).UnixMilli()
	var out []provider.Bar
	last := -1
	for _, d := range w.days {
		if d.label < from {
			continue
		}
		b, ok := w.dayBar(d, now)
		if !ok {
			break
		}
		key := d.n
		switch iv.Unit {
		case 'd':
			if w.cal != calCrypto { // weekdays only: 2 days are two sessions
				key = (d.n+3)/7*5 + min((d.n+3)%7, 4)
			}
			key /= iv.N
		case 'w': // from Mondays
			key = (d.n + 3) / 7 / iv.N
		case 'M':
			t := time.Unix(int64(d.n)*86_400, 0).UTC()
			key = (t.Year()*12 + int(t.Month()) - 1) / iv.N
		}
		if key == last {
			o := &out[len(out)-1]
			o.H, o.L, o.C, o.V, o.Buy = max(o.H, b.H), min(o.L, b.L), b.C, o.V+b.V, o.Buy+b.Buy
			continue
		}
		last = key
		out = append(out, b)
	}
	return out
}

// Stream sends the newest bar each tick while it changes, and a last time,
// closed, when the next one opens.
func (p *Provider) Stream(ctx context.Context, symbol, interval string, fn func(provider.Bar, bool, int64)) error {
	var sent provider.Bar
	for {
		wake := p.woken()
		got, err := p.Klines(ctx, symbol, interval, 0, 2)
		if err != nil {
			return err
		}
		at := p.Now().UnixMilli()
		if n := len(got); n > 0 && got[n-1] != sent {
			if sent.T != 0 && got[n-1].T != sent.T && n > 1 {
				fn(got[n-2], true, at)
			}
			sent = got[n-1]
			fn(sent, false, at)
		}
		if err := p.wait(ctx, wake); err != nil {
			return err
		}
	}
}

func (p *Provider) wait(ctx context.Context, wake <-chan struct{}) error {
	var tick <-chan time.Time
	if p.tick > 0 {
		tick = time.After(p.tick)
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-wake:
	case <-tick:
	}
	return nil
}

func (p *Provider) quote(sym string) (provider.Ticker, bool) {
	w, err := p.of(sym)
	if err != nil {
		return provider.Ticker{}, false
	}
	now := p.Now().UnixMilli()
	for i := len(w.days) - 1; i >= 0; i-- {
		if b, ok := w.dayBar(w.days[i], now); ok {
			t := provider.Ticker{Symbol: sym, Last: b.C, Open: w.days[i].prev}
			if market.IsUSStock(sym) {
				t.Volume, t.Ext = b.V, w.extended(w.days, b.C, now)
			}
			if !market.IsListed(sym) && !provider.IsExpr(sym) { // as the exchanges of coins do
				t.QuoteVolume = b.V * b.C
			}
			return t, true
		}
	}
	return provider.Ticker{}, false
}

// extended is the price outside the regular hours, while those run.
func (w *series) extended(days []day, base float64, now int64) market.ExtQuote {
	s, from, _, ok := market.USExtended(now)
	if !ok {
		return market.ExtQuote{}
	}
	for _, d := range slices.Backward(days) {
		if d.pre[0] > now {
			continue
		}
		all := w.minutesUpTo(d, now, now)
		if n := len(all); n > 0 && all[n-1].T >= from {
			return market.ExtQuote{Session: s, Price: all[n-1].C, Base: base, At: all[n-1].T}
		}
		break
	}
	return market.ExtQuote{}
}

func (p *Provider) Watch(ctx context.Context, symbols []string, fn func(provider.Ticker)) error {
	last := map[string]provider.Ticker{}
	for {
		wake := p.woken()
		for _, sym := range symbols {
			t, ok := p.quote(sym)
			if old := last[sym]; ok && (old.Last != t.Last || old.Ext != t.Ext) {
				last[sym] = t
				fn(t)
			}
		}
		if err := p.wait(ctx, wake); err != nil {
			return err
		}
	}
}

func (p *Provider) Search(_ context.Context, query provider.SearchQuery) ([]provider.SearchResult, error) {
	q := strings.ToUpper(strings.TrimSpace(query.Text))
	out := []provider.SearchResult{}
	if q == "" {
		return out, nil
	}
	for _, exact := range []bool{true, false} {
		for _, s := range known {
			_, code, _ := strings.Cut(s.symbol, ":")
			info, _ := provider.StaticInfo(s.symbol)
			if starts := strings.HasPrefix(code, q); starts != exact || !starts && !strings.Contains(strings.ToUpper(s.symbol+" "+s.name+" "+info.NameZh), q) {
				continue
			}
			r := provider.SearchResult{Symbol: s.symbol, Code: code, Name: s.name, NameZh: info.NameZh, Kind: s.kind}
			if market.IsUSStock(s.symbol) {
				r.Exchange = "Nasdaq"
			}
			out = append(out, r)
		}
	}
	out = query.Filter(out)
	if query.Limit > 0 {
		out = out[:min(len(out), query.Limit)]
	}
	return out, nil
}

func (p *Provider) Info(_ context.Context, sym string, _ bool) (provider.Info, error) {
	info, err := provider.StaticInfo(sym)
	if err != nil {
		return info, err
	}
	s, ok := specOf(sym)
	if !ok {
		info.Unlisted = true
		return info, nil
	}
	if market.IsUSStock(sym) {
		info.Exchange = "Nasdaq"
		info.Ticker = provider.TickerOf(sym, info.Exchange)
	}
	info.Name, info.Source = s.name, "Fixture"
	if info.Delay <= 0 {
		info.Delay = provider.DelayUnknown
	}
	info.HasVolume, info.HasSecond = s.volume > 0, provider.HasBars(sym, "1s")
	info.SetTick(s.tick)
	return info, nil
}

// A Feed is what a test wants said of a symbol's data.
type Feed struct {
	Source  string `json:"source"`
	Delay   int    `json:"delay"` // minutes
	Missing string `json:"missing"`
	// Of bars within a day alone, as provider.Info says them.
	OnePrice   bool   `json:"onePrice"`
	RangesFrom int64  `json:"rangesFrom"`
	Smoothed   bool   `json:"smoothed"`
	Depth      string `json:"depth"` // "broken" or "refused": the order book does not come
}

// SetFeed has Feed say f of sym.
func (p *Provider) SetFeed(sym string, f Feed) {
	p.feeds.Store(sym, f)
	p.wakeAll()
}

func (p *Provider) Feed(info *provider.Info, interval string) {
	if f, ok := p.feeds.Load(info.Symbol); ok {
		f := f.(Feed)
		info.Source, info.Delay, info.Missing = f.Source, provider.Delay(f.Delay), f.Missing
		if size := provider.IntervalMs(interval); size > 0 && size < 86_400_000 {
			info.OnePrice, info.RangesFrom, info.Smoothed = f.OnePrice, f.RangesFrom, f.Smoothed
		}
	}
}

func (p *Provider) Group(string) string    { return "fixture" }
func (p *Provider) Zone(sym string) string { return provider.ZoneOf(sym) }
