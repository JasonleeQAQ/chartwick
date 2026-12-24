package fixture

import (
	"maps"
	"time"
)

// At is the same market with the clock standing at now, no later than p's: what
// there was of it by then. What p has worked out of its days is used again.
func (p *Provider) At(now time.Time) *Provider {
	q := New(now, 0)
	q.ShortDays = p.ShortDays
	p.mu.Lock()
	defer p.mu.Unlock()
	q.series = maps.Clone(p.series)
	return q
}
