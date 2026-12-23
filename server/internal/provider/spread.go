package provider

import (
	"context"
	"math"
	"slices"
	"strings"
	"sync"
	"time"

	"candle/market"

	"chartwick/internal/symexpr"
)

// Spreads is a Provider that also has the bars and quotes of expressions
// (US:AAPL/US:MSFT), worked out from those of their symbols.
type Spreads struct{ Provider }

const exprGroup = "expression"

func (p Spreads) Group(sym string) string {
	if IsExpr(sym) {
		return exprGroup
	}
	return p.Provider.Group(sym)
}

func (p Spreads) Zone(sym string) string { return p.Provider.Zone(BaseSymbol(sym)) }

// each runs f for every leg at once and gives the first error.
func each(e *symexpr.Expr, f func(i int, sym string) error) error {
	errs := make([]error, len(e.Legs))
	var wg sync.WaitGroup
	for i, sym := range e.Legs {
		wg.Go(func() { errs[i] = f(i, sym) })
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return err
		}
	}
	return nil
}

func (p Spreads) Klines(ctx context.Context, symbol, interval string, end int64, limit int) ([]Bar, error) {
	e := exprOf(symbol)
	if e == nil {
		return p.Provider.Klines(ctx, symbol, interval, end, limit)
	}
	base := baseLeg(e)
	size := max(IntervalMs(interval), 1000)
	legs := make([][]Bar, len(e.Legs))
	done := make([]bool, len(e.Legs)) // no older bars
	older := func(i, n int) error {
		sym, to := e.Legs[i], end
		if i != base && to > 0 {
			to += size // the same day may open later there
		}
		if len(legs[i]) > 0 {
			to = legs[i][0].T - 1
		}
		got, err := p.Provider.Klines(ctx, sym, interval, to, n)
		if err != nil {
			return err
		}
		done[i] = len(got) < n
		if len(legs[i]) > 0 { // a source may take no notice of an end
			first := legs[i][0].T
			got = slices.DeleteFunc(slices.Clone(got), func(b Bar) bool { return b.T >= first })
			done[i] = done[i] || len(got) == 0
		}
		legs[i] = slices.Concat(got, legs[i])
		return nil
	}

	var out []Bar
	// Bars that not every leg has fall out, so the first round may not do.
	for range 6 {
		if err := older(base, limit-len(out)); err != nil {
			return nil, err
		}
		if len(legs[base]) == 0 {
			return nil, nil
		}
		from := legs[base][0].T - 2*size
		err := each(e, func(i int, sym string) error {
			for tries := 0; i != base && !done[i] && tries < 6 && (len(legs[i]) == 0 || legs[i][0].T > from); tries++ {
				to := legs[base][len(legs[base])-1].T + size
				if len(legs[i]) > 0 {
					to = legs[i][0].T
				}
				n := int(float64(to-from)/float64(size)*Density(sym, interval)*1.15) + 10
				if err := older(i, min(max(n, 50), 5000)); err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
		out = joinBars(e, interval, legs)
		began := false // the history of a leg, and so the expression's
		for i := range legs {
			began = began || done[i] && (i == base || len(legs[i]) == 0 || legs[i][0].T > from)
		}
		if len(out) >= limit || began {
			break
		}
	}
	return out[max(len(out)-limit, 0):], nil
}

// Stream works the newest bar out again whenever one of a leg changes.
func (p Spreads) Stream(ctx context.Context, symbol, interval string, fn func(Bar, bool, int64)) error {
	e := exprOf(symbol)
	if e == nil {
		return p.Provider.Stream(ctx, symbol, interval, fn)
	}
	const keep = 3
	legs := make([][]Bar, len(e.Legs))
	err := each(e, func(i int, sym string) error {
		got, err := p.Provider.Klines(ctx, sym, interval, 0, keep)
		legs[i] = slices.Clone(got)
		return err
	})
	if err != nil {
		return err
	}
	type sent struct {
		bar    Bar
		closed bool
	}
	var (
		mu     sync.Mutex
		last   []sent
		closed int64 // the base's bars up to here are over
		base   = baseLeg(e)
	)
	send := func(at int64) {
		out := joinBars(e, interval, legs)
		now := make([]sent, len(out))
		for i, b := range out {
			now[i] = sent{b, i+1 < len(out) || b.T <= closed}
			if !slices.Contains(last, now[i]) {
				fn(b, now[i].closed, at)
			}
		}
		last = now
	}
	send(time.Now().UnixMilli())

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	return each(e, func(i int, sym string) error {
		defer cancel() // without one leg the others are of no use
		return p.Provider.Stream(ctx, sym, interval, func(b Bar, over bool, at int64) {
			mu.Lock()
			defer mu.Unlock()
			l := legs[i]
			switch j := slices.IndexFunc(l, func(x Bar) bool { return x.T >= b.T }); {
			case j < 0:
				l = append(l, b)
			case l[j].T == b.T:
				l[j] = b
			default:
				return // older than what is known
			}
			legs[i] = l[max(len(l)-keep, 0):]
			if over && i == base {
				closed = b.T
			}
			send(at)
		})
	})
}

// Watch gives an expression a quote once each of its symbols has one.
func (p Spreads) Watch(ctx context.Context, symbols []string, fn func(Ticker)) error {
	var plain []string
	exprs := map[string]*symexpr.Expr{}
	uses := map[string][]string{} // the expressions a symbol is in
	for _, s := range symbols {
		if e := exprOf(s); e != nil {
			exprs[s] = e
			for _, l := range e.Legs {
				uses[l] = append(uses[l], s)
			}
			continue
		}
		plain = append(plain, s)
	}
	if len(exprs) == 0 {
		return p.Provider.Watch(ctx, symbols, fn)
	}
	groups := map[string][]string{}
	for l := range uses {
		g := p.Provider.Group(l)
		groups[g] = append(groups[g], l)
	}
	var mu sync.Mutex
	quotes := map[string]Ticker{}
	quote := func(name string, e *symexpr.Expr) (Ticker, bool) {
		last, open := make([]float64, len(e.Legs)), make([]float64, len(e.Legs))
		for i, l := range e.Legs {
			t, ok := quotes[l]
			if !ok {
				return Ticker{}, false
			}
			last[i], open[i] = t.Last, t.Open
		}
		x, ok := e.Eval(last)
		o, _ := e.Eval(open)
		return Ticker{Symbol: name, Last: x, Open: o}, ok
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	errs := make(chan error, len(groups)+1)
	for _, list := range groups {
		slices.Sort(list)
		go func() {
			errs <- p.Provider.Watch(ctx, list, func(t Ticker) {
				mu.Lock()
				defer mu.Unlock()
				quotes[t.Symbol] = t
				for _, name := range uses[t.Symbol] {
					if q, ok := quote(name, exprs[name]); ok {
						fn(q)
					}
				}
			})
		}()
	}
	n := len(groups)
	if len(plain) > 0 {
		n++
		go func() {
			errs <- p.Provider.Watch(ctx, plain, func(t Ticker) {
				mu.Lock()
				defer mu.Unlock()
				fn(t)
			})
		}()
	}
	err := <-errs
	cancel()
	for range n - 1 {
		<-errs // fn is not called once Watch is back
	}
	return err
}

// Info puts together what is known of an expression's symbols.
func (p Spreads) Info(ctx context.Context, sym string, lookup bool) (Info, error) {
	of := func(sym string) (Info, error) {
		if ip, ok := p.Provider.(InfoProvider); ok {
			return ip.Info(ctx, sym, lookup)
		}
		return StaticInfo(sym)
	}
	e := exprOf(sym)
	if e == nil {
		return of(sym)
	}
	legs := make([]Info, len(e.Legs))
	err := each(e, func(i int, l string) (err error) {
		legs[i], err = of(l)
		return err
	})
	if err != nil {
		return Info{}, err
	}
	return joinInfo(sym, e, legs), nil
}

// Feed passes on what the provider knows of its source.
func (p Spreads) Feed(info *Info, interval string) {
	if f, ok := p.Provider.(FeedReporter); ok {
		f.Feed(info, interval)
	}
}

func joinInfo(sym string, e *symexpr.Expr, legs []Info) Info {
	b := legs[baseLeg(e)]
	out := Info{
		Symbol: sym, Code: ShortName(sym), Name: ShortName(sym), Kind: KindSpread,
		Timezone: b.Timezone, Hours: b.Hours, Delay: DelayNone, HasSecond: true,
		Sessions: exprSessions(e), DefaultSession: DefaultSession(sym),
	}
	add := func(list *string, s string) {
		if s != "" && !slices.Contains(strings.Split(*list, ", "), s) {
			*list = strings.TrimPrefix(*list+", "+s, ", ")
		}
	}
	tick, sameMoney := 0.0, true
	for i, l := range legs {
		add(&out.Exchange, l.Exchange)
		add(&out.Source, l.Source)
		out.HasSecond = out.HasSecond && l.HasSecond
		switch {
		case l.Delay < 0 || out.Delay < 0:
			out.Delay = DelayUnknown
		default:
			out.Delay = max(out.Delay, l.Delay)
		}
		if l.Tick != nil {
			// A thirtieth of a price moves in steps a thirtieth as wide.
			one := make([]float64, len(legs))
			one[i] = 1
			share, _ := e.Eval(one)
			if step := *l.Tick * min(math.Abs(share), 1); step > 0 && (tick == 0 || step < tick) {
				tick = step
			}
		}
		sameMoney = sameMoney && l.Currency == b.Currency
	}
	if len(out.Sessions) < 2 {
		out.Hours.Extended = [][2]string{}
	}
	if e.Linear() {
		out.SetTick(tick)
		if sameMoney {
			out.Currency = b.Currency
		}
		return out
	}
	out.Currency = e.Money(func(sym string) (in, per string) {
		l := legs[slices.Index(e.Legs, sym)]
		if in, ok := market.InstrumentOf(sym); ok && in.FX && len(in.Code) == 7 {
			per = in.Code[:3] // EUR/USD
		}
		return l.Currency, per
	})
	return out
}

// KindSpread is the Info.Kind of an expression.
const KindSpread = "spread"

// Search also completes expressions: codes without an exchange in one are
// looked up, and the last is taken as still being typed.
func (p Spreads) Search(ctx context.Context, query SearchQuery) ([]SearchResult, error) {
	if query.Limited() { // an expression is of no single market
		return p.Provider.Search(ctx, query)
	}
	q, limit := strings.TrimSpace(query.Text), query.Limit
	if e := exprOf(q); e != nil {
		if got, err := p.searchExpr(ctx, e, limit); len(got) > 0 || err != nil {
			return got, err
		}
	}
	got, err := p.Provider.Search(ctx, query)
	if err != nil || !strings.Contains(q, "-") || slices.ContainsFunc(got, func(r SearchResult) bool { return strings.EqualFold(r.Code, q) }) {
		return got, err
	}
	// KO-GE reads like a class of KO's shares, but there is none.
	if e := exprOf(strings.ReplaceAll(q, "-", " - ")); e != nil {
		if spreads, err := p.searchExpr(ctx, e, limit); err == nil {
			got = append(spreads, got...)
		}
	}
	return got[:min(len(got), max(limit, 0))], nil
}

// searchExpr finds nothing where a leg but the last is not a known code.
func (p Spreads) searchExpr(ctx context.Context, e *symexpr.Expr, limit int) ([]SearchResult, error) {
	last := e.Legs[len(e.Legs)-1]
	found := map[string]string{}
	var more []SearchResult
	for _, l := range e.Legs {
		_, code, named := strings.Cut(l, ":")
		if named {
			found[l] = l
			if l != last {
				continue
			}
		} else {
			code = l
		}
		hits, err := p.Provider.Search(ctx, SearchQuery{Text: code, Limit: 12})
		if err != nil {
			return nil, err
		}
		if i := slices.IndexFunc(hits, func(r SearchResult) bool { return strings.EqualFold(r.Code, l) }); i >= 0 && !named {
			found[l] = hits[i].Symbol
		}
		if l == last {
			more = hits
		} else if found[l] == "" {
			return nil, nil
		}
	}
	var out []SearchResult
	add := func(name string) {
		x, ok := e.Map(func(l string) (string, bool) {
			if l == last {
				return name, true
			}
			return found[l], true
		})
		if !ok || len(out) >= limit {
			return
		}
		sym := x.String()
		if len(sym) <= symexpr.MaxLen && !slices.ContainsFunc(out, func(r SearchResult) bool { return r.Symbol == sym }) {
			out = append(out, SearchResult{Symbol: sym, Code: ShortName(sym), Kind: KindSpread})
		}
	}
	if s := found[last]; s != "" {
		add(s)
	}
	for _, r := range more {
		add(r.Symbol)
	}
	return out, nil
}
