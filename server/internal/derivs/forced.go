package derivs

import (
	"context"
	"sync"
	"time"

	"candle/market"
)

// Forced orders are only told as they happen, so they are gathered from the
// first time a script asks for them, a contract at a time, by the minute.

const (
	followAtMost = 6                // contracts at once
	followFor    = 30 * time.Minute // after the last question
	minutesKept  = 7 * 24 * 60
	minute       = int64(60_000)
)

type tally struct {
	t           int64
	long, short float64
}

type follow struct {
	stop  context.CancelFunc
	asked time.Time
	since int64
	rows  []tally
}

type forced struct {
	mu sync.Mutex
	by map[string]*follow
}

// bars are the sums in each bar since following began; none before that.
func (f *forced) bars(s *Source, symbol string, long bool, size, from, to int64) []market.Bar {
	f.mu.Lock()
	defer f.mu.Unlock()
	w := f.follow(s, symbol)
	if w == nil {
		return nil
	}
	var points []market.Bar
	for _, r := range w.rows {
		v := r.short
		if long {
			v = r.long
		}
		points = append(points, market.Bar{T: r.t, V: v})
	}
	now := s.Now().UnixMilli()
	var out []market.Bar
	for _, t := range opens(size, max(from, openOf(size, w.since)), min(to, now+1)) {
		end, v := nextOpen(size, t), 0.0
		for len(points) > 0 && points[0].T < end {
			if points[0].T >= t {
				v += points[0].V
			}
			points = points[1:]
		}
		out = append(out, market.Bar{T: t, O: v, H: v, L: v, C: v})
	}
	return out
}

func (f *forced) follow(s *Source, symbol string) *follow {
	now := s.Now()
	if w := f.by[symbol]; w != nil {
		w.asked = now
		return w
	}
	if len(f.by) >= followAtMost || s.Orders == nil {
		return nil
	}
	ctx, stop := context.WithCancel(context.Background())
	w := &follow{stop: stop, asked: now, since: now.UnixMilli()}
	if f.by == nil {
		f.by = map[string]*follow{}
	}
	f.by[symbol] = w
	go f.run(ctx, s, symbol, w)
	return w
}

func (f *forced) run(ctx context.Context, s *Source, symbol string, w *follow) {
	idle := time.NewTicker(time.Minute)
	defer idle.Stop()
	go func() {
		for ctx.Err() == nil {
			_ = s.Orders(ctx, symbol+".P", func(o market.ForceOrder) { f.add(w, o) })
			select { // the connection ended: again, not at once
			case <-ctx.Done():
			case <-time.After(5 * time.Second):
			}
		}
	}()
	for {
		select {
		case <-ctx.Done():
			return
		case <-idle.C:
			f.mu.Lock()
			if s.Now().Sub(w.asked) > followFor {
				delete(f.by, symbol)
				w.stop()
			}
			f.mu.Unlock()
		}
	}
}

func (f *forced) add(w *follow, o market.ForceOrder) {
	f.mu.Lock()
	defer f.mu.Unlock()
	t := o.T / minute * minute
	n := len(w.rows)
	if n == 0 || w.rows[n-1].t < t {
		w.rows = append(w.rows, tally{t: t})
		if n++; n > minutesKept {
			w.rows, n = append([]tally(nil), w.rows[n-minutesKept:]...), minutesKept
		}
	}
	if o.Sell { // a long sold off
		w.rows[n-1].long += o.Price * o.Qty
	} else {
		w.rows[n-1].short += o.Price * o.Qty
	}
}

// Close ends following.
func (s *Source) Close() {
	s.forced.mu.Lock()
	defer s.forced.mu.Unlock()
	for name, w := range s.forced.by {
		w.stop()
		delete(s.forced.by, name)
	}
}
