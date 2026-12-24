package pine

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"sync"
	"time"

	"candle/lang"
	"candle/market"
)

// What a script asks of other symbols, other bar sizes, dividends and the
// like comes from the program around it. A run never waits for it: one that
// meets something not at hand notes it, stops at the end of the bar, and
// RunData fetches what was noted and runs again.

// Data is where RunData gets it. Its methods are called from several
// goroutines at a time.
type Data interface {
	// Bars are the bars of symbol, oldest first, that open from from up to
	// before to, in milliseconds, or as many of the newest as there are, and
	// what is known of the symbol. symbol is as the script gives it, as
	// "NASDAQ:AAPL" or "BTCUSDT"; interval a timeframe as scripts write
	// them: "1", "240", "D", "3D", "W", "M", "30S" (AggregateBars makes longer
	// ones of shorter ones). A bar's T is when it opens; a daily or longer
	// bar's may be 0:00 UTC of its first day. Of a symbol there is none of,
	// the error is ErrNoSymbol.
	Bars(ctx context.Context, symbol, interval string, from, to int64, opt BarOptions) ([]market.Bar, SymbolInfo, error)
	// Values are the dated numbers q asks for, oldest first. Without a
	// source of them the error is ErrNoSource, and the script reads na.
	Values(ctx context.Context, q ValueQuery) ([]Value, error)
}

// BarOptions are what ticker.new and ticker.modify ask for, "" for the
// symbol's default, and Limit.
type BarOptions struct {
	Session        string // "regular" or "extended"
	Adjustment     string // "none", "splits" or "dividends"
	BackAdjustment string // "on" or "off"
	Settlement     string // settlement_as_close: "on" or "off"
	Limit          int    // how many of the newest are of use
}

// ValueQuery is a request of numbers that come now and then.
type ValueQuery struct {
	// Kind is "dividends", "splits", "earnings", "financial", "economic" or
	// "currency_rate".
	Kind string
	// Symbol is the ticker; the country of economic, as "US"; the currency
	// converted from of currency_rate.
	Symbol string
	// Field is "gross" or "net" of dividends, "numerator" or "denominator" of
	// splits, "actual", "estimate" or "standardized" of earnings, the id of
	// financial and economic, as "TOTAL_REVENUE", and the currency converted
	// to of currency_rate.
	Field    string
	Period   string // of financial: "FQ", "FY", "FH" or "TTM"
	Currency string // to have the values in, "" for their own
	From, To int64
}

// Value is a number that holds from T on.
type Value struct {
	T int64
	V float64
}

var (
	// ErrNoSymbol is Data's for a symbol, or a bar size, it does not have.
	ErrNoSymbol = errors.New("no such symbol")
	// ErrNoSource is Data's for a kind of values it has no source of.
	ErrNoSource = errors.New("no source")
)

// Requests is how RunData gets what a script asks for.
type Requests struct {
	Data Data
	// MaxAge is how long what was fetched holds as the chart goes on; 15
	// seconds when 0.
	MaxAge time.Duration
	// Max is how many different ones a script can make, 40 when 0.
	Max int
}

const (
	maxRequests  = 40
	warmBars     = 1000    // asked for before the chart's first bar
	maxIntrabars = 100_000 // of one request
	maxFeedBars  = 500_000 // of all requests
)

// barsKey is what tells one request of bars from another.
type barsKey struct {
	symbol, tf string
	opt        BarOptions
}

// feed is what came of a request.
type feed struct {
	bars []market.Bar
	info SymbolInfo
	loc  *time.Location
	vals []Value
	err  error
	at   time.Time // when it was fetched
	// asOf is the time up to which its bars are complete: those that end
	// later may go on changing.
	asOf     int64
	from, to int64
	// prev is the feed this one came after, its bars the same up to dirty.
	prev  *feed
	dirty int
}

// feeds are what the requests of a script fetched.
type feeds struct {
	bars   map[barsKey]*feed
	values map[ValueQuery]*feed
	used   map[any]bool
	needs  []any // what a run found missing: a barsKey or a ValueQuery
	ranges map[any][2]int64
	steps  int64 // what the runs before this one took
	elems  int64
}

func newFeeds() *feeds {
	return &feeds{bars: map[barsKey]*feed{}, values: map[ValueQuery]*feed{}, used: map[any]bool{}, ranges: map[any][2]int64{}}
}

// need notes that key, of the times from up to to, is missing.
func (f *feeds) need(key any, from, to int64) {
	if _, ok := f.ranges[key]; !ok {
		f.needs = append(f.needs, key)
	}
	f.ranges[key] = [2]int64{from, to}
}

func (f *feeds) count() int { return len(f.bars) + len(f.values) }

// RunData is Run, with what the script's request.* functions ask for got
// from req.Data. It runs, fetches what it turns out to need, and runs again,
// until nothing is missing. What was fetched stays with the machine, for the
// next run on it.
func (s *Script) RunData(ctx context.Context, m *Machine, bars []market.Bar, inputs []float64, from int, env Env, req Requests) *Machine {
	if s.late != nil {
		return s.late().RunData(ctx, m, bars, inputs, from, env, req)
	}
	if req.Data == nil || s.nsec == 0 && !s.config(env.Broker).BarMagnifier || len(bars) == 0 {
		return s.Run(m, bars, inputs, from, env)
	}
	if req.MaxAge == 0 {
		req.MaxAge = 15 * time.Second
	}
	if req.Max == 0 {
		req.Max = maxRequests
	}
	now := time.Now
	if env.Now != nil {
		now = func() time.Time { return time.UnixMilli(env.Now()) }
	}
	last := bars[len(bars)-1].T
	asOf := func() int64 {
		if t := now().UnixMilli(); env.LastClosed || t < last {
			return t
		}
		return last // the newest bar is going on: so is what holds it
	}
	fs := newFeeds()
	if m != nil && m.s == s && m.feeds != nil {
		fs = m.feeds
		if fs.refresh(ctx, req, now(), asOf(), last+env.IntervalMs) {
			m, from = nil, 0
		}
	}
	fs.steps, fs.elems = 0, 0
	env.feeds = fs
	for {
		fs.needs = nil
		clear(fs.used)
		clear(fs.ranges)
		m = s.Run(m, bars, inputs, from, env)
		fs.steps, fs.elems = m.steps, m.arrElems
		if len(fs.needs) == 0 || errors.Is(m.Err, ErrCanceled) || errors.Is(m.Err, ErrStepLimit) || errors.Is(m.Err, ErrAllocLimit) {
			fs.drop()
			return m
		}
		if fs.count()+len(fs.needs) > req.Max {
			m.Err = m.fault(lang.W("脚本要的数据太多：request.* 最多 %d 种品种和周期", req.Max))
			return m
		}
		if env.Weighed != nil { // it cannot be asked while it waits
			env.Weighed(m.weight())
		}
		fs.fetch(ctx, req.Data, now(), asOf())
		if err := ctx.Err(); err != nil {
			e := m.fault(Words(err))
			e.Cause = err
			m.Err = e
			return m
		}
		total := 0
		for _, f := range fs.bars {
			total += len(f.bars)
		}
		if total > maxFeedBars {
			m.stopped(lang.W("request.* 一共取了 %d 根 K 线，最多 %d 根", total, maxFeedBars))
			return m
		}
		m, from = nil, 0
	}
}

func (m *Machine) stopped(w lang.Words) { m.Err = m.fault(w) }

// drop forgets what the last run made no use of.
func (f *feeds) drop() {
	for k := range f.bars {
		if !f.used[k] {
			delete(f.bars, k)
		}
	}
	for k := range f.values {
		if !f.used[k] {
			delete(f.values, k)
		}
	}
}

// each calls f for each of keys, a few at a time.
func eachOf(keys []any, f func(key any)) {
	var wg sync.WaitGroup
	slots := make(chan struct{}, 6)
	for _, k := range keys {
		wg.Add(1)
		go func() {
			defer wg.Done()
			slots <- struct{}{}
			defer func() { <-slots }()
			f(k)
		}()
	}
	wg.Wait()
}

// fetch gets what is needed.
func (f *feeds) fetch(ctx context.Context, data Data, now time.Time, asOf int64) {
	var mu sync.Mutex
	eachOf(f.needs, func(key any) {
		mu.Lock()
		r := f.ranges[key]
		mu.Unlock()
		got := get(ctx, data, key, r[0], r[1])
		got.at, got.asOf = now, asOf
		mu.Lock()
		defer mu.Unlock()
		switch k := key.(type) {
		case barsKey:
			f.bars[k] = got
		case ValueQuery:
			f.values[k] = got
		}
	})
}

// get asks data for key, and puts right what it gives.
func get(ctx context.Context, data Data, key any, from, to int64) (f *feed) {
	f = &feed{from: from, to: to}
	defer func() {
		if r := recover(); r != nil {
			f.err = fmt.Errorf("%v", r)
		}
	}()
	switch k := key.(type) {
	case barsKey:
		k.opt.Limit = maxIntrabars
		f.bars, f.info, f.err = data.Bars(ctx, k.symbol, k.tf, from, to, k.opt)
		if f.err == nil && len(f.bars) == 0 {
			f.err = ErrNoSymbol
		}
		f.bars = inOrder(f.bars, maxIntrabars)
		if f.loc = time.UTC; f.info.Timezone != "" {
			if loc, ok := zoneOf(f.info.Timezone); ok {
				f.loc = loc
			}
		}
		if _, u, ok := parseTF(k.tf); ok && (u == 'D' || u == 'W' || u == 'M') {
			dayLabels(f.bars, f.loc)
		}
	case ValueQuery:
		k.From, k.To = from, to
		f.vals, f.err = data.Values(ctx, k)
		f.vals = slices.Clone(f.vals)
		slices.SortStableFunc(f.vals, func(a, b Value) int { return cmpF(float64(a.T), float64(b.T)) })
	}
	return f
}

// inOrder is a copy of the newest most of bars by time, one at each, without
// those of no price.
func inOrder(bars []market.Bar, most int) []market.Bar {
	newest := func(b []market.Bar) []market.Bar { return b[max(len(b)-most, 0):] }
	priced := func(b *market.Bar) bool {
		sum := b.O + b.H + b.L + b.C
		return sum-sum == 0 // neither na nor infinite
	}
	as := 0 // so many are as they should be
	for as < len(bars) && priced(&bars[as]) && (as == 0 || bars[as-1].T < bars[as].T) {
		as++
	}
	if as == len(bars) { // nearly always: only what is of use is copied
		return slices.Clone(newest(bars))
	}
	out, sorted := append(make([]market.Bar, 0, len(bars)), bars[:as]...), true
	for i := as; i < len(bars); i++ {
		b := &bars[i]
		if !priced(b) {
			continue
		}
		if n := len(out); n > 0 && b.T <= out[n-1].T {
			if b.T == out[n-1].T {
				out[n-1] = *b
				continue
			}
			sorted = false
		}
		out = append(out, *b)
	}
	if !sorted {
		slices.SortStableFunc(out, func(a, b market.Bar) int { return cmpF(float64(a.T), float64(b.T)) })
		out = slices.CompactFunc(out, func(a, b market.Bar) bool { return a.T == b.T })
	}
	return newest(out)
}

// dayLabels puts bars that are dated 0:00 UTC of a day at 0:00 of that day
// in loc, west of there, where the time would be the day before.
func dayLabels(bars []market.Bar, loc *time.Location) {
	for i, b := range bars {
		if b.T%dayMs != 0 {
			return
		}
		if _, off := time.UnixMilli(b.T).In(loc).Zone(); off >= 0 {
			return
		}
		d := time.UnixMilli(b.T).UTC()
		bars[i].T = time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, loc).UnixMilli()
	}
}

// refresh gets again what is older than req.MaxAge, up to the time to, and
// tells whether something past has changed, so that the script is to run
// from the first bar. What does not come this time stays as it was.
func (f *feeds) refresh(ctx context.Context, req Requests, now time.Time, asOf, to int64) (past bool) {
	var keys []any
	for k, b := range f.bars {
		if now.Sub(b.at) >= req.MaxAge {
			keys = append(keys, k)
		}
	}
	for k, v := range f.values {
		if now.Sub(v.at) >= max(req.MaxAge, 10*time.Minute) {
			keys = append(keys, k)
		}
	}
	if len(keys) == 0 {
		return false
	}
	var mu sync.Mutex
	eachOf(keys, func(key any) {
		mu.Lock()
		var old *feed
		if k, ok := key.(barsKey); ok {
			old = f.bars[k]
		} else {
			old = f.values[key.(ValueQuery)]
		}
		mu.Unlock()
		from, tail := old.from, len(old.bars) > 2
		if tail {
			from = old.bars[len(old.bars)-2].T
		}
		got := get(ctx, req.Data, key, from, max(to, old.to))
		if tail && got.err == nil && len(got.bars) > 0 && got.bars[0] != old.bars[len(old.bars)-2] { // the one before the last changed too: all of it
			tail = false
			got = get(ctx, req.Data, key, old.from, max(to, old.to))
		}
		got.at, got.asOf, got.prev = now, asOf, old
		old.prev = nil // else all there ever were stay
		mu.Lock()
		defer mu.Unlock()
		if got.err != nil {
			if old.err == nil {
				old.at = now
				return
			}
		} else if tail {
			got.bars = append(slices.Clone(old.bars[:len(old.bars)-2]), got.bars...)
		}
		got.from = old.from
		got.dirty = 0
		for got.dirty < min(len(got.bars), len(old.bars)) && got.bars[got.dirty] == old.bars[got.dirty] {
			got.dirty++
		}
		switch k := key.(type) {
		case barsKey:
			past = past || got.dirty < len(old.bars)-1 || (got.err == nil) != (old.err == nil)
			f.bars[k] = got
		case ValueQuery:
			past = past || !slices.Equal(got.vals, old.vals)
			f.values[k] = got
		}
	})
	return past
}

// AggregateBars makes bars of the timeframe tf of shorter ones, as a chart
// does: days by env.DayOf, or by env.Loc without it.
func AggregateBars(bars []market.Bar, tf string, env Env) []market.Bar {
	if env.Loc == nil {
		env.Loc = time.UTC
	}
	m := &Machine{env: env}
	var out []market.Bar
	key := int64(math.MinInt64)
	for _, b := range bars {
		if k := m.periodOf(tf, b.T); k != key || len(out) == 0 {
			key = k
			out = append(out, b)
		} else {
			out[len(out)-1] = joinBar(out[len(out)-1], b)
		}
	}
	return out
}

// joinBar is a with b, which comes after it, joined.
func joinBar(a, b market.Bar) market.Bar {
	buy := a.Buy + b.Buy
	if a.Buy < 0 || b.Buy < 0 {
		buy = -1 // what was bought of one of them is not known
	}
	a.H, a.L, a.C, a.V, a.Buy = max(a.H, b.H), min(a.L, b.L), b.C, a.V+b.V, buy
	return a
}
