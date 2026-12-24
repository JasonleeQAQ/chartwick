package paper

import (
	"cmp"
	"context"
	"math"
	"reflect"
	"slices"
	"time"
)

// Dividend is one of a stock as the source of the events tells it: At is the
// midnight its ex-date begins with, Pay that of the day it is paid, 0 where
// nobody tells, and Each an amount for a share as they were on the ex-date.
type Dividend struct {
	At, Pay  int64
	Each     float64
	Currency string
}

// Payout is a dividend of what an account held when its ex-date began. It is
// told anew from the source until it is booked, and never touched afterwards.
type Payout struct {
	Symbol   string  `json:"symbol"`
	Ex       int64   `json:"ex"`
	Pay      int64   `json:"pay"`
	Untold   bool    `json:"untold,omitempty"` // no source has the day of payment: Pay is untoldPay after Ex
	Qty      float64 `json:"qty"`              // negative: short, and it is paid instead of received
	Each     float64 `json:"each"`
	Currency string  `json:"currency"`
	Tax      float64 `json:"tax,omitempty"` // in the account's currency, as Amount
	Amount   float64 `json:"amount"`        // less the tax
	T        int64   `json:"t,omitempty"`   // when it was booked
	// Beside are the ex-dates of others close by that the source told in the same
	// answer. What it tells there later is one of them, and no correction.
	Beside []int64 `json:"beside,omitempty"`
}

const (
	day         = 86_400
	untoldPay   = 30 * day
	oldDividend = 380 * day
	maxDue      = 200
	maxPayouts  = 1000
	// sameDividend is how far apart two ex-dates of one dividend may lie, when
	// it is corrected or told by another source. Some funds pay every week.
	sameDividend = 4 * day
	// sameAmount is how much larger the amount of one dividend may be when it is
	// told for two days at once, corrected or by another source.
	sameAmount = 1.1
	// soldLately is for how long the source may tell of a dividend after the
	// shares that earn it were sold.
	soldLately = 10 * day
	// movedDividend is within what an ex-date is put off; monthly ones are further apart.
	movedDividend = 20 * day
)

// same is whether p can be o, told for another day since.
func (p Payout) same(o Payout) bool {
	return p.Symbol == o.Symbol && (max(p.Ex-o.Ex, o.Ex-p.Ex) <= sameDividend || !p.Untold && !o.Untold && p.Pay == o.Pay)
}

// twin is whether o, which the source tells in the same answer, is p once
// more, under the day it had before. Two of about one amount count as one: too
// little is better than twice.
func (p Payout) twin(o Payout) bool {
	return p.same(o) && max(p.Each, o.Each) <= sameAmount*min(p.Each, o.Each)
}

// tells is whether p tells of b, which was paid, and none of told does so
// better: a special dividend can lie close to the usual one, or be paid with it.
func (p Payout) tells(b Payout, told []Payout) bool {
	if !p.same(b) {
		return false
	}
	order := func(x, y Payout) int {
		off := func(v Payout) (day int64, amount float64) {
			return max(v.Ex-b.Ex, b.Ex-v.Ex), math.Abs(math.Log(v.Each / b.Each))
		}
		dx, ax := off(x)
		dy, ay := off(y)
		if dx == 0 || dy == 0 {
			return cmp.Compare(dx, dy)
		}
		return cmp.Or(cmp.Compare(ax, ay), cmp.Compare(dx, dy))
	}
	best := p
	for _, o := range told {
		if o.same(b) && order(o, best) < 0 {
			best = o
		}
	}
	return best.Ex == p.Ex || p.twin(best)
}

// beside is whether p is one that the source told of together with b, which was
// paid: on its day, or on another one that day was corrected to since. Of
// several that could be that one it is the closest.
func (p Payout) beside(b Payout, told []Payout) bool {
	if slices.Contains(b.Beside, p.Ex) {
		return true
	}
	return slices.ContainsFunc(b.Beside, func(was int64) bool {
		best, found := int64(0), false
		for _, o := range told {
			if o.Ex == was {
				return false
			}
			off := max(o.Ex-was, was-o.Ex)
			if off > sameDividend || slices.Contains(b.Beside, o.Ex) || o.tells(b, told) {
				continue
			}
			if !found || off < max(best-was, was-best) {
				best, found = o.Ex, true
			}
		}
		return found && best == p.Ex
	})
}

// booked is whether p was paid already, be it for a day that was corrected
// since. told is all that the source tells now, and due whether p was due when
// it was asked before. The journal outlives a time with a version that knows no
// dividends.
//
// One that turns up within days of a dividend that was booked, and was not told
// with it, counts as that one, even when the old day is still told and the
// amount is another: a correction, or a sum that is told as two since. If it was
// a second one, too little is better than twice.
func (a *Account) booked(p Payout, told []Payout, due bool) bool {
	is := func(b Payout) bool {
		late := !due && p.Symbol == b.Symbol && max(p.Ex-b.Ex, b.Ex-p.Ex) <= sameDividend && !p.beside(b, told)
		return late || p.tells(b, told)
	}
	if slices.ContainsFunc(a.Payouts, is) {
		return true
	}
	return slices.ContainsFunc(a.Journal, func(e Entry) bool {
		return e.Kind == "dividend" && e.Args["symbol"] == p.Symbol &&
			is(Payout{Symbol: p.Symbol, Ex: int64(number(e.Args["ex"])), Pay: int64(number(e.Args["pay"])), Untold: e.Args["untold"] == true, Each: number(e.Args["each"]), Beside: times(e.Args["beside"])})
	})
}

// times reads a list of the journal: as it was written, or from the file.
func times(v any) []int64 {
	if list, ok := v.([]int64); ok {
		return list
	}
	list, _ := v.([]any)
	out := make([]int64, len(list))
	for i, x := range list {
		out[i] = int64(number(x))
	}
	return out
}

// putOff is whether p is one that was booked for another day, further off: the
// source has forgotten that day and tells the same amount for this one.
func (a *Account) putOff(p Payout, told []Dividend) bool {
	return slices.ContainsFunc(a.Payouts, func(b Payout) bool {
		return b.Symbol == p.Symbol && math.Abs(b.Each-p.Each) < tiny && max(p.Ex-b.Ex, b.Ex-p.Ex) <= movedDividend &&
			!slices.ContainsFunc(told, func(d Dividend) bool { return max(d.At-b.Ex, b.Ex-d.At) <= sameDividend })
	})
}

// heldAt is how much of sym the account held when at began, in the shares of
// that day: what it has now, less what was traded and split since. It is false
// when the fills do not go back that far, or the splits.
func (a *Account) heldAt(sym string, at int64) (float64, bool) {
	if len(a.Fills) >= maxFills && a.Fills[0].T >= at {
		return 0, false
	}
	// The journal forgets a split after a thousand entries. A position that was
	// there before and has none since tells by itself that there was none.
	if p := a.Positions[sym]; len(a.Journal) >= maxJournal && a.Journal[0].T >= at && (p == nil || p.OpenedAt >= at || p.Split > at) {
		return 0, false
	}
	type change struct {
		t      int64
		traded float64
		factor float64 // of a split
	}
	var list []change
	for _, f := range a.Fills {
		if f.Symbol == sym && f.T >= at {
			list = append(list, change{t: f.T, traded: sign(f.Side) * f.Qty})
		}
	}
	for _, e := range a.Journal {
		if e.Kind != "split" || e.Args["symbol"] != sym {
			continue
		}
		from := int64(number(cmp.Or(e.Args["from"], e.Args["at"])))
		if f := number(e.Args["new"]) / number(e.Args["old"]); from > at && f > 0 && !math.IsInf(f, 0) {
			list = append(list, change{t: from, factor: f})
		}
	}
	// Backwards; a split was there before what was traded on its day.
	slices.SortStableFunc(list, func(x, y change) int { return cmp.Or(cmp.Compare(y.t, x.t), cmp.Compare(x.factor, y.factor)) })
	q := 0.0
	if p := a.Positions[sym]; p != nil {
		q = p.Qty
	}
	for _, c := range list {
		if c.factor > 0 {
			q /= c.factor
		} else {
			q -= c.traded
		}
	}
	return clean(q), true
}

// cents rounds an amount as it is paid out: to the hundredth, or less than one
// of those to four digits after the point.
func cents(v float64) float64 {
	unit := 100.0
	if math.Abs(v) < 0.01 {
		unit = 10_000
	}
	return math.Round(clean(v*unit)) / unit
}

// worth fills in what p comes to with rate, that of its currency.
func (a *Account) worth(p *Payout, rate float64) {
	gross := cents(p.Qty * p.Each)
	tax := 0.0
	if gross > 0 { // who is short owes all of it to the lender
		tax = cents(gross * a.Settings.DividendTax / 100)
	}
	p.Tax, p.Amount = clean(tax*rate), clean((gross-tax)*rate)
}

// dividends takes over what the source tells of sym and books what is due by
// now. With known false the source said nothing, and what it told before holds.
// rates are those of the currencies the dividends are in.
func (s *step) dividends(sym string, told []Dividend, known bool, rates map[string]float64) {
	a := s.a
	var due, others []Payout
	for _, p := range a.Due {
		if p.Symbol == sym {
			due = append(due, p)
		} else {
			others = append(others, p)
		}
	}
	if known {
		old := due
		due = nil
		told = slices.DeleteFunc(slices.Clone(told), func(d Dividend) bool { return !good(d.Each) })
		slices.SortStableFunc(told, func(x, y Dividend) int { return cmp.Compare(x.At, y.At) })
		all := make([]Payout, len(told))
		for i, d := range told {
			all[i] = Payout{Symbol: sym, Ex: d.At, Pay: max(d.Pay, d.At), Each: d.Each, Currency: d.Currency}
			if d.Pay <= 0 || d.Pay > d.At+oldDividend {
				all[i].Pay, all[i].Untold = d.At+untoldPay, true
			}
		}
		for i, d := range told {
			if d.At > s.now || d.At < s.now-oldDividend {
				continue
			}
			p := all[i]
			wasDue := slices.ContainsFunc(old, func(o Payout) bool { return o.Ex == p.Ex })
			if p.Pay < a.PaysFrom || slices.ContainsFunc(due, p.twin) || a.booked(p, all, wasDue) || a.putOff(p, told) {
				continue
			}
			for _, o := range all {
				// Also of one that a correction can move near this one later.
				if o.Ex != p.Ex && max(p.Ex-o.Ex, o.Ex-p.Ex) <= 2*sameDividend && !p.twin(o) {
					p.Beside = append(p.Beside, o.Ex)
				}
			}
			qty, ok := a.heldAt(sym, d.At)
			if !ok { // what was worked out when it went back that far
				i := slices.IndexFunc(old, func(o Payout) bool { return o.Ex == p.Ex })
				if i < 0 {
					i = slices.IndexFunc(old, func(o Payout) bool { return p.tells(o, all) })
				}
				if i >= 0 {
					qty = old[i].Qty
				}
			}
			if p.Qty = qty; math.Abs(qty) > tiny {
				due = append(due, p)
			}
		}
	}
	var left []Payout
	for _, p := range due {
		rate := rates[p.Currency]
		if rate > 0 {
			a.worth(&p, rate)
		}
		if p.Pay > s.now || rate <= 0 {
			left = append(left, p)
			continue
		}
		s.book(p)
	}
	all := append(others, left...)
	slices.SortStableFunc(all, func(x, y Payout) int { return cmp.Or(cmp.Compare(x.Pay, y.Pay), cmp.Compare(x.Symbol, y.Symbol)) })
	if all = all[:min(len(all), maxDue)]; !slices.EqualFunc(all, a.Due, func(x, y Payout) bool { return reflect.DeepEqual(x, y) }) {
		a.Due, s.dirty = all, true
	}
}

func (s *step) book(p Payout) {
	a := s.a
	p.T = s.now
	before := a.Balance
	a.Balance = clean(a.Balance + p.Amount)
	a.Earned = clean(a.Earned + p.Amount)
	a.Payouts = capped(append(a.Payouts, p), maxPayouts)
	a.Ledger = capped(append(a.Ledger, LedgerRow{T: s.now, Kind: "dividend", Symbol: p.Symbol, Amount: a.Balance - before, Before: before, After: a.Balance}), maxLedger)
	args := map[string]any{"symbol": p.Symbol, "ex": p.Ex, "pay": p.Pay, "qty": p.Qty, "each": p.Each, "currency": p.Currency, "amount": p.Amount}
	if p.Untold {
		args["untold"] = true
	}
	if p.Tax > 0 {
		args["tax"] = p.Tax
	}
	if len(p.Beside) > 0 {
		args["beside"] = p.Beside
	}
	s.journal("dividend", args)
	s.events = append(s.events, Event{Kind: "dividend", Payout: &p})
	s.sample(s.now)
}

// payers are the stocks a may get or owe a dividend of.
func (a *Account) payers(now int64) []string {
	seen := map[string]bool{}
	for sym := range a.Positions {
		seen[sym] = true
	}
	for _, p := range a.Due {
		seen[p.Symbol] = true
	}
	for i := len(a.Fills) - 1; i >= 0 && a.Fills[i].At > now-soldLately; i-- {
		seen[a.Fills[i].Symbol] = true
	}
	var out []string
	for sym := range seen {
		if a.Facts[sym].Class == "stock" {
			out = append(out, sym)
		}
	}
	slices.Sort(out)
	return out[:min(len(out), MaxSymbols)]
}

// payOut asks for the dividends of sym and books those that are due.
func (m *Manager) payOut(ctx context.Context, id, sym string) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	list, known := m.cfg.Dividends(ctx, sym)
	m.mu.Lock()
	a := m.find(id)
	if a == nil {
		m.mu.Unlock()
		return
	}
	own, facts := a.Currency, a.Facts[sym]
	rates := map[string]float64{}
	for _, p := range a.Due {
		if p.Symbol == sym {
			rates[p.Currency] = 0
		}
	}
	m.mu.Unlock()
	for i := range list {
		if list[i].Currency = currency(list[i].Currency); list[i].Currency == "" {
			list[i].Currency = facts.Currency
		}
		rates[list[i].Currency] = 0
	}
	for c := range rates {
		switch c {
		case own:
			rates[c] = 1
		case facts.Currency:
			rates[c] = facts.Rate
		default:
			if from, to := m.inUSD(ctx, c), m.inUSD(ctx, own); from > 0 && to > 0 {
				rates[c] = from / to
			}
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if a = m.find(id); a == nil || a.Currency != own {
		return
	}
	s := &step{a: a, now: m.now(), source: SourceQuote}
	_ = try(func() error { s.dividends(sym, list, known, rates); return nil })
	m.done(s)
}
