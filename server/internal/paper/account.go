package paper

import (
	"fmt"
	"maps"
	"math"
	"slices"
)

// maintenance is the part of the margin equity may fall to before positions
// are closed by force.
const maintenance = 0.5

const tiny = 1e-9

func sign(side string) float64 {
	if side == Buy {
		return 1
	}
	return -1
}

func sideOf(q float64) string {
	if q > 0 {
		return Buy
	}
	return Sell
}

func opposite(side string) string {
	if side == Buy {
		return Sell
	}
	return Buy
}

// good is whether p can be a price. Beyond the bounds products overflow, and an
// account with an infinite number in it cannot be written to disk.
func good(p float64) bool { return p >= 1e-9 && p <= 1e12 }

// clean takes the noise of floating point off a price or quantity.
func clean(v float64) float64 { return math.Round(v*1e9) / 1e9 }

func newAccount(id, name, kind, currency string, start float64, s Settings, now int64) *Account {
	a := &Account{ID: id, Name: name, Kind: kind, CreatedAt: now, Settings: s}
	a.clear(currency, start, now)
	return a
}

// clear starts the account over. Numbers of orders go on, so that an old id
// never means a new order.
func (a *Account) clear(currency string, start float64, now int64) {
	a.Currency, a.Start, a.Balance, a.ResetAt = currency, start, start, now
	a.Peak, a.MaxDD, a.MaxDDPct, a.Fees, a.Realized, a.Clock = start, 0, 0, 0, 0, 0
	a.Earned, a.PaysFrom, a.Due, a.Payouts = 0, now, nil, nil
	a.Positions, a.Orders = map[string]*Position{}, nil
	a.Marks, a.Facts, a.Checked = map[string]Mark{}, map[string]Facts{}, map[string]int64{}
	a.History, a.Fills, a.Trades, a.Journal = nil, nil, nil, nil
	a.Ledger = []LedgerRow{{T: now, Kind: "start", Amount: start, After: start}}
	a.Equity = []EquityPoint{{T: now, Equity: start, Balance: start}}
	a.Rev++
}

// fix makes an account read from a file one to work with.
func (a *Account) fix() {
	if a.Positions == nil {
		a.Positions = map[string]*Position{}
	}
	if a.Marks == nil {
		a.Marks = map[string]Mark{}
	}
	if a.Facts == nil {
		a.Facts = map[string]Facts{}
	}
	if a.Checked == nil {
		a.Checked = map[string]int64{}
	}
	for sym, p := range a.Positions {
		if p == nil {
			delete(a.Positions, sym)
		}
	}
	maps.DeleteFunc(a.Moves, func(_ string, w *Moves) bool { return w == nil })
	none := func(o *Order) bool { return o == nil }
	a.Orders, a.History = slices.DeleteFunc(a.Orders, none), slices.DeleteFunc(a.History, none)
	if a.Earned == 0 { // a version that knows no dividends keeps only the balance and its history
		for _, r := range a.Ledger {
			if r.Kind == "dividend" {
				a.Earned = clean(a.Earned + r.Amount)
			}
		}
	}
	def := DefaultSettings()
	if a.Settings.Leverage == nil {
		a.Settings.Leverage = def.Leverage
	}
	if a.Settings.Commission.Type == "" {
		a.Settings.Commission = def.Commission
	}
}

func (a *Account) leverage(class string) float64 {
	if l := a.Settings.Leverage[class]; l > 0 {
		return l
	}
	return 1
}

// value is the money qty units are worth at price, in the account's currency.
func (a *Account) value(sym string, qty, price float64) float64 {
	f := a.Facts[sym]
	return qty * price * f.Point * f.Rate
}

func (a *Account) margin(sym string, qty, price float64) float64 {
	return math.Abs(a.value(sym, qty, price)) / a.leverage(a.Facts[sym].Class)
}

func (a *Account) mark(p *Position) float64 {
	if m := a.Marks[p.Symbol]; good(m.Price) {
		return m.Price
	}
	return p.Avg
}

func (a *Account) unrealized(p *Position, price float64) float64 {
	return a.value(p.Symbol, p.Qty, price-p.Avg)
}

// totals are equity and used margin at the last prices.
func (a *Account) totals() (equity, used float64) {
	equity = a.Balance
	for _, p := range a.Positions {
		m := a.mark(p)
		equity += a.unrealized(p, m)
		used += a.margin(p.Symbol, p.Qty, m)
	}
	return equity, used
}

// orderMargin is what the working orders would need if they filled.
func (a *Account) orderMargin() float64 {
	sum := 0.0
	for _, o := range a.Orders {
		need := a.marginOf(o)
		if p := a.partner(o); p != nil { // only one of the two will fill
			need = max(need, a.marginOf(p)) / 2
		}
		sum += need
	}
	return sum
}

func (a *Account) marginOf(o *Order) float64 {
	if o.Role != "" {
		return 0
	}
	held := 0.0
	if p := a.Positions[o.Symbol]; p != nil {
		held = p.Qty
	}
	after := held + sign(o.Side)*o.Qty
	grow := math.Abs(after) - math.Abs(held)
	if grow <= tiny {
		return 0
	}
	return a.margin(o.Symbol, grow, a.reference(o))
}

// reference is the price an order would fill at as things are.
func (a *Account) reference(o *Order) float64 {
	switch {
	case o.Type == Limit || o.Type == StopLimit:
		return o.Limit
	case o.Type != Market && good(o.Stop):
		return o.Stop
	}
	return a.Marks[o.Symbol].Price
}

func (a *Account) commission(sym string, qty, price float64) float64 {
	c := a.Settings.Commission
	switch c.Type {
	case "order":
		return c.Value
	case "unit":
		return c.Value * qty
	}
	return math.Abs(a.value(sym, qty, price)) * c.Value / 100
}

// affordable is whether the account may trade qty at price: always when the
// position gets smaller, otherwise when the margin after it is covered.
func (a *Account) affordable(o *Order, qty, price float64) bool {
	held := 0.0
	if p := a.Positions[o.Symbol]; p != nil {
		held = p.Qty
	}
	after := held + sign(o.Side)*qty
	if math.Abs(after) <= math.Abs(held)+tiny {
		return true
	}
	equity, used := a.totals()
	if p := a.Positions[o.Symbol]; p != nil {
		m := a.mark(p)
		equity += a.unrealized(p, price) - a.unrealized(p, m)
		used -= a.margin(o.Symbol, held, m)
	}
	used += a.margin(o.Symbol, after, price)
	return used <= equity-a.commission(o.Symbol, qty, price)+1e-6
}

// liquidation is the price of sym at which equity falls to the maintenance
// margin, the other positions staying as they are; 0 when there is none.
func (a *Account) liquidation(sym string) float64 {
	p := a.Positions[sym]
	if p == nil {
		return 0
	}
	f := a.Facts[sym]
	unit := f.Point * f.Rate
	equity, used := a.totals()
	m := a.mark(p)
	others := equity - a.unrealized(p, m)
	need := maintenance * (used - a.margin(sym, p.Qty, m))
	slope := p.Qty*unit - maintenance*math.Abs(p.Qty)*unit/a.leverage(f.Class)
	if math.Abs(slope) < 1e-15 {
		return 0
	}
	at := (need - others + p.Qty*unit*p.Avg) / slope
	// It must lie on the losing side: below a long, above a short.
	if !good(at) || slope > 0 != (p.Qty > 0) {
		return 0
	}
	return at
}

// --- What an engine step reports ---------------------------------------------

// step is one change of an account: the time it happens at and what it did.
type step struct {
	a      *Account
	now    int64  // when it is done
	source string // where its prices come from
	phase  int    // of the bar being worked through, see match.go
	barT   int64  // its time
	opens  bool   // a quote that is the first after a pause: an opening price
	events []Event
	dirty  bool
}

// from is the time from which prices count for what is made now, by a price
// of time t.
func (s *step) from(t int64) int64 {
	if s.source == SourceMinute { // it is found out late; the next bars count
		return t
	}
	return max(t, s.now)
}

func (s *step) journal(kind string, args map[string]any) {
	s.a.Journal = capped(append(s.a.Journal, Entry{T: s.now, Kind: kind, Args: args}), maxJournal)
	s.dirty = true
}

func (s *step) event(kind string, o *Order, f *Fill) {
	e := Event{Kind: kind, Fill: f}
	if o != nil {
		c := *o
		e.Order = &c
	}
	s.events = append(s.events, e)
	s.dirty = true
}

func capped[T any](list []T, most int) []T {
	if over := len(list) - most; over > 0 {
		return slices.Clone(list[over:])
	}
	return list
}

func orderArgs(o *Order) map[string]any {
	args := map[string]any{"id": o.ID, "symbol": o.Symbol, "side": o.Side, "type": o.Type, "qty": o.Qty}
	if o.Role != "" {
		args["role"] = o.Role
	}
	if o.Role == "" && o.Group != "" {
		args["oco"] = o.Group
	}
	if o.Limit > 0 {
		args["limit"] = o.Limit
	}
	if o.Stop > 0 {
		args["stop"] = o.Stop
	}
	if o.Reason != "" {
		args["reason"] = o.Reason
	}
	return args
}

// finish takes an order out of the working ones.
func (s *step) finish(o *Order, status, reason string) {
	a := s.a
	o.Status, o.Reason, o.DoneAt = status, reason, s.now
	a.Orders = slices.DeleteFunc(a.Orders, func(x *Order) bool { return x == o })
	a.History = capped(append(a.History, o), maxHistory)
	s.dirty = true
	if status == Filled {
		return // the fill tells it
	}
	if p := a.partner(o); p != nil { // it goes on by itself
		p.Group = ""
	}
	s.journal(status, orderArgs(o))
	s.event(status, o, nil)
}

func (a *Account) newID() string {
	a.Seq++
	return fmt.Sprintf("o%d", a.Seq)
}

// fill executes qty of o at price, a price of time t.
func (s *step) fill(o *Order, qty, price float64, t int64) {
	a := s.a
	sgn := sign(o.Side)
	fee := a.commission(o.Symbol, qty, price)
	p := a.Positions[o.Symbol]
	closed := 0.0
	if p != nil && p.Qty*sgn < 0 {
		closed = min(math.Abs(p.Qty), qty)
	}
	opened := clean(qty - closed)
	before := a.Balance
	a.FillSeq++
	f := Fill{ID: a.FillSeq, OrderID: o.ID, Symbol: o.Symbol, Side: o.Side, Qty: qty, Price: price, Fee: fee,
		Closed: closed, Role: o.Role, Reason: o.Reason, T: t, At: s.now, Source: s.source}
	a.Balance -= fee
	a.Fees += fee
	if closed > 0 {
		gross := a.value(o.Symbol, -sgn*closed, price-p.Avg)
		part := closed / math.Abs(p.Qty)
		entryFee, exitFee := p.Fees*part, fee*closed/qty
		a.Balance += gross
		a.Realized += gross
		f.PnL = gross - entryFee - exitFee
		a.TradeSeq++
		cost := math.Abs(a.value(o.Symbol, closed, p.Avg))
		tr := Trade{ID: a.TradeSeq, Symbol: o.Symbol, Side: "long", Qty: closed, Entry: p.Avg, Exit: price,
			EntryTime: p.OpenedAt, ExitTime: t, Fee: entryFee + exitFee, PnL: f.PnL, Why: o.Role}
		if o.Reason == ReasonLiquidation {
			tr.Why = ReasonLiquidation
		}
		if p.Qty < 0 {
			tr.Side = "short"
		}
		if cost > 0 {
			tr.Percent = tr.PnL / cost * 100
		}
		a.Trades = capped(append(a.Trades, tr), maxTrades)
		p.Realized += f.PnL
		p.Fees -= entryFee
		p.Qty = clean(p.Qty + sgn*closed)
		p.Since, p.born = s.from(t), s.phase
		if math.Abs(p.Qty) < tiny {
			delete(a.Positions, o.Symbol)
			p = nil
		}
	}
	if opened > tiny {
		share := fee * opened / qty
		if p == nil {
			p = &Position{Symbol: o.Symbol, OpenedAt: t}
			a.Positions[o.Symbol] = p
		}
		held := math.Abs(p.Qty)
		p.Avg = clean((p.Avg*held + price*opened) / (held + opened))
		p.Qty = clean(p.Qty + sgn*opened)
		p.Fees += share
		p.Since, p.born = s.from(t), s.phase
	}
	kind := "fee"
	if closed > 0 {
		kind = "trade"
	}
	if a.Balance != before || closed > 0 {
		a.Ledger = capped(append(a.Ledger, LedgerRow{T: s.now, Kind: kind, Symbol: o.Symbol, Amount: a.Balance - before, Before: before, After: a.Balance}), maxLedger)
	}
	a.Fills = capped(append(a.Fills, f), maxFills)
	o.FillPrice, o.FillQty, o.Fee = price, qty, fee
	args := orderArgs(o)
	args["price"] = price
	args["qty"] = qty
	args["fee"] = fee
	if closed > 0 {
		args["pnl"] = f.PnL
	}
	s.finish(o, Filled, o.Reason)
	s.journal(Filled, args)
	s.event(Filled, o, &f)

	for _, other := range slices.Clone(a.Orders) {
		if o.Group != "" && other.Group == o.Group {
			s.finish(other, Cancelled, ReasonOCO)
		}
	}
	if len(o.Levels) > 0 && opened > tiny {
		s.protect(o, opened, t)
	}
	s.fitExits(o.Symbol)
	s.sample(t)
}

// protect makes the TP and SL orders of an entry for the units it opened.
func (s *step) protect(o *Order, qty float64, t int64) {
	a := s.a
	left := qty
	for i, l := range o.Levels {
		q := qty * l.Percent / 100
		if qty == math.Trunc(qty) && a.Facts[o.Symbol].Class != "crypto" {
			q = math.Floor(q + tiny)
		}
		sum := 0.0
		for _, x := range o.Levels[:i+1] {
			sum += x.Percent
		}
		if i == len(o.Levels)-1 && sum > 99.999 {
			q = left
		}
		q = clean(min(q, left))
		if q <= 0 {
			continue
		}
		left = clean(left - q)
		s.addExits(o.Symbol, opposite(o.Side), q, l, o.ID, len(o.Levels) == 1 && l.Percent > 99.999, t)
	}
}

func (s *step) addExits(sym, side string, qty float64, l Level, from string, whole bool, t int64) []*Order {
	a := s.a
	var out []*Order
	add := func(o *Order) {
		o.ID, o.Symbol, o.Side, o.Qty = a.newID(), sym, side, qty
		o.From, o.Whole, o.TIF, o.Status = from, whole, GTC, Working
		o.CreatedAt, o.Since, o.born = s.now, s.from(t), s.phase
		out = append(out, o)
	}
	if l.TP > 0 {
		add(&Order{Type: Limit, Limit: l.TP, Role: RoleTP})
	}
	switch {
	case l.Trail != nil:
		tr := *l.Trail
		price := a.Marks[sym].Price
		if p := a.Positions[sym]; from != "" && p != nil {
			price = p.Avg
			if n := len(a.Fills); n > 0 {
				price = a.Fills[n-1].Price
			}
		}
		o := &Order{Type: Trailing, Trail: &tr, Role: RoleSL}
		add(o)
		o.Extreme, o.BarExtreme = price, price
		o.Stop = a.trailStop(o, price)
	case l.SL > 0:
		add(&Order{Type: Stop, Stop: l.SL, Role: RoleSL})
	}
	if len(out) > 1 {
		for _, o := range out {
			o.Group = "g" + out[0].ID
		}
	}
	a.Orders = append(a.Orders, out...)
	s.dirty = true
	return out
}

// trailStop is where a trailing stop triggers with extreme as the best price.
func (a *Account) trailStop(o *Order, extreme float64) float64 {
	d := o.Trail.Value
	switch o.Trail.Unit {
	case "percent":
		d = extreme * d / 100
	case "ticks":
		d *= a.Facts[o.Symbol].Tick
	}
	return clean(max(extreme-sign(opposite(o.Side))*d, 0))
}

// fitExits keeps the TP and SL orders to what there is to close: none
// without a position or after it turned, and never more than its size.
func (s *step) fitExits(sym string) {
	a := s.a
	held := 0.0
	if p := a.Positions[sym]; p != nil {
		held = p.Qty
	}
	left := math.Abs(held)
	seen := map[string]float64{}
	for _, o := range slices.Clone(a.Orders) {
		if o.Symbol != sym || o.Role == "" {
			continue
		}
		if sign(o.Side)*held >= 0 {
			s.finish(o, Cancelled, ReasonPosition)
			continue
		}
		if o.Whole {
			o.Qty = math.Abs(held)
			continue
		}
		key := o.Group
		if key == "" {
			key = o.ID
		}
		q, ok := seen[key]
		if !ok {
			q = clean(min(o.Qty, left))
			// A pair takes its part once.
			seen[key] = q
			left = clean(left - q)
		}
		if q <= 0 {
			s.finish(o, Cancelled, ReasonPosition)
			continue
		}
		o.Qty = min(o.Qty, q)
	}
}

// sample notes equity for the curve and the drawdown.
func (s *step) sample(t int64) {
	a := s.a
	e, _ := a.totals()
	s.watch(e)
	pt := EquityPoint{T: t, Equity: e, Balance: a.Balance}
	if n := len(a.Equity); n > 0 && a.Equity[n-1].T >= t {
		pt.T = a.Equity[n-1].T
		a.Equity[n-1] = pt
	} else {
		a.Equity = append(a.Equity, pt)
	}
	if len(a.Equity) > maxEquity {
		a.Equity = thinned(a.Equity)
	}
	s.dirty = true
}

func (s *step) watch(equity float64) {
	a := s.a
	a.Peak = max(a.Peak, equity)
	a.MaxDD = max(a.MaxDD, a.Peak-equity)
	if a.Peak > 0 {
		a.MaxDDPct = max(a.MaxDDPct, (a.Peak-equity)/a.Peak*100)
	}
}

// thinned is a curve with fewer points: of each day but the newest ones its
// last, which is what the ratios are made of, and the very first. Where that is
// not enough, every other of the older half goes too.
func thinned(list []EquityPoint) []EquityPoint {
	const day = 86_400
	recent := list[len(list)-1].T/day - 1
	out := make([]EquityPoint, 0, len(list))
	for i, p := range list {
		if i == 0 || p.T/day >= recent || list[i+1].T/day != p.T/day {
			out = append(out, p)
		}
	}
	if len(out) <= maxEquity*3/4 {
		return out
	}
	half := out[:0]
	for i, p := range out {
		if i > maxEquity/2 || i%2 == 0 {
			half = append(half, p)
		}
	}
	return half
}
