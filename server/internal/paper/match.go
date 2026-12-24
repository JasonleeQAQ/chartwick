package paper

import (
	"math"
	"slices"
)

// A bar is worked through in phases: its open, its inside, its close.
const (
	atOpen = iota + 1
	inside
	atClose
)

// price takes a bar of size seconds, or a quote (size 0), of sym through the
// account. Nothing tells the way a price took inside a bar, so the worse is
// assumed: stop-losses come before everything else, take-profits last, and an
// order that opened a position inside a bar can only be stopped out in it.
func (s *step) price(sym string, b Bar, size int64) {
	a := s.a
	if !good(b.O) || !good(b.H) || !good(b.L) || !good(b.C) {
		return
	}
	b.H, b.L = max(b.H, b.O, b.C), min(b.L, b.O, b.C)
	s.expire(sym, b.T, size == 0)
	old := a.Marks[sym]
	mark := func(p float64) { a.Marks[sym] = Mark{Price: p, T: b.T} }

	s.phase, s.barT = atOpen, b.T
	mark(b.O)
	s.each(sym, b, size, func(o *Order) bool {
		p, ok := s.at(o, b.O, size > 0 || s.opens)
		return ok && s.execute(o, p, b.T)
	})
	s.liquidate(sym, b, b.O)

	if size > 0 {
		s.phase = inside
		s.stops(sym, b, size)
		for _, tp := range []bool{false, true} {
			s.each(sym, b, size, func(o *Order) bool {
				if (o.Role == RoleTP) != tp || o.Role == RoleSL || o.born == inside {
					return false
				}
				p, ok := s.within(o, b)
				if !ok || !s.execute(o, p, b.T) {
					return false
				}
				s.stops(sym, b, size)
				return true
			})
		}

		s.phase = atClose
		mark(b.C)
		s.trail(sym, b, size)
		for _, o := range slices.Clone(a.Orders) {
			// The close also counts for orders made during the bar, and for
			// stops that moved up with it.
			if o.Symbol != sym || o.Status != Working || o.born == 0 && o.Since >= b.T+size || o.born == inside && o.Role == RoleTP {
				continue
			}
			if p, ok := s.at(o, b.C, false); ok {
				s.execute(o, p, b.T)
			}
		}
		s.liquidate(sym, Bar{T: b.T + size - 1, O: b.C, H: b.C, L: b.C, C: b.C}, b.C)
	}
	for _, o := range a.Orders {
		o.born = 0
	}
	for _, p := range a.Positions {
		p.born = 0
	}
	s.phase = 0
	if old.T > b.T+size {
		a.Marks[sym] = old
	} else {
		a.Marks[sym] = Mark{Price: b.C, T: b.T}
	}
	if len(a.Positions) > 0 {
		e, _ := a.totals()
		s.watch(e)
	}
}

// each offers the working orders of sym that were there when b opened to
// try, stop-losses first, until none is filled any more.
func (s *step) each(sym string, b Bar, size int64, try func(*Order) bool) {
	list := slices.Clone(s.a.Orders)
	s.nearer(list, b.O)
	for r := range 3 {
		for _, o := range list {
			// A fill may have ended others.
			if rank(o) == r && o.Symbol == sym && o.Status == Working && (o.Since <= b.T || size == 0 || o.born != 0) {
				try(o)
			}
		}
	}
}

func rank(o *Order) int {
	switch o.Role {
	case RoleSL:
		return 0
	case RoleTP:
		return 2
	}
	return 1
}

// trigger is where a stop goes off by the prices of this step.
func (s *step) trigger(o *Order) float64 {
	if o.Type == Trailing && s.source == SourceMinute {
		return s.a.trailStop(o, o.BarExtreme)
	}
	return o.Stop
}

func (s *step) slipped(o *Order, p float64) float64 {
	return max(clean(p+sign(o.Side)*s.a.Settings.Slippage*s.a.Facts[o.Symbol].Tick), 0)
}

// at is what o fills at when the price is p, if it does. A limit that opens
// better gets the better price; a quote only says that the limit was passed.
func (s *step) at(o *Order, p float64, open bool) (float64, bool) {
	up := sign(o.Side)
	limit := func(fresh bool) (float64, bool) {
		if (p-o.Limit)*up > 0 {
			return 0, false
		}
		if open || fresh {
			return p, true
		}
		return o.Limit, true
	}
	switch o.Type {
	case Market:
		return s.slipped(o, p), true
	case Limit:
		return limit(false)
	case Stop, Trailing:
		if stop := s.trigger(o); (p-stop)*up >= 0 {
			// A stop that followed the price inside the bar was passed on the way.
			if s.phase == atClose && o.Since <= s.barT {
				p = stop
			}
			return s.slipped(o, p), true
		}
		if o.Type == Trailing {
			s.follow(o, p)
		}
	case StopLimit:
		fresh := false
		if !o.Triggered {
			if (p-o.Stop)*up < 0 {
				return 0, false
			}
			o.Triggered, fresh, s.dirty = true, true, true
		}
		return limit(fresh)
	}
	return 0, false
}

// within is what o fills at inside b, when its open did not fill it.
func (s *step) within(o *Order, b Bar) (float64, bool) {
	reached := func(p float64) bool { return b.L <= p && p <= b.H }
	switch o.Type {
	case Limit:
		return o.Limit, reached(o.Limit)
	case Stop, Trailing:
		p := s.trigger(o)
		return s.slipped(o, p), reached(p)
	case StopLimit:
		if o.Triggered {
			return o.Limit, reached(o.Limit)
		}
		if reached(o.Stop) {
			o.Triggered, s.dirty = true, true
			return o.Stop, (o.Stop-o.Limit)*sign(o.Side) <= 0
		}
	}
	return 0, false
}

// stops goes through the stop-losses b reaches, the nearest first, and a
// forced closing where that comes before them.
func (s *step) stops(sym string, b Bar, size int64) {
	for {
		p := s.a.Positions[sym]
		if p == nil || p.Since > b.T && p.born == 0 {
			return
		}
		up := sign(sideOf(p.Qty))
		var next *Order
		at := 0.0
		for _, o := range s.a.Orders {
			if o.Symbol != sym || o.Role != RoleSL || o.Since > b.T && o.born == 0 {
				continue
			}
			if stop := s.trigger(o); b.L <= stop && stop <= b.H && (next == nil || (stop-at)*up > 0) {
				next, at = o, stop
			}
		}
		if liq := s.a.liquidation(sym); next == nil || liq > 0 && (liq-at)*up > 0 {
			worst := b.L
			if up < 0 {
				worst = b.H
			}
			s.liquidate(sym, b, worst)
			return
		}
		if !s.execute(next, s.slipped(next, at), b.T) {
			return
		}
	}
}

// liquidate closes the position by force when at takes equity below the
// maintenance margin.
func (s *step) liquidate(sym string, b Bar, at float64) {
	a := s.a
	p := a.Positions[sym]
	if p == nil || p.Since > b.T && p.born == 0 && s.source != SourceQuote {
		return
	}
	liq := a.liquidation(sym)
	up := sign(sideOf(p.Qty))
	if liq == 0 || (at-liq)*up > 0 {
		return
	}
	price := liq
	if (b.O-liq)*up <= 0 {
		price = b.O
	}
	o := &Order{ID: a.newID(), Symbol: sym, Side: opposite(sideOf(p.Qty)), Type: Market, Qty: math.Abs(p.Qty), TIF: GTC,
		Status: Working, Reason: ReasonLiquidation, CreatedAt: s.now, Since: s.now}
	a.Orders = append(a.Orders, o)
	s.fill(o, o.Qty, price, b.T)
	s.event("margin_call", o, nil)
}

// follow moves a trailing stop after a price that is better than all before.
func (s *step) follow(o *Order, p float64) {
	better := func(x float64) float64 {
		if x == 0 || (p-x)*sign(o.Side) < 0 {
			return p
		}
		return x
	}
	if s.source != SourceQuote {
		o.BarExtreme = better(o.BarExtreme)
	}
	if e := better(o.Extreme); e != o.Extreme {
		o.Extreme = e
		o.Stop = s.a.trailStop(o, e)
		s.dirty = true
	}
}

func (s *step) trail(sym string, b Bar, size int64) {
	for _, o := range s.a.Orders {
		if o.Symbol != sym || o.Type != Trailing {
			continue
		}
		switch {
		case (o.Since <= b.T || o.born != 0) && o.born != inside:
			if o.Side == Sell {
				s.follow(o, b.H)
			} else {
				s.follow(o, b.L)
			}
		case o.Since < b.T+size:
			s.follow(o, b.C)
		}
	}
}

// execute fills o at price if there is something to fill and money for it.
// It is false when nothing was traded.
func (s *step) execute(o *Order, price float64, t int64) bool {
	a := s.a
	if !good(price) {
		return false
	}
	qty := o.Qty
	if o.Role != "" {
		p := a.Positions[o.Symbol]
		if p == nil || p.Qty*sign(o.Side) >= 0 {
			s.finish(o, Cancelled, ReasonPosition)
			return false
		}
		qty = min(qty, math.Abs(p.Qty))
	}
	if !a.affordable(o, qty, price) {
		s.finish(o, Rejected, ReasonMargin)
		return false
	}
	s.fill(o, qty, price, t)
	return true
}

func (s *step) expire(sym string, t int64, all bool) {
	for _, o := range slices.Clone(s.a.Orders) {
		if o.ExpiresAt > 0 && o.ExpiresAt <= t && (all || o.Symbol == sym) {
			s.finish(o, Expired, ReasonTimeInForce)
		}
	}
}
