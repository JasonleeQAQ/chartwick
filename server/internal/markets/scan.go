package markets

import (
	"context"
	"time"

	"chartwick/internal/provider"
)

// readyWait is how long a scan waits for newer prices.
const readyWait = 20 * time.Second

// Ready has old prices read again and waits a while for them.
func (s *Store) Ready(ctx context.Context) {
	s.look()
	s.wantDays()
	late := time.After(readyWait)
	for {
		s.mu.Lock()
		busy, step := s.busy, s.step
		s.mu.Unlock()
		if !busy {
			return
		}
		select {
		case <-step:
		case <-late:
			return
		case <-ctx.Done():
			return
		}
	}
}

// Largest are the n largest stocks, the largest first.
func (s *Store) Largest(n int) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.kept.Ranked[:min(n, len(s.kept.Ranked))]...)
}

// NameOf is the name of a stock of the table, "" for another symbol. The list
// of the ETFs is not read for it.
func (s *Store) NameOf(symbol string) string {
	if s.twin == nil && s.readList() != nil {
		return ""
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.listed[symbol].Name
}

// DayBars are the days kept of a stock, the one that runs with the price of
// now, each from its opening at 9:30 in New York as on a chart: a script asks
// which day of the week it is there. nil when they are not at hand, or do not
// fit to its price.
func (s *Store) DayBars(symbol string) []provider.Bar {
	d := s.days
	if d == nil {
		return nil
	}
	now := s.now()
	over := lastOver(now)
	d.mu.Lock()
	note, ok := d.notes[symbol]
	d.mu.Unlock()
	if !ok || !note.usable(now, over) {
		return nil
	}
	s.mu.Lock()
	q := s.kept.Quotes[symbol]
	s.mu.Unlock()
	kept, _, ok := d.withNow(symbol, note, q)
	if !ok {
		return nil
	}
	out := ofDay(kept.bars)
	for i, d := range kept.bars {
		out[i].T = time.Date(1970, 1, 1+int(d.Day), 9, 30, 0, 0, newYork).UnixMilli()
	}
	return out
}
