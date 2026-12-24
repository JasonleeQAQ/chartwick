package portfolio

import (
	"context"
	"time"
)

// key is a holding: the shares one owns of a symbol, or those one owes. They
// are kept apart, so no sale can turn into a short sale by itself.
type key struct {
	symbol string
	short  bool
}

// side is what the transactions have made of a holding. Amounts are in the
// currency of the symbol where the name does not say Base, which is that of
// the portfolio.
//
// A short sale is counted like something bought for what it brought in: that
// much is set aside beside it. So its value is 2·cost - what buying back
// costs, it can be added up with the others, and its gain is cost - price.
type side struct {
	key
	qty            Dec
	cost, costBase Dec // of what is still held, with the fees of buying
	realised       Dec
	realisedBase   Dec
	incomeBase     Dec // dividends less tax; negative for those paid on a short
	feesBase       Dec // that belong to the symbol and to no trade
	inBase         Dec // all that was ever put in, and what came out again
	outBase        Dec
	first, last    int // days
	noRate         bool
	flows          []flow // what came out, less what was put in, by days

	dayIn, dayOut Dec // of the day that is counted
}

// book is the state after some transactions.
type book struct {
	doc    *Doc
	market market
	sides  map[key]*side
	order  []key
	cash   Dec
	// What came in from outside and went out again on the day that is
	// counted: with cash the money paid in, without it what was bought for.
	dayIn, dayOut Dec
	held          map[string][]heldFrom
	income        map[int]Dec // dividends by month, year × 12 + month from 0
}

// mostShares is the first number of shares that cannot be entered: no split
// goes beyond it either, or numbers would grow with each one. Below fewestShares
// too few digits are left to go on with.
var (
	mostShares   = whole(1_000_000_000_000_000)
	fewestShares = whole(1).Div(mostShares)
)

// lookAfter is after how many transactions somebody looks whether the answer
// is still wanted.
const lookAfter = 200

// heldFrom is how much there was at the end of a day.
type heldFrom struct {
	day         int
	long, short Dec
}

// market is what a book must know besides the transactions. A rate is how
// much of the portfolio's currency one unit was on a day.
type market interface {
	currency(symbol string) string // "" where nobody knows
	point(symbol string) Dec       // money per 1.0 of price and unit
	rate(currency string, day int) (Dec, bool)
}

func newBook(d *Doc, m market) *book {
	return &book{doc: d, market: m, sides: map[key]*side{}, held: map[string][]heldFrom{}, income: map[int]Dec{}}
}

func (b *book) newDay() {
	b.dayIn, b.dayOut = Dec{}, Dec{}
	for _, s := range b.sides {
		s.dayIn, s.dayOut = Dec{}, Dec{}
	}
}

func (b *book) side(k key, day int) *side {
	s := b.sides[k]
	if s == nil {
		s = &side{key: k, first: day}
		b.sides[k] = s
		b.order = append(b.order, k)
	}
	s.last = day
	return s
}

func (b *book) qty(symbol string, short bool) Dec {
	if s := b.sides[key{symbol, short}]; s != nil {
		return s.qty
	}
	return Dec{}
}

func (b *book) currencyOf(t *tx) string {
	if t.Symbol != "" {
		if c := b.market.currency(t.Symbol); c != "" && (trades(t.Type) || t.currency == "") {
			return c
		}
	}
	if t.currency != "" {
		return t.currency
	}
	return b.doc.Currency
}

func (b *book) rateOf(t *tx) (Dec, bool) {
	c := b.currencyOf(t)
	if c == b.doc.Currency {
		return whole(1), true
	}
	if t.hasRate {
		return t.rate, true
	}
	return b.market.rate(c, t.day)
}

// flow is money that came out of a holding on the day of its last transaction.
func (s *side) flow(x Dec) {
	if n := len(s.flows); n > 0 && s.flows[n-1].day == s.last {
		s.flows[n-1].amount += x.Float()
		return
	}
	s.flows = append(s.flows, flow{s.last, x.Float()})
}

// put and take move money of the portfolio's currency into a holding and out
// of it. With cash it comes from there; without, from outside.
func (b *book) put(s *side, x Dec) {
	if s != nil {
		s.flow(x.Neg())
		s.inBase, s.dayIn = s.inBase.Add(x), s.dayIn.Add(x)
	}
	if b.doc.Cash {
		b.cash = b.cash.Sub(x)
	} else {
		b.dayIn = b.dayIn.Add(x)
	}
}

func (b *book) take(s *side, x Dec) {
	if s != nil {
		s.flow(x)
		s.outBase, s.dayOut = s.outBase.Add(x), s.dayOut.Add(x)
	}
	if b.doc.Cash {
		b.cash = b.cash.Add(x)
	} else {
		b.dayOut = b.dayOut.Add(x)
	}
}

// apply counts one transaction and says what is wrong with it.
func (b *book) apply(t *tx) *Problem {
	rate, ok := b.rateOf(t)
	fail := func(code, counted string, held Dec) *Problem {
		return &Problem{Tx: t.ID, Code: code, Counted: counted, Held: held.String()}
	}
	switch t.Type {
	case Deposit, Withdrawal:
		if !ok {
			return fail(noRate, none, Dec{})
		}
		if !b.doc.Cash {
			return nil
		}
		x := t.amount.Mul(rate)
		if t.Type == Deposit {
			b.cash, b.dayIn = b.cash.Add(x), b.dayIn.Add(x)
		} else {
			b.cash, b.dayOut = b.cash.Sub(x), b.dayOut.Add(x)
		}
		return nil
	case Fee:
		if !ok {
			return fail(noRate, none, Dec{})
		}
		var s *side
		if t.Symbol != "" {
			s = b.about(t)
			s.feesBase = s.feesBase.Add(t.amount.Mul(rate))
		}
		b.put(s, t.amount.Mul(rate))
		return nil
	case Dividend:
		return b.dividend(t, rate, ok, fail)
	case Split:
		return b.split(t, fail)
	case Buy, Short:
		b.open(t, rate, ok)
		if !ok {
			return fail(noRate, none, Dec{})
		}
		return nil
	}
	return b.close(t, rate, ok, fail)
}

// about is the holding a dividend or a fee belongs to: the short one only
// while nothing else is held.
func (b *book) about(t *tx) *side {
	short := b.qty(t.Symbol, false).Sign() == 0 && b.qty(t.Symbol, true).Sign() > 0
	return b.side(key{t.Symbol, short}, t.day)
}

func (b *book) open(t *tx, rate Dec, ok bool) {
	s := b.side(key{t.Symbol, t.Type == Short}, t.day)
	paid := t.qty.Mul(t.price).Mul(b.market.point(t.Symbol))
	if s.short {
		paid = paid.Sub(t.fee)
	} else {
		paid = paid.Add(t.fee)
	}
	s.qty, s.cost = s.qty.Add(t.qty), s.cost.Add(paid)
	b.note(t)
	if !ok {
		s.noRate = true
		return
	}
	base := paid.Mul(rate)
	s.costBase = s.costBase.Add(base)
	b.put(s, base)
}

// close sells or covers. Of more than is held only what is held counts, for
// the price that was entered and with the whole fee.
func (b *book) close(t *tx, rate Dec, ok bool, fail func(string, string, Dec) *Problem) *Problem {
	k := key{t.Symbol, t.Type == Cover}
	held := b.qty(k.symbol, k.short)
	if held.Sign() == 0 {
		return fail(nothingHeld, none, held)
	}
	var wrong *Problem
	qty := t.qty
	if qty.Cmp(held) > 0 {
		wrong, qty = fail(tooMuch, part, held), held
	}
	s := b.side(k, t.day)
	// The last share takes what is left of the cost, so nothing stays behind.
	cost, costBase := s.cost, s.costBase
	if qty.Cmp(held) < 0 {
		cost, costBase = s.cost.part(qty, held), s.costBase.part(qty, held)
	}
	s.qty, s.cost, s.costBase = s.qty.Sub(qty), s.cost.Sub(cost), s.costBase.Sub(costBase)
	b.note(t)
	got := qty.Mul(t.price).Mul(b.market.point(t.Symbol)).Sub(t.fee)
	if s.short { // what was set aside and what the sale brought in, less buying back
		got = cost.Add(cost).Sub(qty.Mul(t.price).Mul(b.market.point(t.Symbol))).Sub(t.fee)
	}
	s.realised = s.realised.Add(got.Sub(cost))
	if !ok {
		s.noRate = true
		return fail(noRate, none, held)
	}
	base := got.Mul(rate)
	if s.short {
		base = costBase.Add(costBase).Sub(cost.Add(cost).Sub(got).Mul(rate))
	}
	s.realisedBase = s.realisedBase.Add(base.Sub(costBase))
	b.take(s, base)
	return wrong
}

func (b *book) dividend(t *tx, rate Dec, ok bool, fail func(string, string, Dec) *Problem) *Problem {
	_, long := b.sides[key{t.Symbol, false}]
	_, short := b.sides[key{t.Symbol, true}]
	s := b.about(t)
	if !ok {
		s.noRate = true
		return fail(noRate, none, Dec{})
	}
	net := t.amount.Sub(t.fee).Mul(rate)
	if s.short { // who owes shares pays their dividends
		net = t.amount.Add(t.fee).Mul(rate).Neg()
		b.put(s, net.Neg())
	} else {
		b.take(s, net)
	}
	s.incomeBase = s.incomeBase.Add(net)
	y, m, _ := time.Unix(int64(t.day)*secondsOfDay, 0).UTC().Date()
	month := y*12 + int(m) - 1
	b.income[month] = b.income[month].Add(net)
	if !long && !short {
		return fail(nothingHeld, all, Dec{})
	}
	return nil
}

func (b *book) split(t *tx, fail func(string, string, Dec) *Problem) *Problem {
	found := false
	for _, short := range []bool{false, true} {
		if held := b.qty(t.Symbol, short); held.Sign() > 0 {
			if got := held.part(t.new, t.old); got.Cmp(fewestShares) < 0 || got.Cmp(mostShares) >= 0 && got.Cmp(held) > 0 {
				return fail(badShares, none, held)
			}
		}
	}
	for _, short := range []bool{false, true} {
		if s := b.sides[key{t.Symbol, short}]; s != nil && s.qty.Sign() > 0 {
			s.qty, found = s.qty.part(t.new, t.old), true
			s.last = t.day
		}
	}
	if !found {
		return fail(nothingHeld, none, Dec{})
	}
	b.note(t)
	return nil
}

// note remembers how much there is of a symbol after t.
func (b *book) note(t *tx) {
	h := heldFrom{t.day, b.qty(t.Symbol, false), b.qty(t.Symbol, true)}
	list := b.held[t.Symbol]
	if n := len(list); n > 0 && list[n-1].day == t.day {
		list[n-1] = h
		return
	}
	b.held[t.Symbol] = append(list, h)
}

// before is how much there was of symbol when day began.
func (b *book) before(symbol string, day int) heldFrom {
	var out heldFrom
	for _, h := range b.held[symbol] {
		if h.day >= day {
			break
		}
		out = h
	}
	return out
}

// plain is a market for a check of the quantities alone: it asks nobody.
type plain struct{}

func (plain) currency(string) string       { return "" }
func (plain) point(string) Dec             { return whole(1) }
func (plain) rate(string, int) (Dec, bool) { return whole(1), true }

// Check is what is wrong with the transactions by themselves, and how many
// more problems there are than are named.
func (d *Doc) Check(ctx context.Context) ([]Problem, int, error) {
	out := problems{append([]Problem{}, d.problems.list...), d.problems.more}
	b := newBook(d, plain{})
	for i := range d.txs {
		if i%lookAfter == 0 && ctx.Err() != nil {
			return nil, 0, ctx.Err()
		}
		if p := b.apply(&d.txs[i]); p != nil {
			out.add(*p)
		}
	}
	return out.list, out.more, nil
}
