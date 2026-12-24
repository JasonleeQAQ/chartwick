package paper

import (
	"context"
	"math"
	"slices"
	"time"
)

// Split is New shares for Old from At on, the midnight before the first day
// they trade as such.
type Split struct {
	At       int64
	New, Old float64
}

// jump is a price that is so far from the last one that it looks like a split
// nobody has told of yet.
type jump struct {
	since int64 // when it was seen first
	asked int64 // when the source was asked last
	fine  int64 // until then it is taken for what it is: a price
}

const (
	jumpGap  = 3 * 3600 // splits are made while the market is closed
	jumpAsk  = 5 * 60   // between two questions about one jump
	jumpWait = 30 * 60  // after that long without a split it was none
	jumpOpen = 15 * 60  // some sources tell of a split only at the open
	jumpFine = 15 * 60
)

// leastSplit is the smallest move that is asked about: three for two, less what
// the price itself may have moved. Shares are put together by any number, so
// there is no list of ratios.
const leastSplit = 1.38

// tellable is the smallest split a price can tell from a day on which nothing
// happened; a smaller one is carried out as it is told.
const tellable = 1.1

// Move is how far the price of a symbol was from the last one after a pause.
type Move struct {
	T     int64   `json:"t"` // of the new price
	FromT int64   `json:"fromT"`
	From  float64 `json:"from"`
	To    float64 `json:"to"`
	Split bool    `json:"split,omitempty"` // it was one, and is carried out
}

// Moves are the large ones of a symbol since a time.
type Moves struct {
	Since int64  `json:"since"`
	List  []Move `json:"list,omitempty"`
}

const (
	leastMove = 0.04 // logarithm of the ratio
	maxMoves  = 20
)

// like is whether v is nearer to a split that makes f shares of one than to
// none, with room for half or twice the price at most.
func (v Move) like(f float64) bool {
	return math.Abs(math.Log(v.From/v.To/f)) < min(math.Abs(math.Log(f))/2, math.Ln2)
}

// sameSplit is how far apart two days of one split may lie, when it is
// corrected or told by another source.
const sameSplit = 5 * 86_400

// likeSplit is whether a move from one price to the next has the size of a split.
func likeSplit(from, to float64) bool {
	if !good(from) || !good(to) {
		return false
	}
	return max(from/to, to/from) >= leastSplit
}

// jumpedLocked is whether price must wait until it is known if sym has split:
// a stop-loss would else sell for a quarter of what the shares are worth. gap
// is how long there was no price before it.
func (m *Manager) jumpedLocked(a *Account, sym string, price float64, now, gap int64) bool {
	if m.cfg.Splits == nil || a.Facts[sym].Class != "stock" || !a.concerned(sym) || !likeSplit(a.Marks[sym].Price, price) {
		return false
	}
	j := m.jumps[sym]
	if j != nil && j.fine > 0 && now >= j.fine { // that one is over
		j = nil
		delete(m.jumps, sym)
	}
	if j == nil {
		if gap < jumpGap {
			return false
		}
		j = &jump{since: now}
		m.jumps[sym] = j
	}
	return j.fine == 0
}

// movedLocked notes how far price, one of the time at, is from the last one and
// carries out the splits that explain it: that a source has a split on a day
// does not make it one, it may have been put off. gap is as for jumpedLocked.
func (m *Manager) movedLocked(s *step, sym string, price float64, at, gap int64) bool {
	a := s.a
	if m.cfg.Splits == nil || a.Facts[sym].Class != "stock" || !a.concerned(sym) {
		return false
	}
	told, w, last := m.told[sym], a.moves(sym), a.Marks[sym]
	if v := (Move{T: at, FromT: last.T, From: last.Price, To: price}); good(v.From) && good(v.To) && at >= last.T && math.Abs(math.Log(v.From/v.To)) >= leastMove {
		j := m.jumps[sym]
		if gap >= jumpGap || j != nil && j.fine == 0 || slices.ContainsFunc(told, func(x Split) bool { return x.At <= at && x.valid() && v.like(x.New/x.Old) }) {
			if n := len(w.List); n > 0 && w.List[n-1].From == v.From && w.List[n-1].FromT == v.FromT {
				w.List[n-1] = v
			} else {
				w.List = capped(append(w.List, v), maxMoves)
			}
		}
	}
	was := false
	for _, x := range told {
		if x.At <= s.now && x.valid() && s.split(sym, x) {
			was = true
		}
	}
	if j := m.jumps[sym]; was && j != nil {
		j.fine = s.now + jumpFine
	}
	return was
}

func (x Split) valid() bool { return x.New > 0 && x.Old > 0 }

// moves begins with the last price that is known.
func (a *Account) moves(sym string) *Moves {
	w := a.Moves[sym]
	if w == nil {
		w = &Moves{Since: a.Marks[sym].T}
		if a.Moves == nil {
			a.Moves = map[string]*Moves{}
		}
		a.Moves[sym] = w
	}
	return w
}

// divide counts the positions and orders of sym in the shares of today when
// it has split since they were made. It is true while a jump of the price is
// not explained; prices and new orders wait then.
func (m *Manager) divide(ctx context.Context, id, sym string, patience time.Duration) bool {
	m.mu.Lock()
	a := m.find(id)
	if m.cfg.Splits == nil || a == nil || a.Kind != KindPaper || a.Facts[sym].Class != "stock" || !a.concerned(sym) {
		m.mu.Unlock()
		return false
	}
	now := m.now()
	if q, last := m.quotes[sym], a.Marks[sym]; q.T > last.T {
		m.jumpedLocked(a, sym, q.Price, now, now-last.T)
	}
	after := time.Time{}
	if j := m.jumps[sym]; j != nil && j.fine == 0 && now-j.asked >= jumpAsk {
		// What was said a moment after the jump is no answer for good.
		after, j.asked = time.Unix(now, 0), now
	}
	m.mu.Unlock()

	ctx, cancel := context.WithTimeout(ctx, patience)
	list := m.cfg.Splits(ctx, sym, after)
	cancel()

	m.mu.Lock()
	defer m.mu.Unlock()
	m.told[sym] = list
	was := false
	// All accounts at once: the next price is for all of them.
	for _, a := range m.accounts {
		if a.Kind != KindPaper || !a.concerned(sym) {
			continue
		}
		s := &step{a: a, now: now, source: SourceQuote}
		q := m.quotes[sym]
		was = m.movedLocked(s, sym, q.Price, q.T, q.T-a.Marks[sym].T) || was
		m.done(s)
	}
	j := m.jumps[sym]
	if j == nil || j.fine > 0 {
		return false
	}
	if h := m.hours[sym]; was || now-j.since >= jumpWait && h.Open(now, false) && h.Open(now-jumpOpen, false) {
		j.fine = now + jumpFine
		return false
	}
	return true
}

// split turns what was there before x into the shares after it: more of them
// at a lower price, worth the same. It is false when there is nothing to do or
// the price has not moved like it.
func (s *step) split(sym string, x Split) bool {
	a := s.a
	if a.carriedOut(sym, x) {
		return false
	}
	f := x.New / x.Old
	from, seen := x.At, x.At // the first day in the new shares, and the first price
	var move *Move
	if w := a.moves(sym); max(f, 1/f) >= tellable && x.At > w.Since {
		i := slices.IndexFunc(w.List, func(v Move) bool { return !v.Split && v.T >= x.At && v.like(f) })
		if i < 0 {
			return false
		}
		move = &w.List[i]
		seen = move.T
		if move.FromT >= x.At { // put off: the price was still the old one
			from += (move.T - x.At) / 86_400 * 86_400
		}
	}
	price := func(p *float64) { *p = clean(*p / f) }
	was := false
	if p := a.Positions[sym]; p != nil && max(p.OpenedAt, p.Split) < from {
		// What was traded since, before anybody told of the split, was in the
		// shares after it. What the position has cost stays.
		since := a.traded(sym, from)
		qty := clean((p.Qty-since)*f + since)
		if since == 0 || qty*p.Qty <= 0 {
			qty = clean(p.Qty * f)
			price(&p.Avg)
		} else {
			p.Avg = clean(p.Avg * p.Qty / qty)
		}
		p.Qty, p.Split, p.Since, was = qty, from, max(p.Since, from), true
	}
	for _, o := range a.Orders {
		if o.Symbol != sym || o.Since >= from {
			continue
		}
		o.Qty, o.Since, was = clean(o.Qty*f), from, true
		for _, p := range []*float64{&o.Limit, &o.Stop, &o.Extreme, &o.BarExtreme} {
			price(p)
		}
		if o.Trail != nil && o.Trail.Unit != "percent" {
			t := *o.Trail
			price(&t.Value)
			o.Trail = &t
		}
		o.Levels = slices.Clone(o.Levels)
		for i := range o.Levels {
			l := &o.Levels[i]
			price(&l.TP)
			price(&l.SL)
			if l.Trail != nil && l.Trail.Unit != "percent" {
				t := *l.Trail
				price(&t.Value)
				l.Trail = &t
			}
		}
	}
	if !was {
		return false
	}
	if move != nil {
		move.Split = true
	}
	if mark, ok := a.Marks[sym]; ok && mark.T < seen {
		price(&mark.Price)
		a.Marks[sym] = mark
	}
	a.Checked[sym] = max(a.Checked[sym], from)
	s.journal("split", map[string]any{"symbol": sym, "new": x.New, "old": x.Old, "at": x.At, "from": from})
	s.fitExits(sym)
	return true
}

// traded is what was bought less what was sold of sym from a time on.
func (a *Account) traded(sym string, from int64) float64 {
	sum := 0.0
	for _, f := range a.Fills {
		if f.Symbol == sym && f.T >= from {
			sum += sign(f.Side) * f.Qty
		}
	}
	return clean(sum)
}

// carriedOut is whether the journal has x already, be it for another day. The
// journal also outlives a time with a version that knows nothing of splits.
func (a *Account) carriedOut(sym string, x Split) bool {
	return slices.ContainsFunc(a.Journal, func(e Entry) bool {
		if e.Kind != "split" || e.Args["symbol"] != sym {
			return false
		}
		f := number(e.Args["new"]) / number(e.Args["old"])
		return math.Abs(f*x.Old/x.New-1) < 1e-9 && math.Abs(number(e.Args["at"])-float64(x.At)) <= sameSplit
	})
}

// number is one of a journal, which is another type once it was on disk.
func number(v any) float64 {
	switch v := v.(type) {
	case float64:
		return v
	case int64:
		return float64(v)
	}
	return 0
}
