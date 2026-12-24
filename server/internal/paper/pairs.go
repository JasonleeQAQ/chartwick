package paper

import (
	"math"
	"slices"
)

// Two entries of one symbol can be a pair: when one of them fills, the other
// is cancelled. They carry the same Group, as a take-profit and its stop-loss
// do, and fill ends the rest of a group; versions before 0.10 do so too.

// entersWith is whether two orders are entries of one pair.
func entersWith(a, b *Order) bool {
	return a != b && a.Role == "" && b.Role == "" && a.Group != "" && a.Group == b.Group
}

// partner is the other working entry of a pair, nil for an order by itself.
func (a *Account) partner(o *Order) *Order {
	if i := slices.IndexFunc(a.Orders, func(x *Order) bool { return entersWith(o, x) }); i >= 0 {
		return a.Orders[i]
	}
	return nil
}

func (a *Account) pair(o, other *Order) {
	for _, x := range []*Order{o, other} {
		if p := a.partner(x); p != nil {
			p.Group = ""
		}
		x.Group = ""
	}
	o.Group = "g" + o.ID
	other.Group = o.Group
}

// passed is whether o would fill at the price of now.
func (a *Account) passed(o *Order) bool {
	return o.Type == Market || o.Type == Limit && (a.Marks[o.Symbol].Price-o.Limit)*sign(o.Side) <= 0
}

// placePair puts r and the order it carries in, both or neither. The one that
// is refused is given back; it is the only one that is kept then.
func (s *step) placePair(r Request, h Schedule, open bool) (*Order, error) {
	a := s.a
	two := *r.OCO
	if two.OCO != nil {
		return nil, invalid("a pair has two orders")
	}
	two.Symbol, two.ClientID = r.Symbol, ""
	if err := two.check(); err != nil {
		return nil, err
	}
	if r.Type == Market || two.Type == Market {
		return nil, invalid("a market order cannot be one of a pair")
	}
	if a.room() < 2+exitsOf(r.Levels)+exitsOf(two.Levels) {
		return nil, ErrLimit
	}
	var orders []*Order
	for _, x := range []Request{r, two} {
		o, _, _, reason := s.draft(x, h, open)
		if reason == "" && a.passed(o) {
			reason = ReasonPairNow
		}
		if reason != "" {
			o.ClientID = r.ClientID
			a.Orders = append(a.Orders, o)
			s.finish(o, Rejected, reason)
			return o, nil
		}
		orders = append(orders, o)
	}
	a.Orders = append(a.Orders, orders...)
	a.pair(orders[0], orders[1])
	for _, o := range orders {
		s.journal("placed", orderArgs(o))
		s.event("placed", o, nil)
	}
	return orders[0], nil
}

// pairable is the working order that o may become a pair with.
func (a *Account) pairable(o *Order, id string) (*Order, error) {
	other, err := a.working(id)
	if err != nil {
		return nil, err
	}
	if o == other || o.Symbol != other.Symbol || o.Role != "" || other.Role != "" {
		return nil, invalid("only two entries of one symbol can be a pair")
	}
	if o.Type == Market || other.Type == Market {
		return nil, invalid("a market order cannot be one of a pair")
	}
	return other, nil
}

// nearer brings the two orders of a pair into the order in which a price that
// begins at open is likely to reach them: nothing tells the way inside a bar.
func (s *step) nearer(list []*Order, open float64) {
	far := func(o *Order) float64 {
		if o.Type == Limit || o.Triggered {
			return math.Abs(o.Limit - open)
		}
		return math.Abs(s.trigger(o) - open)
	}
	for i := range list {
		for j := i + 1; j < len(list); j++ {
			if entersWith(list[i], list[j]) && far(list[j]) < far(list[i]) {
				list[i], list[j] = list[j], list[i]
			}
		}
	}
}
