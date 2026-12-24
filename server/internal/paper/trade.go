package paper

import (
	"context"
	"encoding/json"
	"math"
	"time"
)

// Feed is bars of a replay: those that became visible since the last ones.
type Feed struct {
	Symbol string `json:"symbol"`
	Size   int64  `json:"size"` // seconds a bar lasts
	Bars   []Bar  `json:"bars"`
}

const (
	MaxFeed = 5000            // bars at once
	maxTime = 100_000_000_000 // seconds; a bar cannot be later
)

func (f *Feed) check() error {
	if len(f.Bars) > MaxFeed {
		return invalid("at most %d bars", MaxFeed)
	}
	if f.Size < 1 || f.Size > 366*86_400 {
		return invalid("size is missing")
	}
	for i, b := range f.Bars {
		if b.T <= 0 || b.T > maxTime || !good(b.O) || !good(b.H) || !good(b.L) || !good(b.C) || i > 0 && b.T <= f.Bars[i-1].T {
			return invalid("bars must have prices and be in order")
		}
	}
	return nil
}

func (s *step) feed(f Feed) {
	a := s.a
	for _, b := range f.Bars {
		if b.T < a.Checked[f.Symbol] {
			continue
		}
		if a.Clock == 0 { // the account began today: in the replay that is before its first bar
			for i := range a.Equity {
				a.Equity[i].T = b.T - 1
			}
			for i := range a.Ledger {
				a.Ledger[i].T = b.T - 1
			}
		}
		// The bars of a jump come one symbol after the other: this one's time is its
		// own, though another has been at the end already.
		s.now = b.T + f.Size
		a.Clock = max(a.Clock, s.now)
		s.price(f.Symbol, b, f.Size)
		a.Checked[f.Symbol] = b.T + f.Size
		if len(a.Positions) > 0 {
			s.sample(b.T)
		}
		s.dirty = true
	}
}

// About is what an order ticket needs to know of a symbol.
type About struct {
	Symbol string  `json:"symbol"`
	Facts  Facts   `json:"facts"`
	Open   bool    `json:"open"` // would a market order fill now?
	Price  float64 `json:"price"`
	T      int64   `json:"t"`
}

func (m *Manager) About(ctx context.Context, id, symbol string) (About, error) {
	sym, err := m.prepare(ctx, id, symbol)
	if err != nil {
		return About{}, err
	}
	m.freshen(ctx, id, sym)
	m.mu.Lock()
	defer m.mu.Unlock()
	a := m.find(id)
	if a == nil {
		return About{}, ErrNotFound
	}
	mark := a.Marks[sym]
	if q := m.quotes[sym]; a.Kind != KindReplay && q.T >= mark.T {
		mark = q
	}
	now := m.now()
	open := a.Kind == KindReplay || m.hours[sym].Open(now, a.Settings.Extended) && m.tradesLocked(sym, now)
	return About{Symbol: sym, Facts: a.Facts[sym], Open: open, Price: mark.Price, T: mark.T}, nil
}

// Replay takes bars of a replay through a replay account.
func (m *Manager) Replay(ctx context.Context, id string, f Feed) (json.RawMessage, []Event, error) {
	sym, err := m.prepare(ctx, id, f.Symbol)
	if err != nil {
		return nil, nil, err
	}
	f.Symbol = sym
	if err := f.check(); err != nil {
		return nil, nil, err
	}
	var events []Event
	clock := int64(0)
	for {
		part := f
		part.Bars = f.Bars[:min(feedPart, len(f.Bars))]
		f.Bars = f.Bars[len(part.Bars):]
		raw, happened, at, err := m.replayPart(id, part, clock)
		if err != nil {
			return nil, nil, err
		}
		events, clock = append(events, happened...), at
		if len(f.Bars) == 0 || ctx.Err() != nil {
			return raw, events, nil
		}
	}
}

// feedPart is how many bars go through an account at once; in between, the
// quotes of the live accounts and the alerts behind them get their turn.
const feedPart = 200

// replayPart gives the account's time after f; before it was at least clock.
func (m *Manager) replayPart(id string, f Feed, clock int64) (json.RawMessage, []Event, int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	a := m.find(id)
	if a == nil {
		return nil, nil, 0, ErrNotFound
	}
	if a.Kind != KindReplay {
		return nil, nil, 0, invalid("not a replay account")
	}
	if a.Clock < clock {
		return nil, nil, 0, invalid("the account was reset")
	}
	s := &step{a: a, now: a.Clock, source: SourceReplay}
	err := try(func() error { s.feed(f); return nil })
	if s.dirty {
		// Not waited for: the browser can send bars again, and up to ten come a second.
		a.Rev++
		m.gen++
		m.soonLocked(lazily)
	}
	raw, _ := m.viewLocked(id)
	return raw, s.events, a.Clock, err
}

// Place puts an order in; feed are the bars a replay account is to know first.
func (m *Manager) Place(ctx context.Context, id string, r Request, feed *Feed) (json.RawMessage, *Order, error) {
	var out Order
	raw, err := m.order(ctx, id, r.Symbol, feed, func(s *step, sym string, h Schedule, open bool) error {
		r.Symbol = sym
		if s.a.byClient(r.ClientID) == nil && m.crowdedLocked(s.a, sym) {
			return ErrLimit
		}
		o, err := s.place(r, h, open)
		if o != nil {
			out = *o
		}
		return err
	})
	return raw, &out, err
}

// order runs fn when the price and the hours of a symbol are known.
func (m *Manager) order(ctx context.Context, id, symbol string, feed *Feed, fn func(s *step, sym string, h Schedule, open bool) error) (json.RawMessage, error) {
	sym, err := m.prepare(ctx, id, symbol)
	if err != nil {
		return nil, err
	}
	if feed != nil {
		feed.Symbol = sym
		if err := feed.check(); err != nil {
			return nil, err
		}
	}
	m.freshen(ctx, id, sym)
	if m.divide(ctx, id, sym, 3*time.Second) {
		return nil, invalid("%s", ReasonSplit)
	}
	raw, _, err := m.do(id, func(s *step) error {
		h := m.hours[sym]
		open := true
		if s.a.Kind == KindReplay {
			if feed != nil {
				s.feed(*feed)
			}
		} else {
			open = h.Open(s.now, s.a.Settings.Extended) && m.tradesLocked(sym, s.now)
			if q := m.quotes[sym]; q.T >= s.a.Marks[sym].T && good(q.Price) {
				s.a.Marks[sym] = q
			}
		}
		err := fn(s, sym, h, open)
		if err != nil && s.dirty { // the bars went in all the same
			s.a.Rev++
			m.gen++
			m.poke()
		}
		return err
	})
	return raw, err
}

func (m *Manager) Modify(ctx context.Context, id, order string, c Change) (json.RawMessage, *Order, error) {
	m.mu.Lock()
	sym := ""
	if a := m.find(id); a != nil {
		o, err := a.working(order)
		if err != nil {
			m.mu.Unlock()
			return nil, nil, err
		}
		sym = o.Symbol
	}
	m.mu.Unlock()
	var out Order
	raw, err := m.order(ctx, id, sym, nil, func(s *step, _ string, h Schedule, open bool) error {
		o, err := s.modify(order, c, h, open)
		if o != nil {
			out = *o
		}
		return err
	})
	return raw, &out, err
}

func (m *Manager) Cancel(id, order string) (json.RawMessage, error) {
	raw, _, err := m.do(id, func(s *step) error {
		_, err := s.cancel(order)
		return err
	})
	return raw, err
}

func (m *Manager) CancelAll(id, symbol string) (json.RawMessage, error) {
	raw, _, err := m.do(id, func(s *step) error {
		s.cancelAll(symbol)
		return nil
	})
	return raw, err
}

// Close is a market order against a position: for qty of it, all of it with
// 0, or with reverse twice as much.
func (m *Manager) ClosePosition(ctx context.Context, id, symbol, clientID string, qty float64, reverse bool, feed *Feed) (json.RawMessage, *Order, error) {
	var out Order
	raw, err := m.order(ctx, id, symbol, feed, func(s *step, sym string, h Schedule, open bool) error {
		if o := s.a.byClient(clientID); o != nil {
			out = *o
			return nil
		}
		p := s.a.Positions[sym]
		if p == nil {
			return invalid("%s", ReasonNoPosition)
		}
		held := math.Abs(p.Qty)
		q := held
		switch {
		case reverse:
			q = 2 * held
		case qty > 0:
			q = min(qty, held)
		}
		o, err := s.place(Request{ClientID: clientID, Symbol: sym, Side: opposite(sideOf(p.Qty)), Type: Market, Qty: q}, h, open)
		if o != nil {
			out = *o
		}
		return err
	})
	return raw, &out, err
}

// Protect sets the take-profits and stop-losses of a position.
func (m *Manager) Protect(ctx context.Context, id, symbol string, levels []Level, feed *Feed) (json.RawMessage, error) {
	return m.order(ctx, id, symbol, feed, func(s *step, sym string, h Schedule, _ bool) error {
		return s.setExits(sym, levels, h)
	})
}
