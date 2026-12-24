package alerts

import "time"

// maxWaiting is how many prices of a symbol wait at most.
const maxWaiting = 5000

// waited is a price with when it came: by the clock of the manager, and by that
// of the machine.
type waited struct {
	price     float64
	at, heard time.Time
}

// waiting is what is known of a symbol whose minutes are being looked for.
type waiting struct {
	held      bool          // its prices wait
	wake      chan struct{} // they wait again: whoever looks for the minutes is not to pause now
	prices    []waited
	low, high float64
}

func newWaiting(held bool) *waiting { return &waiting{held: held, wake: make(chan struct{}, 1)} }

// add keeps p. Of too many the lowest, the highest and the newest stay.
func (w *waiting) add(p waited) {
	n := len(w.prices)
	if n == 0 {
		w.low, w.high = p.price, p.price
	} else if last := w.prices[n-1].price; last == p.price {
		return
	} else if n >= maxWaiting && last != w.low && last != w.high {
		w.prices = w.prices[:n-1]
	}
	w.low, w.high = min(w.low, p.price), max(w.high, p.price)
	w.prices = append(w.prices, p)
}

// heldPrice is a price that waits, as it is kept on the disk.
type heldPrice struct {
	P  float64 `json:"p"`
	At int64   `json:"at"` // Unix seconds
}

// heldPrices are the prices that wait now, by key of quotes. The caller holds
// m.mu.
func (m *Manager) heldPrices() map[string][]heldPrice {
	var out map[string][]heldPrice
	for key, w := range m.filling {
		if !w.held {
			continue
		}
		if out == nil {
			out = map[string][]heldPrice{}
		}
		for _, p := range w.prices {
			out[key] = append(out[key], heldPrice{p.price, p.at.Unix()})
		}
	}
	return out
}

// resume has the prices that waited when the program stopped wait once more,
// for the minutes before them.
func (m *Manager) resume() {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.filling == nil || m.bars == nil {
		return
	}
	for key, list := range m.restored {
		w := newWaiting(true)
		for _, p := range list {
			if finite(p.P) && p.P > 0 && p.At > 0 {
				w.add(waited{p.P, time.Unix(p.At, 0), time.Now()})
			}
		}
		if len(w.prices) == 0 || len(m.quotes[key]) == 0 || m.filling[key] != nil {
			continue
		}
		m.filling[key], m.filled[key] = w, w.prices[0].at
		m.wg.Go(func() { m.fillGap(key) })
	}
	m.restored = nil
}

// letGo judges the prices that wait, in the order they came. There may be a gap
// between them, too: those from before a stop, and the first one after it. One
// that looks like a price after a split goes on waiting with those behind it,
// until somebody has asked. The caller holds m.mu.
func (m *Manager) letGo(key string, w *waiting) (fired []firing) {
	now := m.now()
	for i, p := range w.prices {
		if m.jumped(key, p) {
			w.prices = w.prices[i:]
			return fired
		}
		if i > 0 && p.at.Sub(w.prices[i-1].at) >= priceGap {
			m.openGap(key, p.at)
		}
		fired = append(fired, m.judgePrice(key, p, now)...)
	}
	w.held, w.prices = false, nil
	return fired
}
