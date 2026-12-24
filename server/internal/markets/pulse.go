package markets

import (
	"math"
	"slices"
	"time"
)

// The table is read every few minutes while somebody looks. Its prices are
// remembered for two sessions, so that the moves of the last hour and of the
// last four can be told without asking anybody. They are of trading time, as
// the bars of a chart are, and missing where nobody looked at that time.
//
// They stay in memory: about 100 rounds of 8 bytes for each stock.

type beat struct {
	at    uint32 // Unix seconds, of the price
	price float32
}

// Minutes, and how far from the wanted moment a price may be.
const (
	hourBack, hourOff = 60, 8 * 60
	fourBack, fourOff = 240, 15 * 60
	mostBeats         = 200
)

// beats is what is remembered; Store.mu guards it.
type beats struct {
	of map[string][]beat
	// The session of the prices and the one before it.
	day, before usDay
}

// sessions finds the session at t, Unix ms, and the one before it. False
// outside the regular hours, for a price then is of the hours around them.
func (b *beats) sessions(t int64) bool {
	if day := newYorkDay(t); b.day.day != day || b.day.opens == 0 {
		s, ok := sessionOn(day)
		if !ok {
			return false
		}
		b.day, b.before = s, sessionBefore(day)
	}
	return t >= b.day.opens && t <= b.day.closes+int64(2*time.Minute/time.Millisecond)
}

// add remembers a price. The caller holds Store.mu.
func (b *beats) add(q Quote) {
	if !(q.Price > 0) || !b.sessions(q.At) {
		return
	}
	if b.of == nil {
		b.of = map[string][]beat{}
	}
	list, at := b.of[q.Symbol], uint32(q.At/1000)
	if n := len(list); n > 0 && at < list[n-1].at+60 {
		return
	}
	from := uint32(b.before.opens / 1000)
	list = slices.DeleteFunc(list, func(x beat) bool { return x.at < from })
	if len(list) >= mostBeats {
		list = list[len(list)-mostBeats+1:]
	}
	b.of[q.Symbol] = append(list, beat{at, float32(q.Price)})
}

// move is the change of a price against that of so many trading minutes
// before, in percent; nil when none of about then is known.
func (b *beats) move(q Quote, minutes, off int64) *float64 {
	list := b.of[q.Symbol]
	if len(list) == 0 || !b.sessions(q.At) {
		return nil
	}
	now := min(q.At, b.day.closes)
	want := now - minutes*60_000
	if want < b.day.opens { // the rest is at the end of the session before
		want = b.before.closes - (b.day.opens - want)
	}
	near, far := beat{}, off+1
	for _, x := range list {
		if d := int64(math.Abs(float64(int64(x.at) - want/1000))); d < far {
			near, far = x, d
		}
	}
	if far > off {
		return nil
	}
	was := price(near.price)
	// Half as much or twice as much overnight is a split, not a move.
	if int64(near.at) < b.day.opens/1000 && (q.Price > was*1.6 || q.Price < was/1.6) {
		return nil
	}
	return percent(q.Price, was)
}

// drop forgets those that are not in the table any more.
func (b *beats) drop(in map[string]bool) {
	for sym := range b.of {
		if !in[sym] {
			delete(b.of, sym)
		}
	}
}
