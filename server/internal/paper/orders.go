package paper

import (
	"math"
	"slices"
)

// Request asks for a new order.
type Request struct {
	ClientID  string  `json:"clientId"`
	Symbol    string  `json:"symbol"`
	Side      string  `json:"side"`
	Type      string  `json:"type"`
	Qty       float64 `json:"qty"`
	Limit     float64 `json:"limit"`
	Stop      float64 `json:"stop"`
	Trail     *Trail  `json:"trail"`
	TIF       string  `json:"tif"`
	ExpiresAt int64   `json:"expiresAt"`
	Levels    []Level `json:"levels"`
	// OCO is a second entry of the same symbol: when one fills, the other goes.
	OCO *Request `json:"oco"`
}

func (r *Request) check() error {
	if len(r.ClientID) > 64 {
		return invalid("clientId is too long")
	}
	if r.Side != Buy && r.Side != Sell {
		return invalid("side must be buy or sell")
	}
	if !(r.Qty > 0) || r.Qty > 1e12 {
		return invalid("qty must be above 0")
	}
	r.Qty = clean(r.Qty)
	if r.Qty <= 0 {
		return invalid("qty is too small")
	}
	need := func(p float64, what string) error {
		if !good(p) || p > 1e12 {
			return invalid("%s must be above 0", what)
		}
		return nil
	}
	var err error
	switch r.Type {
	case Market:
		r.Limit, r.Stop, r.Trail = 0, 0, nil
	case Limit:
		r.Stop, r.Trail, err = 0, nil, need(r.Limit, "limit")
	case Stop:
		r.Limit, r.Trail, err = 0, nil, need(r.Stop, "stop")
	case StopLimit:
		r.Trail = nil
		if err = need(r.Limit, "limit"); err == nil {
			err = need(r.Stop, "stop")
		}
	case Trailing:
		r.Limit, r.Stop = 0, 0
		if r.Trail == nil {
			return invalid("a trailing stop needs trail")
		}
		err = r.Trail.check()
	default:
		return invalid("unknown order type")
	}
	if err != nil {
		return err
	}
	switch r.TIF {
	case "":
		r.TIF, r.ExpiresAt = GTC, 0
	case GTC, Day:
		r.ExpiresAt = 0
	case GTD:
		if r.ExpiresAt <= 0 {
			return invalid("expiresAt is missing")
		}
	default:
		return invalid("tif must be day, gtc or gtd")
	}
	return checkLevels(r.Levels, false)
}

func (t *Trail) check() error {
	if !good(t.Value) || t.Value > 1e12 {
		return invalid("trail must be above 0")
	}
	switch t.Unit {
	case "price", "ticks":
	case "percent":
		if t.Value >= 100 {
			return invalid("trail must be below 100 %%")
		}
	default:
		return invalid("trail unit must be price, ticks or percent")
	}
	return nil
}

func checkLevels(levels []Level, empty bool) error {
	if len(levels) > MaxLevels {
		return invalid("at most %d levels", MaxLevels)
	}
	sum := 0.0
	for _, l := range levels {
		if !(l.Percent > 0) || l.Percent > 100 {
			return invalid("a level's percent must be in 0 to 100")
		}
		sum += l.Percent
		if l.TP < 0 || l.SL < 0 || l.TP > 1e12 || l.SL > 1e12 || math.IsNaN(l.TP) || math.IsNaN(l.SL) {
			return invalid("a level's prices must be above 0")
		}
		if l.Trail != nil {
			if err := l.Trail.check(); err != nil {
				return err
			}
		}
		if !empty && l.TP == 0 && l.SL == 0 && l.Trail == nil {
			return invalid("a level needs tp, sl or trail")
		}
	}
	if sum > 100.001 {
		return invalid("the levels are for more than 100 %%")
	}
	return nil
}

// rightSide is whether levels are around ref for an entry on side.
func rightSide(levels []Level, side string, ref float64) bool {
	up := sign(side)
	for _, l := range levels {
		if l.TP > 0 && (l.TP-ref)*up <= 0 || l.SL > 0 && l.Trail == nil && (l.SL-ref)*up >= 0 {
			return false
		}
	}
	return true
}

func (a *Account) byClient(id string) *Order {
	if id == "" {
		return nil
	}
	is := func(o *Order) bool { return o.ClientID == id }
	if i := slices.IndexFunc(a.Orders, is); i >= 0 {
		return a.Orders[i]
	}
	if i := slices.IndexFunc(a.History, is); i >= 0 {
		return a.History[i]
	}
	return nil
}

func exitsOf(levels []Level) int {
	n := 0
	for _, l := range levels {
		if l.TP > 0 {
			n++
		}
		if l.SL > 0 || l.Trail != nil {
			n++
		}
	}
	return n
}

// room is how many more orders the account may have.
func (a *Account) room() int {
	n := MaxOpenOrders
	for _, o := range a.Orders {
		n -= 1 + exitsOf(o.Levels)
	}
	return n
}

// place puts an order in. The price is the account's mark of the symbol; with
// open the market trades now, otherwise the order waits for it to. A refused
// order is an order too, with the reason.
func (s *step) place(r Request, h Schedule, open bool) (*Order, error) {
	a := s.a
	if err := r.check(); err != nil {
		return nil, err
	}
	if o := a.byClient(r.ClientID); o != nil {
		return o, nil
	}
	if r.OCO != nil {
		return s.placePair(r, h, open)
	}
	// What fills or is refused at once takes no room: a full account can still be closed.
	atOnce := r.Type == Market && open && len(r.Levels) == 0
	if !atOnce && a.room() < 1+exitsOf(r.Levels) {
		return nil, ErrLimit
	}
	o, ref, marketable, reason := s.draft(r, h, open)
	a.Orders = append(a.Orders, o)
	if reason != "" {
		s.finish(o, Rejected, reason)
		return o, nil
	}
	s.journal("placed", orderArgs(o))
	if !marketable {
		s.event("placed", o, nil)
		return o, nil
	}
	if o.Type == Market {
		ref = s.slipped(o, ref)
	}
	s.execute(o, ref, a.Marks[o.Symbol].T)
	return o, nil
}

// draft is the order r asks for, the price it is judged at, whether that is
// the price of now, and why it is refused. It is not among the orders yet.
func (s *step) draft(r Request, h Schedule, open bool) (o *Order, ref float64, marketable bool, reason string) {
	a := s.a
	mark := a.Marks[r.Symbol]
	up := sign(r.Side)
	o = &Order{ID: a.newID(), ClientID: r.ClientID, Symbol: r.Symbol, Side: r.Side, Type: r.Type, Qty: r.Qty,
		Limit: r.Limit, Stop: r.Stop, Trail: r.Trail, TIF: r.TIF, ExpiresAt: r.ExpiresAt, Levels: r.Levels,
		Status: Working, CreatedAt: s.now, Since: s.now}
	refuse := func(why string) (*Order, float64, bool, string) { return o, 0, false, why }
	if o.TIF == Day {
		o.ExpiresAt = h.DayEnd(s.now, a.Settings.Extended)
	}
	if o.TIF == GTD && o.ExpiresAt <= s.now {
		return refuse(ReasonTimeInForce)
	}
	switch {
	case a.Facts[r.Symbol].Rate <= 0:
		return refuse(ReasonNoRate)
	case !good(mark.Price):
		return refuse(ReasonNoPrice)
	case (o.Type == Stop || o.Type == StopLimit) && (o.Stop-mark.Price)*up <= 0:
		return refuse(ReasonWrongSide)
	}
	if o.Type == Trailing {
		o.Extreme, o.BarExtreme = mark.Price, mark.Price
		o.Stop = a.trailStop(o, mark.Price)
	}
	ref = a.reference(o)
	marketable = open && (o.Type == Market || o.Type == Limit && (mark.Price-o.Limit)*up <= 0)
	if marketable {
		ref = mark.Price
	}
	if !rightSide(o.Levels, o.Side, ref) {
		return refuse(ReasonBracket)
	}
	if !a.affordable(o, o.Qty, ref) {
		return refuse(ReasonMargin)
	}
	return o, ref, marketable, ""
}

// Change is what to change of a working order; nil leaves a thing as it is.
type Change struct {
	Qty       *float64 `json:"qty"`
	Limit     *float64 `json:"limit"`
	Stop      *float64 `json:"stop"`
	Trail     *Trail   `json:"trail"` // makes a stop trailing
	TIF       *string  `json:"tif"`
	ExpiresAt *int64   `json:"expiresAt"`
	Levels    *[]Level `json:"levels"`
	OCO       *string  `json:"oco"` // the entry to become a pair with, "" to be by itself again
}

func (a *Account) working(id string) (*Order, error) {
	if i := slices.IndexFunc(a.Orders, func(o *Order) bool { return o.ID == id }); i >= 0 {
		return a.Orders[i], nil
	}
	if slices.ContainsFunc(a.History, func(o *Order) bool { return o.ID == id }) {
		return nil, ErrConflict
	}
	return nil, ErrNotFound
}

// modify changes a working order, all of what is asked or nothing.
func (s *step) modify(id string, c Change, h Schedule, open bool) (*Order, error) {
	a := s.a
	o, err := a.working(id)
	if err != nil {
		return nil, err
	}
	var other *Order
	if c.OCO != nil && *c.OCO != "" {
		if other, err = a.pairable(o, *c.OCO); err != nil {
			return nil, err
		}
	}
	link := func() {
		if other != nil {
			a.pair(o, other)
		} else if p := a.partner(o); c.OCO != nil && p != nil {
			o.Group, p.Group = "", ""
		}
	}
	if c == (Change{OCO: c.OCO}) && c.OCO != nil {
		link() // the prices since it was made go on counting
		s.journal("modified", orderArgs(o))
		s.event("modified", o, nil)
		return o, nil
	}
	n := *o
	if c.Qty != nil {
		n.Qty = *c.Qty
		n.Whole = false
	}
	if c.Limit != nil {
		n.Limit = *c.Limit
	}
	if c.Stop != nil {
		n.Stop = *c.Stop
		n.Triggered = false
		if n.Type == Trailing { // put at a price it stands still again
			n.Type, n.Trail = Stop, nil
		}
	}
	if c.Trail != nil {
		if n.Type != Trailing && n.Type != Stop {
			return nil, invalid("only a stop can trail")
		}
		tr := *c.Trail
		n.Type, n.Trail = Trailing, &tr
	}
	if c.TIF != nil {
		n.TIF, n.ExpiresAt = *c.TIF, 0
	}
	if c.ExpiresAt != nil {
		n.ExpiresAt = *c.ExpiresAt
	}
	if c.Levels != nil {
		if o.Role != "" {
			return nil, invalid("a TP or SL has no levels of its own")
		}
		n.Levels = *c.Levels
	}
	r := Request{Side: n.Side, Type: n.Type, Qty: n.Qty, Limit: n.Limit, Stop: n.Stop, Trail: n.Trail, TIF: n.TIF, ExpiresAt: n.ExpiresAt, Levels: n.Levels}
	if err := r.check(); err != nil {
		return nil, err
	}
	n.Qty = r.Qty
	mark := a.Marks[n.Symbol].Price
	up := sign(n.Side)
	if c.Trail != nil {
		n.Extreme, n.BarExtreme = mark, mark
		n.Stop = a.trailStop(&n, mark)
	}
	if (n.Type == Stop || n.Type == StopLimit && !n.Triggered) && good(mark) && (n.Stop-mark)*up <= 0 {
		return nil, invalid("%s", ReasonWrongSide)
	}
	if n.TIF == Day && c.TIF != nil {
		n.ExpiresAt = h.DayEnd(s.now, a.Settings.Extended)
	}
	if n.ExpiresAt > 0 && n.ExpiresAt <= s.now {
		return nil, invalid("%s", ReasonTimeInForce)
	}
	if !rightSide(n.Levels, n.Side, a.reference(&n)) {
		return nil, invalid("%s", ReasonBracket)
	}
	if n.Role == "" && !a.affordable(&n, n.Qty, a.reference(&n)) {
		return nil, invalid("%s", ReasonMargin)
	}
	if more := exitsOf(n.Levels) - exitsOf(o.Levels); more > 0 && more > a.room() {
		return nil, ErrLimit
	}
	n.Since = s.now
	*o = n
	link()
	if o.Role != "" && c.Qty != nil {
		for _, x := range a.Orders { // the other side of the pair is for the same units
			if x != o && o.Group != "" && x.Group == o.Group {
				x.Qty, x.Whole = o.Qty, false
			}
		}
		s.fitExits(o.Symbol)
		if o.Status != Working {
			return o, nil
		}
	}
	s.journal("modified", orderArgs(o))
	s.event("modified", o, nil)
	if open && o.Type == Limit && good(mark) && (mark-o.Limit)*up <= 0 {
		s.execute(o, mark, a.Marks[o.Symbol].T)
	}
	return o, nil
}

func (s *step) cancel(id string) (*Order, error) {
	o, err := s.a.working(id)
	if err != nil {
		return nil, err
	}
	s.finish(o, Cancelled, ReasonByUser)
	return o, nil
}

// cancelAll ends all working orders, or those of one symbol.
func (s *step) cancelAll(sym string) int {
	n := 0
	for _, o := range slices.Clone(s.a.Orders) {
		if (sym == "" || o.Symbol == sym) && o.Status == Working {
			s.finish(o, Cancelled, ReasonByUser)
			n++
		}
	}
	return n
}

// protect sets the TP and SL of a whole position, in place of what it had.
// No levels take them away.
func (s *step) setExits(sym string, levels []Level, h Schedule) error {
	a := s.a
	p := a.Positions[sym]
	if p == nil {
		return invalid("%s", ReasonNoPosition)
	}
	if err := checkLevels(levels, true); err != nil {
		return err
	}
	side := sideOf(p.Qty)
	if !rightSide(levels, side, a.mark(p)) {
		return invalid("%s", ReasonBracket)
	}
	for _, o := range slices.Clone(a.Orders) {
		if o.Symbol == sym && o.Role != "" && o.Status == Working {
			s.finish(o, Cancelled, ReasonReplaced)
		}
	}
	entry := &Order{Symbol: sym, Side: side, Levels: levels}
	n := len(a.Orders)
	s.protect(entry, math.Abs(p.Qty), s.now)
	s.fitExits(sym)
	for _, o := range slices.Clone(a.Orders[min(n, len(a.Orders)):]) {
		s.journal("placed", orderArgs(o))
	}
	s.event("protected", nil, nil)
	return nil
}
