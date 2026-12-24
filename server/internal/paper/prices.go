package paper

import (
	"context"
	"log"
	"maps"
	"slices"
	"time"

	"chartwick/internal/provider"
)

type rate struct {
	usd float64 // one unit in dollars
	at  time.Time
}

// The pairs that tell what a currency is worth; true where the dollar comes first.
var ratePairs = map[string]bool{"EUR": false, "GBP": false, "AUD": false, "NZD": false, "JPY": true, "CAD": true, "CHF": true, "CNY": true, "HKD": true}

const (
	rateAge   = 12 * time.Hour
	rateRetry = 5 * time.Minute
)

// inUSD is what a unit of cur is worth by the last daily close, 0 when
// nothing tells.
func (m *Manager) inUSD(ctx context.Context, cur string) float64 {
	if cur == "USD" {
		return 1
	}
	inverse, ok := ratePairs[cur]
	if !ok {
		return 0
	}
	m.mu.Lock()
	r := m.rates[cur]
	m.mu.Unlock()
	if time.Since(r.at) < rateRetry || r.usd > 0 && time.Since(r.at) < rateAge {
		return r.usd
	}
	sym := "FX:" + cur + "USD"
	if inverse {
		sym = "FX:USD" + cur
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	got, err := m.cfg.Bars(ctx, sym, "1D", false, 0, 2)
	r.at = time.Now()
	if n := len(got); err == nil && n > 0 && good(got[n-1].C) {
		r.usd = got[n-1].C
		if inverse {
			r.usd = 1 / r.usd
		}
	}
	m.mu.Lock()
	m.rates[cur] = r
	m.mu.Unlock()
	return r.usd
}

// learn gets the hours and facts of a symbol for an account in currency.
func (m *Manager) learn(ctx context.Context, sym, currency string) (Facts, error) {
	info, err := m.cfg.Info(ctx, sym)
	if err != nil {
		return Facts{}, err
	}
	f := factsOf(info)
	if f.Currency == currency {
		f.Rate = 1
	} else if from, to := m.inUSD(ctx, f.Currency), m.inUSD(ctx, currency); from > 0 && to > 0 {
		f.Rate = from / to
	}
	m.mu.Lock()
	m.hours[sym] = scheduleOf(info)
	m.mu.Unlock()
	return f, nil
}

// prepare makes sure that an account knows a symbol.
func (m *Manager) prepare(ctx context.Context, id, symbol string) (string, error) {
	sym, ok := m.cfg.Normalize(symbol)
	if !ok {
		return "", provider.ErrSymbol
	}
	m.mu.Lock()
	a := m.find(id)
	if a == nil {
		m.mu.Unlock()
		return "", ErrNotFound
	}
	currency := a.Currency
	_, hours := m.hours[sym]
	known := hours && a.Facts[sym].Rate > 0
	m.mu.Unlock()
	if known {
		return sym, nil
	}
	f, err := m.learn(ctx, sym, currency)
	if err != nil {
		return "", err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if a := m.find(id); a != nil && a.Currency == currency {
		m.setFacts(a, sym, f)
	}
	return sym, nil
}

// setFacts keeps what is known when f knows less.
func (m *Manager) setFacts(a *Account, sym string, f Facts) {
	if f.Rate == 0 {
		f.Rate = a.Facts[sym].Rate
	}
	a.Facts[sym] = f
	// What was only looked at need not be kept for good.
	if len(a.Facts) > maxKnown {
		other := func(x string) bool { return x != sym && !a.concerned(x) }
		maps.DeleteFunc(a.Facts, func(x string, _ Facts) bool { return other(x) })
		maps.DeleteFunc(a.Marks, func(x string, _ Mark) bool { return other(x) })
		maps.DeleteFunc(a.Checked, func(x string, _ int64) bool { return other(x) })
		maps.DeleteFunc(a.Moves, func(x string, _ *Moves) bool { return other(x) })
	}
}

const maxKnown = 4 * MaxSymbols

const (
	quoteAge = 15      // seconds a quote counts as the present price
	tradeAge = 30 * 60 // after the last sign of trading; some sources are a quarter of an hour late
)

// pulse is what tells that a symbol trades. A quote has no time: on a holiday,
// or before the first trade of a day, sources go on giving the last close.
type pulse struct {
	quote float64
	at    int64 // when the quote last changed, or the newest one-minute bar ended
}

func (m *Manager) tradesLocked(sym string, now int64) bool { return now-m.pulses[sym].at < tradeAge }

func (m *Manager) barSeenLocked(sym string, end int64) {
	p := m.pulses[sym]
	p.at = max(p.at, end)
	m.pulses[sym] = p
}

// freshen sees to it that there is a present price of sym: that of the feed,
// or the newest one-minute bar's when the feed has not told one lately.
func (m *Manager) freshen(ctx context.Context, id, sym string) {
	now := m.now()
	m.mu.Lock()
	q := m.quotes[sym]
	a := m.find(id)
	if a == nil || a.Kind == KindReplay || now-q.T < quoteAge && m.tradesLocked(sym, now) {
		m.mu.Unlock()
		return
	}
	extended := a.Settings.Extended
	m.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	got, err := m.cfg.Bars(ctx, sym, "1m", extended, 0, 2)
	if err != nil || len(got) == 0 {
		return
	}
	b := got[len(got)-1]
	t := min(now, b.T+59)
	m.mu.Lock()
	if q := m.quotes[sym]; t > q.T && good(b.C) {
		m.quotes[sym] = Mark{Price: b.C, T: t}
	}
	m.barSeenLocked(sym, t)
	m.mu.Unlock()
}

// OnQuote takes a price of the live feed.
func (m *Manager) OnQuote(sym string, last float64) {
	if !good(last) {
		return
	}
	now := m.now()
	m.mu.Lock()
	defer m.mu.Unlock()
	before := m.quotes[sym].T
	m.quotes[sym] = Mark{Price: last, T: now}
	p := m.pulses[sym]
	gap := now - p.at
	opens := false
	if p.quote > 0 && last != p.quote {
		opens = gap >= tradeAge
		p.at = now
	}
	p.quote = last
	m.pulses[sym] = p
	h, known := m.hours[sym]
	if !known {
		return // the poller finds out
	}
	for _, a := range m.accounts {
		if a.Kind != KindPaper || !a.concerned(sym) {
			continue
		}
		if x := (&step{a: a, now: now, source: SourceQuote}); m.movedLocked(x, sym, last, now, gap) {
			m.done(x)
		}
		if !h.Open(now, a.Settings.Extended) || !m.tradesLocked(sym, now) {
			if m.jumpedLocked(a, sym, last, now, gap) {
				continue
			}
			a.Marks[sym] = Mark{Price: last, T: now}
			continue
		}
		if m.jumpedLocked(a, sym, last, now, gap) {
			continue // the poller finds out whether it was a split
		}
		s := &step{a: a, now: now, source: SourceQuote}
		// The first price after a pause, or in this account's hours, is that of an
		// opening: whoever waited at a limit gets it, as at the open of a bar.
		s.opens = opens || before > 0 && !h.Open(before, a.Settings.Extended)
		_ = try(func() error { s.price(sym, Bar{T: now, O: last, H: last, L: last, C: last}, 0); return nil })
		m.done(s)
	}
}

// done notes what a step did without waiting for the disk.
func (m *Manager) done(s *step) {
	if !s.dirty {
		return
	}
	s.a.Rev++
	m.gen++
	if len(s.events) > 0 {
		m.outbox = append(m.outbox, outgoing{s.a.ID, s.events})
		m.poke()
		return
	}
	if !slices.ContainsFunc(m.outbox, func(x outgoing) bool { return x.id == s.a.ID }) {
		m.outbox = append(m.outbox, outgoing{s.a.ID, nil})
	}
	m.soonLocked(lazily)
}

func (a *Account) concerned(sym string) bool {
	return a.Positions[sym] != nil || slices.ContainsFunc(a.Orders, func(o *Order) bool { return o.Symbol == sym })
}

// symbols are those with a position or an order.
func (a *Account) symbols() []string {
	var out []string
	for sym := range a.Positions {
		out = append(out, sym)
	}
	for _, o := range a.Orders {
		if !slices.Contains(out, o.Symbol) {
			out = append(out, o.Symbol)
		}
	}
	slices.Sort(out)
	return out
}

// symbolsLocked are those the live accounts need prices of.
func (m *Manager) symbolsLocked() []string {
	seen := map[string]bool{}
	for _, a := range m.accounts {
		if a.Kind == KindPaper {
			for _, sym := range a.symbols() {
				seen[sym] = true
			}
		}
	}
	return slices.Sorted(maps.Keys(seen))
}

// crowdedLocked is whether a may not have one more symbol.
func (m *Manager) crowdedLocked(a *Account, sym string) bool {
	if a.Kind != KindPaper {
		return !a.concerned(sym) && len(a.symbols()) >= MaxSymbols
	}
	list := m.symbolsLocked()
	return len(list) >= MaxSymbols && !slices.Contains(list, sym)
}

func (m *Manager) syncPins() {
	m.pinMu.Lock() // the last call must tell the last state
	defer m.pinMu.Unlock()
	m.mu.Lock()
	want := m.symbolsLocked()
	pin := m.pin
	same := slices.Equal(want, m.pinned)
	if pin != nil {
		m.pinned = want
	}
	m.mu.Unlock()
	if pin != nil && !same {
		pin(want)
	}
}

func (m *Manager) poller() {
	defer close(m.pollDone)
	t := time.NewTicker(m.cfg.Every)
	defer t.Stop()
	m.Poll(m.ctx)
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-t.C:
			m.Poll(m.ctx)
		}
	}
}

// Poll takes the one-minute bars since the last look through the accounts:
// what happened while the server was off, and what the quotes jumped over.
func (m *Manager) Poll(ctx context.Context) {
	m.pollMu.Lock()
	defer m.pollMu.Unlock()
	type job struct{ id, sym, currency string }
	var jobs []job
	m.mu.Lock()
	for _, a := range m.accounts {
		if a.Kind != KindPaper {
			continue
		}
		for _, sym := range a.symbols() {
			jobs = append(jobs, job{a.ID, sym, a.Currency})
		}
	}
	m.mu.Unlock()
	// Whose minutes are not gone through: what was held is not known either.
	behind := map[job]bool{}
	for _, j := range jobs {
		if ctx.Err() != nil {
			return
		}
		f, err := m.learn(ctx, j.sym, j.currency)
		if err != nil {
			behind[j] = true
			continue
		}
		m.mu.Lock()
		if a := m.find(j.id); a != nil && a.Currency == j.currency {
			m.setFacts(a, j.sym, f)
		}
		m.mu.Unlock()
		if m.divide(ctx, j.id, j.sym, 20*time.Second) {
			behind[j] = true
			continue
		}
		if err := m.catchUp(ctx, j.id, j.sym); err != nil && ctx.Err() == nil {
			behind[j] = true
			log.Printf("warn paper trading bars %s err=%v", j.sym, err)
		}
	}
	jobs = nil
	m.mu.Lock()
	now := m.now()
	for _, a := range m.accounts {
		if a.Kind != KindPaper || m.cfg.Dividends == nil {
			continue
		}
		for _, sym := range a.payers(now) {
			jobs = append(jobs, job{a.ID, sym, a.Currency})
		}
	}
	m.mu.Unlock()
	for _, j := range jobs {
		if ctx.Err() != nil {
			return
		}
		if !behind[j] {
			m.payOut(ctx, j.id, j.sym)
		}
	}
	m.mu.Lock()
	now = m.now()
	for _, a := range m.accounts {
		if a.Kind != KindPaper {
			continue
		}
		s := &step{a: a, now: now, source: SourceQuote}
		s.expire("", now, true)
		if n := len(a.Equity); len(a.Positions) > 0 && (n == 0 || now-a.Equity[n-1].T >= 300) {
			s.sample(now)
		}
		m.done(s)
		m.marksMoved = m.marksMoved || len(a.Positions) > 0
	}
	m.forgetLocked(now)
	m.mu.Unlock()
	m.poke()
	m.syncPins()
}

// forgetLocked lets go of symbols nobody has asked for in a day.
func (m *Manager) forgetLocked(now int64) {
	want := m.symbolsLocked()
	for sym := range m.hours {
		if now-m.quotes[sym].T > 86_400 && !slices.Contains(want, sym) {
			delete(m.hours, sym)
			delete(m.told, sym)
		}
	}
	for sym, q := range m.quotes {
		if now-q.T > 86_400 {
			delete(m.quotes, sym)
			delete(m.pulses, sym)
		}
	}
}

const page = 2000

// since is the start of the first minute that still matters for sym.
func (a *Account) since(sym string) int64 {
	from := int64(0)
	least := func(t int64) {
		if from == 0 || t < from {
			from = t
		}
	}
	if p := a.Positions[sym]; p != nil {
		least(p.Since)
	}
	for _, o := range a.Orders {
		if o.Symbol == sym {
			least(o.Since)
		}
	}
	return max(from-from%60, a.Checked[sym])
}

func (m *Manager) catchUp(ctx context.Context, id, sym string) error {
	for range 50 {
		now := m.now()
		m.mu.Lock()
		a := m.find(id)
		if a == nil || !a.concerned(sym) {
			m.mu.Unlock()
			return nil
		}
		from, extended := a.since(sym), a.Settings.Extended
		m.mu.Unlock()
		if from+60 > now {
			return nil
		}
		fctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		got, err := m.cfg.Bars(fctx, sym, "1m", extended, from, page)
		cancel()
		if err != nil {
			return err
		}
		m.mu.Lock()
		a = m.find(id)
		if a == nil {
			m.mu.Unlock()
			return nil
		}
		s := &step{a: a, now: now, source: SourceMinute}
		h, last := m.hours[sym], int64(0)
		if n := len(got); n > 0 {
			m.barSeenLocked(sym, min(now, got[n-1].T+60))
		}
		for _, b := range got {
			if b.T < a.Checked[sym] || b.T < from || b.T+60 > now {
				continue
			}
			if h.Open(b.T, extended) {
				gap := b.T - a.Checked[sym]
				m.movedLocked(s, sym, b.O, b.T, gap)
				if m.jumpedLocked(a, sym, b.O, now, gap) {
					m.done(s)
					m.mu.Unlock()
					return nil
				}
				_ = try(func() error { s.price(sym, b, 60); return nil })
			}
			last = b.T + 60
			a.Checked[sym] = last
		}
		m.done(s)
		m.mu.Unlock()
		if last == 0 || len(got) < page {
			return nil
		}
	}
	return nil
}
