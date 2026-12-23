package portfolio

import (
	"context"
	"math"
	"slices"
)

// staleAfter is how many days without a price are more than a holiday: the
// longest there are, in China, take ten.
const staleAfter = 11

// mostGaps are listed, of the rest only the number is told.
const mostGaps = 500

// run is a portfolio through time: a value for each day.
type run struct {
	doc   *Doc
	known *known
	book  *book

	days     []int
	value    []float64
	in, out  []float64
	factors  []float64
	active   []bool // a holding was traded that day
	cash     []float64
	before   map[key]float64 // the values at the end of the day before the last
	last     map[key]float64
	problems problems
	gaps     []*Gap
	moreGaps int
	traded   map[string]given // the last price somebody paid
	inGap    map[string]*Gap  // the stretch a symbol is in
}

// Gap is a stretch of days in which something was held that had no price.
// Why: "before" its first price, a "gap" between two, "after" its last, or
// "none" at all.
type Gap struct {
	Symbol string  `json:"symbol"`
	From   string  `json:"from"`
	To     string  `json:"to"`
	Why    string  `json:"why"`
	Used   string  `json:"used"` // "close" or "trade": what stood in
	Price  float64 `json:"price"`
	Of     string  `json:"of"` // the day of that price
	to     int
}

// axis is every day that has a value: those with a price of something that
// is held, with one of the benchmark, or with a transaction.
func (h *run) axis(ctx context.Context, benchmark *Closes, today int) error {
	if len(h.doc.txs) == 0 {
		return nil
	}
	first := h.doc.txs[0].day
	set := map[int]bool{}
	for _, t := range h.doc.txs {
		set[t.day] = true
	}
	take := func(c *Closes, from, to int) {
		if c == nil {
			return
		}
		for i := max(c.upTo(from-1)+1, 0); i < len(c.Days) && c.Days[i] <= min(to, today); i++ {
			set[c.Days[i]] = true
		}
	}
	take(benchmark, first, today)
	dry := newBook(h.doc, h.known)
	for i := range h.doc.txs {
		if i%lookAfter == 0 && ctx.Err() != nil {
			return ctx.Err()
		}
		dry.apply(&h.doc.txs[i])
	}
	for symbol, list := range dry.held {
		for i, x := range list {
			if x.long.Sign() == 0 && x.short.Sign() == 0 {
				continue
			}
			to := today
			if i+1 < len(list) {
				to = list[i+1].day
			}
			take(h.known.closes[symbol], x.day, to)
		}
	}
	for d := range set {
		h.days = append(h.days, d)
	}
	slices.Sort(h.days)
	return nil
}

type held struct {
	side     *side
	qty      float64
	costBase float64
	point    float64
	currency string
}

// walk counts the transactions day by day and values what is held at the
// end of each.
func (h *run) walk(ctx context.Context) error {
	h.book = newBook(h.doc, h.known)
	h.traded, h.inGap = map[string]given{}, map[string]*Gap{}
	h.before, h.last = map[key]float64{}, map[key]float64{}
	rates := map[string]float64{} // of the day, 0 for none
	open := []*held{}
	by := map[key]*held{}
	next := 0
	before := 0.0
	for _, day := range h.days {
		if err := ctx.Err(); err != nil {
			return err
		}
		h.book.newDay()
		for ; next < len(h.doc.txs) && h.doc.txs[next].day <= day; next++ {
			t := &h.doc.txs[next]
			if p := h.book.apply(t); p != nil {
				h.problems.add(*p)
			} else if p := h.far(t); p != nil {
				h.problems.add(*p)
			}
			h.remember(t)
			for _, short := range []bool{false, true} {
				k := key{t.Symbol, short}
				s := h.book.sides[k]
				if s == nil {
					continue
				}
				x := by[k]
				if x == nil {
					x = &held{side: s, point: h.known.point(t.Symbol).Float(), currency: h.book.currencyOf(t)}
					by[k] = x
					open = append(open, x)
				}
				x.qty, x.costBase = s.qty.Float(), s.costBase.Float()
			}
		}
		h.before, h.last = h.last, h.before
		clear(h.last)
		clear(rates)
		sum, traded := h.book.cash.Float(), false
		for _, x := range open {
			if x.qty == 0 || x.side.noRate {
				continue
			}
			price, fresh := h.price(x.side.symbol, day)
			rate, ok := rates[x.currency]
			if !ok {
				if d, known := h.known.rate(x.currency, day); known {
					rate = d.Float()
					h.oldRate(x.currency, day)
				}
				rates[x.currency] = rate
			}
			if rate == 0 {
				x.side.noRate = true
				continue
			}
			v := x.qty * price * x.point * rate
			if x.side.short {
				v = 2*x.costBase - v
			}
			h.last[x.side.key] = v
			sum += v
			traded = traded || fresh
		}
		in, out := h.book.dayIn.Float(), h.book.dayOut.Float()
		f := factor(before, in, out, sum)
		h.value, h.in, h.out = append(h.value, sum), append(h.in, in), append(h.out, out)
		h.factors, h.cash = append(h.factors, f), append(h.cash, h.book.cash.Float())
		h.active = append(h.active, traded && before+in > 0)
		before = sum
	}
	return nil
}

// price is what a share was worth at the end of a day, in the shares of that
// day, and whether it was traded on it. A day without is noted.
func (h *run) price(symbol string, day int) (float64, bool) {
	c := h.known.closes[symbol]
	trade, paid := h.traded[symbol]
	at := -1
	if c != nil {
		at = c.upTo(day)
	}
	if at >= 0 && day-c.Days[at] < staleAfter {
		delete(h.inGap, symbol)
		return c.Price[at] * h.later(symbol, day), c.Days[at] == day
	}
	g := Gap{Symbol: symbol, From: dateText(day), To: dateText(day), to: day}
	switch {
	case c == nil || len(c.Days) == 0:
		g.Why = "none"
	case at < 0:
		g.Why = "before"
	case at == len(c.Days)-1:
		g.Why = "after"
	default:
		g.Why = "gap"
	}
	if at >= 0 && !(paid && trade.day > c.Days[at]) {
		g.Used, g.Price, g.Of = "close", c.Price[at]*h.later(symbol, day), dateText(c.Days[at])
	} else {
		g.Used, g.Price, g.Of = "trade", trade.rate.Float(), dateText(trade.day)
	}
	// The same stretch goes on, whatever was paid for the symbol meanwhile.
	if x := h.inGap[symbol]; x != nil && x.Why == g.Why && day-x.to < 40 {
		x.To, x.to, x.Used, x.Price, x.Of = g.To, day, g.Used, g.Price, g.Of
	} else {
		h.inGap[symbol] = &g
		if len(h.gaps) < mostGaps {
			h.gaps = append(h.gaps, &g)
		} else {
			h.moreGaps++
		}
	}
	return g.Price, false
}

// oldRate notes the days on which a currency is converted with a close from
// long before: a pair without one is told of like a share without a price.
func (h *run) oldRate(currency string, day int) {
	if currency == h.doc.Currency {
		return
	}
	for _, one := range []string{currency, h.doc.Currency} {
		p := pairOf(one)
		if c := h.known.closes[p]; c != nil && c.upTo(day) >= 0 && h.known.usd(currency, day) > 0 && h.known.usd(h.doc.Currency, day) > 0 {
			h.price(p, day)
		}
	}
}

func (h *run) later(symbol string, day int) float64 {
	if e := h.known.events[symbol]; e != nil {
		if f := e.later(day); f > 0 && f < mostPrice {
			return f
		}
	}
	return 1
}

func (h *run) remember(t *tx) {
	switch {
	case trades(t.Type) && t.price.Sign() > 0:
		h.traded[t.Symbol] = given{t.day, t.price}
	case t.Type == Split:
		if g, ok := h.traded[t.Symbol]; ok {
			g.rate = g.rate.part(t.old, t.new)
			h.traded[t.Symbol] = g
		}
	}
}

// far tells of a price that is far from the close of its day: it may be one
// from before a split, or of another symbol.
func (h *run) far(t *tx) *Problem {
	c := h.known.closes[t.Symbol]
	if !trades(t.Type) || c == nil || t.price.Sign() == 0 {
		return nil
	}
	at := c.upTo(t.day)
	if at < 0 || c.Days[at] != t.day {
		return nil
	}
	near := c.Price[at] * h.later(t.Symbol, t.day)
	if r := t.price.Float() / near; r > 1.6 || r < 1/1.6 {
		return &Problem{Tx: t.ID, Code: priceFar, Counted: all, Close: short(near)}
	}
	return nil
}

// levels are the closes of c on the days of the run, in the portfolio's
// currency where convert is set; the first is the last one before the
// beginning, which a return is measured from.
func (h *run) levels(c *Closes, currency string, convert bool) []float64 {
	if c == nil || len(h.days) == 0 {
		return nil
	}
	at := func(day int) float64 {
		i := c.upTo(day)
		if i < 0 {
			return math.NaN()
		}
		if !convert {
			return c.Price[i]
		}
		rate, ok := h.known.rate(currency, day)
		if !ok {
			return math.NaN()
		}
		return c.Price[i] * rate.Float()
	}
	out := []float64{at(h.days[0] - 1)}
	for _, d := range h.days {
		out = append(out, at(d))
	}
	if math.IsNaN(out[0]) {
		out[0] = out[1]
	}
	return out
}
