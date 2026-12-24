package pine

import (
	"math"
	"slices"
	"sort"

	"candle/market"
)

// The broker a strategy trades with on bars past. Within a bar the price is
// taken to go from the open to the nearer of the high and the low, to the
// other, and to the close; with lower-timeframe bars at hand (the bar
// magnifier), it does so within each of those. An order fills where that path
// first meets it, or at the open when the price is past it by then, and what
// an entry's exits do depends only on the path after the entry.

type orderKind uint8

const (
	ordEntry orderKind = iota // strategy.entry: turns the position round
	ordOrder                  // strategy.order: adds to it or takes from it
	ordClose
	ordCloseAll
)

// workingOrder is one not filled yet.
type workingOrder struct {
	kind    orderKind
	id      string
	side    int     // +1 to buy, -1 to sell; of a close, 0
	qty     float64 // na for the default of an entry, for all of a close
	qtyPct  float64
	limit   float64
	stop    float64
	comment string
	alert   string
	silent  bool
	group   string // oca_name
	oca     string // oca_type
	taken   float64
	active  bool // of a stop with a limit: the stop was reached
	born    int  // the bar it was first placed on under its id
	tick    int  // what the time was when it was placed: it fills later
}

// exitOrder is a strategy.exit: for each entry it is of, orders at a stop,
// at a limit and at a trailing stop, the first of which to fill ends the
// others.
type exitOrder struct {
	id           string
	from         string // from_entry, "" for every entry
	qty, qtyPct  float64
	profit, loss float64 // in ticks from the entry
	limit, stop  float64
	trailPrice   float64
	trailPoints  float64
	trailOffset  float64
	group        string
	taken        float64
	comments     [4]string // by reason
	alerts       [4]string
	silent       bool
	bar          int
	tick         int
}

const (
	exitAny = iota
	exitProfit
	exitLoss
	exitTrail
)

// lot is an entry with what is left of it. Which entry an exit is of and
// which trade it closes differ where the oldest trade is closed first (see
// StrategyConfig.CloseEntriesRule): claim is what may still be exited by the
// entry's name, qty what is open of its trade.
type lot struct {
	no        int
	entryID   string
	comment   string
	size      float64 // as it was filled
	qty       float64
	claim     float64
	price     float64
	fee       float64 // of qty
	bar       int
	time      int64
	high, low float64 // the price's since
}

// trail is where a trailing stop is for a lot, and spent an exit that has
// filled for one, which does not fill for it again.
type trail struct {
	exit   string
	lot    int
	active bool
	ext    float64
}

type spent struct {
	exit string
	lot  int
}

type strategyState struct {
	cfg  StrategyConfig
	opts BrokerOptions

	cash     float64
	posSide  int
	posQty   float64
	posPrice float64
	posFee   float64
	lots     []lot
	lotNo    int
	pending  []workingOrder
	exits    []exitOrder
	trails   []trail
	spents   []spent
	trades   []StrategyTrade
	signals  []StrategySignal
	fills    []OrderFill
	noted    int64 // the bytes of the texts in trades, signals and fills

	// Where it is.
	i       int
	time    int64
	clock   int     // counts the points of the path passed
	price   float64 // where the price is
	minTick float64
	point   float64
	least   float64 // the least quantity, 0 for no rounding
	path    []float64
	// again runs the script at a point of the bar's path, for
	// calc_on_order_fills and calc_on_every_history_tick; moved is whether an
	// order was filled since it last did.
	again func()
	moved bool

	risk riskRules
	tally
	equityCurve []float64
	posSizeHist []float64
	// The bars met with orders or a position, and those of them looked into
	// with shorter ones.
	met, magnified int

	m      *Machine
	labour int // done since the machine was last told
}

// toil counts n small steps of the broker's own loops, 16 for one of the
// script: they come under the limits of the run, and end when it is canceled.
func (st *strategyState) toil(n int) {
	if st.labour += n; st.labour >= 4096 && st.m != nil {
		n, st.labour = st.labour, 0
		if st.m.steps += int64(n / 16); st.m.steps >= st.m.pause {
			st.m.look()
		}
	}
}

// The orders of a run have a limit, as nothing else counts what they take.
// maxOrders is of those filled: twelve for each bar of the longest chart, and
// more than a long test has memory for. maxWaiting is of those that wait at
// the same time, which are all looked through for every new one.
const maxOrders, maxWaiting = 250_000, 10_000

func (st *strategyState) checkWaiting() {
	if len(st.pending)+len(st.exits) >= maxWaiting && st.m != nil {
		st.m.runErr("策略同时挂着的订单太多，最多 %d 笔", maxWaiting)
	}
}

func newStrategyState(cfg StrategyConfig, bars int) *strategyState {
	if cfg.InitialCapital <= 0 {
		cfg.InitialCapital = defaultCapital
	}
	st := &strategyState{cfg: cfg, cash: cfg.InitialCapital, equityCurve: make([]float64, bars), posSizeHist: make([]float64, bars), point: 1, minTick: 0.01}
	st.tally.begin(cfg.InitialCapital, cfg.RiskFreeRate)
	st.risk.begin()
	return st
}

// checkpoint copies st into dst. Lots, orders and the like change in place;
// trades, signals and fills are only added to, and the histories written over
// from the newest bar on.
func (st *strategyState) checkpoint(dst *strategyState) *strategyState {
	if dst == nil {
		dst = new(strategyState)
	}
	lots, pending, exits := append(dst.lots[:0], st.lots...), append(dst.pending[:0], st.pending...), append(dst.exits[:0], st.exits...)
	trails, spents, path := append(dst.trails[:0], st.trails...), append(dst.spents[:0], st.spents...), dst.path
	*dst = *st
	dst.lots, dst.pending, dst.exits, dst.trails, dst.spents, dst.path = lots, pending, exits, trails, spents, path
	dst.signals, dst.trades, dst.fills = slices.Clip(st.signals), slices.Clip(st.trades), slices.Clip(st.fills)
	return dst
}

func (st *strategyState) ensureLen(n, keep int) {
	st.equityCurve = resizeFloatSlice(st.equityCurve, n, keep)
	st.posSizeHist = resizeFloatSlice(st.posSizeHist, n, keep)
}

func resizeFloatSlice(b []float64, n, keep int) []float64 {
	if cap(b) < n {
		g := make([]float64, n, n+n/4+64)
		copy(g, b[:min(keep, len(b))])
		return g
	}
	b = b[:n]
	if keep < n {
		clear(b[keep:n])
	}
	return b
}

func validPrice(p float64) bool { return p > 0 && !math.IsInf(p, 0) }

// exact is the number the decimal digits of v stand for: 107.4 + 0.01 is
// 107.41000000000001 in floating point, and a level counted from that would
// be missed by a price that just reaches it.
func exact(v float64) float64 {
	if !validPrice(v) {
		return v
	}
	p := math.Pow10(12 - int(math.Floor(math.Log10(v))))
	if r := math.Round(v*p) / p; validPrice(r) {
		return r
	}
	return v
}

func (st *strategyState) fee(price, qty float64) float64 {
	if st.cfg.CommissionValue <= 0 || qty <= 0 || !validPrice(price) {
		return 0
	}
	switch st.cfg.CommissionType {
	case "cash_per_order":
		return st.cfg.CommissionValue
	case "cash_per_contract":
		return qty * st.cfg.CommissionValue
	default: // "percent"
		return price * qty * st.point * (st.cfg.CommissionValue / 100.0)
	}
}

// openProfit is the open position's profit at mark, less what was paid to
// open it.
func (st *strategyState) openProfit(mark float64) float64 { return st.ahead(mark) - st.posFee }

// ahead is what the position has made with the price at mark, no fee counted.
func (st *strategyState) ahead(mark float64) float64 {
	if st.posSide == 0 || !validPrice(mark) {
		return 0
	}
	return (mark - st.posPrice) * float64(st.posSide) * st.posQty * st.point
}

// settled is the account without what the position is ahead or behind: the
// fees of its entries are paid.
func (st *strategyState) settled() float64 { return st.cash - st.posFee }

func (st *strategyState) equity(mark float64) float64 { return st.settled() + st.ahead(mark) }

func (st *strategyState) slip(price float64, buy bool) float64 {
	if st.cfg.Slippage <= 0 || st.minTick <= 0 {
		return price
	}
	d := float64(st.cfg.Slippage) * st.minTick
	if buy {
		return exact(price + d)
	}
	return exact(math.Max(price-d, st.minTick))
}

// defaultQty is the quantity of an order given none that fills at price.
func (st *strategyState) defaultQty(price float64) float64 {
	if !validPrice(price) {
		return 0
	}
	v := st.cfg.DefaultQtyValue
	switch st.cfg.DefaultQtyType {
	case "fixed":
	case "cash":
		v = v / price / st.point
	default: // "percent_of_equity"
		v = math.Max(st.equity(price), 0) * (v / 100.0) / price / st.point
	}
	if st.least > 0 {
		v = math.Floor(v/st.least+1e-9) * st.least
	}
	return v
}

// sync works the position out again from the lots.
func (st *strategyState) sync() {
	st.lots = slices.DeleteFunc(st.lots, func(l lot) bool { return l.qty == 0 && l.claim == 0 })
	if len(st.lots) == 0 {
		st.posSide, st.posQty, st.posPrice, st.posFee = 0, 0, 0, 0
		st.trails, st.spents = st.trails[:0], st.spents[:0]
		return
	}
	var qty, cost, fee float64
	n, first := 0, 0.0
	for _, l := range st.lots {
		if l.qty == 0 {
			continue
		}
		if n++; n == 1 {
			first = l.price
		}
		qty += l.qty
		cost += l.price * l.qty
		fee += l.fee
	}
	st.posQty, st.posFee, st.posPrice = qty, fee, first
	if n > 1 {
		st.posPrice = cost / qty
	}
}

// openLots is how many entries are open.
func (st *strategyState) openLots() int {
	n := 0
	for _, l := range st.lots {
		if l.qty > 0 {
			n++
		}
	}
	return n
}

// claimed is how much of the position the entries named id have, "" for all.
func (st *strategyState) claimed(id string) float64 {
	q := 0.0
	for _, l := range st.lots {
		if id == "" || l.entryID == id {
			q += l.claim
		}
	}
	return q
}

// place puts o among the orders, in the place of the one of its kind and
// name.
func (st *strategyState) place(o workingOrder) {
	if !st.open() {
		return
	}
	st.toil(len(st.pending))
	o.born, o.tick = st.i, st.clock
	if o.kind == ordEntry || o.kind == ordOrder {
		if o.side == 0 {
			return
		}
		for k := range st.pending {
			if p := &st.pending[k]; p.kind == o.kind && p.id == o.id {
				if o.side == p.side {
					o.born = p.born
					o.active = p.active && p.stop == o.stop && p.limit == o.limit
				}
				*p = o
				return
			}
		}
	}
	st.checkWaiting()
	st.pending = append(st.pending, o)
}

func (st *strategyState) placeExit(e exitOrder) {
	if !st.open() {
		return
	}
	st.toil(len(st.exits))
	e.bar, e.tick = st.i, st.clock
	for k := range st.exits {
		if o := &st.exits[k]; o.id == e.id && o.from == e.from {
			e.taken = o.taken
			*o = e
			return
		}
	}
	st.checkWaiting()
	st.exits = append(st.exits, e)
}

func (st *strategyState) cancel(id string) {
	st.toil(len(st.pending) + len(st.exits))
	st.pending = slices.DeleteFunc(st.pending, func(o workingOrder) bool { return o.id == id })
	st.exits = slices.DeleteFunc(st.exits, func(e exitOrder) bool { return e.id == id })
}

func (st *strategyState) cancelAll() { st.pending, st.exits = st.pending[:0], st.exits[:0] }

// prune drops the exits of entries that are neither open nor waiting. One
// that waits has those placed since it does.
func (st *strategyState) prune() {
	if len(st.exits) == 0 {
		return
	}
	n := 0
	st.exits = slices.DeleteFunc(st.exits, func(e exitOrder) bool {
		for _, l := range st.lots {
			n++
			if l.claim > 0 && (e.from == "" || e.from == l.entryID) {
				return false
			}
		}
		for _, o := range st.pending {
			n++
			if (o.kind == ordEntry || o.kind == ordOrder) && (e.from == "" || e.from == o.id) && e.bar >= o.born {
				return false
			}
		}
		return true
	})
	st.toil(n)
}

// beforeBar takes the price through bar i, filling what it meets. The orders
// are those placed on the bars before.
func (st *strategyState) beforeBar(m *Machine, i int) {
	b := m.bars[i]
	st.m = m
	st.i, st.time, st.moved = i, b.T, false
	st.minTick, st.point, st.least = m.tick(), m.pointValue()*st.opts.rateAt(b.T), m.info().MinContract
	st.risk.day(st, m)
	st.clock++
	if len(st.pending) == 0 && len(st.lots) == 0 && !(st.cfg.CalcOnEveryHistoryTick && st.again != nil) {
		st.price = b.C
		return
	}
	inner := m.intrabars(i)
	st.met++
	if len(inner) > 0 {
		st.magnified++
	} else {
		st.through(b, st.cfg.CalcOnEveryHistoryTick)
		return
	}
	for k, b := range inner {
		if st.through(b, false); k < len(inner)-1 {
			st.visit(b.C, st.cfg.CalcOnEveryHistoryTick)
		}
	}
	st.walk(b.C)
	st.arrive(b.C)
}

// through takes the price from b's open to its close, the script run at every
// point before that one, or at those where orders were filled.
func (st *strategyState) through(b market.Bar, every bool) {
	st.clock++
	st.arrive(b.O)
	st.visit(b.O, every)
	first, then := b.L, b.H
	if b.H-b.O < b.O-b.L {
		first, then = b.H, b.L
	}
	for k, x := range [3]float64{first, then, b.C} {
		st.walk(x)
		st.clock++
		if st.arrive(x); k < 2 {
			st.visit(x, every)
		}
	}
}

// visit runs the script at x, a point of the path the price has come to, when
// an order was filled on the way there, or every time. What it orders at the
// market is filled at x too: the script runs again for that at the next point.
func (st *strategyState) visit(x float64, every bool) {
	if st.again == nil || !st.moved && !every {
		return
	}
	st.moved = false
	st.again()
	st.clock++
	st.arrive(x)
}

// atClose fills, at the close of the bar the script has just run on, what it
// has ordered.
func (st *strategyState) atClose(b market.Bar) {
	st.clock++
	st.arrive(b.C)
}

// maxFills bounds the orders filled at one price.
const maxFills = 1000

// arrive is the price at x, a point of the path. It may have come there at
// once, as at an open.
func (st *strategyState) arrive(x float64) {
	st.price = x
	st.mark(x)
	for n := 0; n < maxFills && st.fillNext(x, false); n++ {
	}
	if st.posSide != 0 {
		st.checkMargin(x)
	}
	st.see(st.settled(), st.ahead(x))
	st.risk.check(st, x)
}

// walk takes the price from where it is to x, stopping at each order it
// meets.
func (st *strategyState) walk(x float64) {
	for n := 0; n < maxFills; n++ {
		at, ok := st.nearest(x)
		if !ok {
			break
		}
		st.price = at
		st.mark(at)
		for ; n < maxFills && st.fillNext(at, true); n++ {
		}
	}
	st.price = x
	st.mark(x)
}

// mark notes that the price was at x.
func (st *strategyState) mark(x float64) {
	st.toil(len(st.lots) + len(st.exits))
	for k := range st.lots {
		l := &st.lots[k]
		l.high, l.low = max(l.high, x), min(l.low, x)
	}
	if st.posSide == 0 {
		return
	}
	for k := range st.exits {
		e := &st.exits[k]
		if !(e.trailOffset >= 0) {
			continue
		}
		for j := range st.lots {
			l := &st.lots[j]
			from, ok := st.trailStart(e, l)
			if !ok {
				continue
			}
			t := st.trailOf(e.id, l.no)
			if t == nil {
				st.trails = append(st.trails, trail{exit: e.id, lot: l.no})
				t = &st.trails[len(st.trails)-1]
			}
			d := float64(st.posSide)
			switch {
			case t.active:
				t.ext = d * max(d*t.ext, d*x)
			case d*(x-from) >= 0:
				t.active, t.ext = true, x
			}
		}
	}
}

func (st *strategyState) trailOf(exit string, no int) *trail {
	st.toil(1 + len(st.trails))
	for k := range st.trails {
		if t := &st.trails[k]; t.exit == exit && t.lot == no {
			return t
		}
	}
	return nil
}

// trailStart is the price that sets off e's trailing stop for l.
func (st *strategyState) trailStart(e *exitOrder, l *lot) (float64, bool) {
	if l.claim == 0 || e.from != "" && e.from != l.entryID {
		return 0, false
	}
	d := float64(st.posSide)
	at, some := 0.0, false
	if validPrice(e.trailPrice) {
		at, some = e.trailPrice, true
	}
	if e.trailPoints >= 0 && (!some || st.cfg.version >= 6) {
		p := exact(l.price + d*e.trailPoints*st.minTick)
		if !some || d*(p-at) < 0 {
			at = p
		}
		some = true
	}
	return at, some
}

// exitLevels are the prices e fills at for l, na where it has none.
func (st *strategyState) exitLevels(e *exitOrder, l *lot) (stop, limit, trailing float64) {
	d := float64(st.posSide)
	stop, limit, trailing = nan, nan, nan
	nearer := func(at *float64, given, ticks, sign float64) { // sign: +1 for the side of a profit
		if validPrice(given) {
			*at = given
		}
		if ticks > 0 && (math.IsNaN(*at) || st.cfg.version >= 6) {
			p := exact(l.price + sign*d*ticks*st.minTick)
			if math.IsNaN(*at) || sign*d*(p-*at) < 0 {
				*at = p
			}
		}
	}
	nearer(&stop, e.stop, e.loss, -1)
	nearer(&limit, e.limit, e.profit, 1)
	if e.trailOffset >= 0 {
		if t := st.trailOf(e.id, l.no); t != nil && t.active {
			trailing = exact(t.ext - d*e.trailOffset*st.minTick)
		}
	}
	return stop, limit, trailing
}

// works is whether e has orders for l.
func (st *strategyState) works(e *exitOrder, l *lot) bool {
	st.toil(1 + len(st.spents))
	if l.claim == 0 || e.from != "" && e.from != l.entryID || slices.Contains(st.spents, spent{e.id, l.no}) {
		return false
	}
	return validPrice(e.stop) || validPrice(e.limit) || e.profit > 0 || e.loss > 0 || e.trailOffset >= 0 && (validPrice(e.trailPrice) || e.trailPoints >= 0)
}

// share is how much of lot l the exit st.exits[k] is for: what it asks for,
// of what the ones before it leave.
func (st *strategyState) share(k int, l *lot) float64 {
	left := l.claim
	for j := 0; j <= k; j++ {
		e := &st.exits[j]
		if !st.works(e, l) {
			continue
		}
		want := l.size
		if e.qty > 0 {
			want = e.qty
		} else if e.qtyPct > 0 {
			want = l.size * min(e.qtyPct, 100) / 100
		}
		want = min(max(want-e.taken, 0), left)
		if j == k {
			return want
		}
		left -= want
	}
	return 0
}

// beyond is where the price must go to fill a limit order: past the limit by
// the ticks asked for, up (+1) or down.
func (st *strategyState) beyond(limit, way float64) float64 {
	if st.cfg.FillLimits == 0 {
		return limit
	}
	return exact(limit + way*float64(st.cfg.FillLimits)*st.minTick)
}

// levels are the prices that set o off: by a move up, by a move down.
func (st *strategyState) levels(o *workingOrder) (up, down float64) {
	up, down = nan, nan
	if o.kind != ordEntry && o.kind != ordOrder {
		return
	}
	stop, limit := validPrice(o.stop), validPrice(o.limit)
	d := float64(o.side)
	at := nan
	switch {
	case stop && !(limit && o.active):
		at = o.stop
	case limit:
		at, d = st.beyond(o.limit, -d), -d
	default:
		return
	}
	if d > 0 {
		return at, nan
	}
	return nan, at
}

// nearest is the first price at which something fills on the way to x.
func (st *strategyState) nearest(x float64) (at float64, ok bool) {
	p := st.price
	if x == p {
		return 0, false
	}
	st.toil(len(st.pending))
	up := x > p
	try := func(level float64) {
		if up && level > p && level <= x && (!ok || level < at) || !up && level < p && level >= x && (!ok || level > at) {
			at, ok = level, true
		}
	}
	for k := range st.pending {
		if u, d := st.levels(&st.pending[k]); up {
			try(u)
		} else {
			try(d)
		}
	}
	if st.posSide == 0 {
		return at, ok
	}
	for k := range st.exits {
		e := &st.exits[k]
		for j := range st.lots {
			l := &st.lots[j]
			if !st.works(e, l) {
				continue
			}
			stop, limit, trailing := st.exitLevels(e, l)
			if up == (st.posSide > 0) {
				try(st.beyond(limit, float64(st.posSide)))
			} else {
				try(stop)
				try(trailing)
			}
		}
	}
	return at, ok
}

// fillNext fills the first order the price x sets off, and tells whether
// there was one. met is whether the price is on its way: then market orders
// wait, and what was ordered at this very point fills only at its own price.
func (st *strategyState) fillNext(x float64, met bool) bool {
	st.toil(len(st.pending))
	for k := range st.pending {
		o := &st.pending[k]
		up, down := st.levels(o)
		market := math.IsNaN(up) && math.IsNaN(down)
		if o.tick >= st.clock && !(met && (x == up || x == down)) {
			continue
		}
		if market && met || !market && !(x >= up) && !(x <= down) {
			continue
		}
		stop, limit := validPrice(o.stop), validPrice(o.limit)
		if stop && limit && !o.active {
			if o.active = true; float64(o.side)*(x-st.beyond(o.limit, -float64(o.side))) > 0 {
				return true // now a limit order, not there yet
			}
		}
		ord := *o
		st.pending = slices.Delete(st.pending, k, k+1)
		price := x
		if limit && !market {
			if x == st.beyond(ord.limit, -float64(ord.side)) {
				price = ord.limit
			}
		} else if ord.kind == ordEntry || ord.kind == ordOrder {
			price = st.slip(x, ord.side > 0)
		} else {
			price = st.slip(x, st.posSide < 0)
		}
		st.fill(ord, price)
		return true
	}
	if st.posSide == 0 {
		return false
	}
	d := float64(st.posSide)
	for k := range st.exits {
		e := &st.exits[k]
		for j := range st.lots {
			l := &st.lots[j]
			if !st.works(e, l) {
				continue
			}
			stop, limit, trailing := st.exitLevels(e, l)
			target := st.beyond(limit, d)
			if e.tick >= st.clock && !(met && (x == stop || x == trailing || x == target)) {
				continue
			}
			why, price := 0, st.slip(x, d < 0)
			switch {
			case d*(x-stop) <= 0:
				why = exitLoss
			case d*(x-trailing) <= 0:
				why = exitTrail
			case d*(x-target) >= 0:
				if why, price = exitProfit, x; x == target {
					price = limit
				}
			default:
				continue
			}
			qty := st.share(k, l)
			st.spents = append(st.spents, spent{e.id, l.no})
			if qty <= 0 {
				return true
			}
			st.fillExit(*e, *l, why, qty, price)
			return true
		}
	}
	return false
}

// intrabars are the shorter bars within bar i, for a strategy that asks for
// them, none where there are none to be had.
func (m *Machine) intrabars(i int) []market.Bar {
	fs := m.env.feeds
	if m.strat == nil || !m.strat.cfg.BarMagnifier || fs == nil {
		return nil
	}
	tf := magnifierTF(m.env)
	ms := tfMillis(tf, m.env)
	if ms >= m.env.IntervalMs {
		return nil
	}
	f, ok := m.bringBars(fs, tickerSpec{Symbol: m.env.Ticker}, tf, ms)
	if !ok || f.err != nil {
		return nil
	}
	t, end := m.bars[i].T, m.barEnd(i)
	from := sort.Search(len(f.bars), func(k int) bool { return f.bars[k].T >= t })
	return f.bars[from : from+sort.Search(len(f.bars)-from, func(k int) bool { return f.bars[from+k].T >= end })]
}

// magnifierTF is the timeframe of the bars a chart's are looked into with.
func magnifierTF(env Env) string {
	for _, r := range []struct {
		ms int64
		tf string
	}{{7 * dayMs, "D"}, {3 * dayMs, "240"}, {dayMs, "60"}, {240 * 60_000, "30"}, {60 * 60_000, "10"}, {30 * 60_000, "5"}, {15 * 60_000, "2"},
		{10 * 60_000, "1"}, {5 * 60_000, "30S"}, {60_000, "10S"}, {30_000, "5S"}} {
		if env.IntervalMs >= r.ms {
			return r.tf
		}
	}
	return "1S"
}
