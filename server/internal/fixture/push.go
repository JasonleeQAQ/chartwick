package fixture

import (
	"slices"
	"time"

	"chartwick/internal/provider"
)

// A push is a price set by hand. It holds until the next one: the made-up
// market does not go on by itself after it.
type push struct {
	t     int64 // Unix ms
	price float64
}

// Push sets the price of sym from now on and tells everyone who watches it at
// once, also when the clock stands still.
func (p *Provider) Push(sym string, price float64) error {
	w, err := p.of(sym)
	if err != nil {
		return err
	}
	p.mu.Lock()
	w.byHand.Store(true)
	p.series[sym] = w
	p.mu.Unlock()
	now := p.Now().UnixMilli()
	w.pushMu.Lock()
	w.pushes = append(slices.Clone(w.pushes), push{now, price})
	w.pushMu.Unlock()
	p.wakeAll()
	return nil
}

// Advance moves the clock on.
func (p *Provider) Advance(d time.Duration) {
	p.offset.Add(int64(d.Truncate(time.Second)))
	p.wakeAll()
}

func (p *Provider) wakeAll() {
	p.mu.Lock()
	close(p.wake)
	p.wake = make(chan struct{})
	p.mu.Unlock()
}

func (p *Provider) woken() <-chan struct{} {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.wake
}

// pushed is minutes, the last of which is as it stands at now, with the
// prices set by hand.
func (w *series) pushed(minutes []provider.Bar, d day, now int64) []provider.Bar {
	w.pushMu.Lock()
	pushes := w.pushes
	w.pushMu.Unlock()
	if len(pushes) == 0 || len(minutes) == 0 || minutes[len(minutes)-1].T+60_000 <= pushes[0].t {
		return minutes
	}
	out := slices.Clone(minutes)
	next, held := 0, 0.0
	for i := range out {
		b := &out[i]
		end := b.T + 60_000
		if held == 0 {
			if pushes[0].t >= end {
				continue
			}
			if pushes[0].t >= b.T { // the minute as it was when the first came
				*b = w.within(w.minuteAt(d, b.T), int((pushes[0].t-b.T)/1000))
			}
		} else {
			b.O, b.H, b.L, b.C = held, held, held, held
		}
		for next < len(pushes) && pushes[next].t < end {
			held = pushes[next].price
			if pushes[next].t < b.T { // set while the market was closed
				b.O, b.H, b.L = held, held, held
			}
			b.H, b.L, b.C = max(b.H, held), min(b.L, held), held
			next++
		}
	}
	return out
}

func (w *series) minuteAt(d day, t int64) provider.Bar {
	all := w.dayMinutes(d)
	i := slices.IndexFunc(all, func(b provider.Bar) bool { return b.T == t })
	return all[i]
}
