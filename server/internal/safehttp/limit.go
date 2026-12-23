package safehttp

import (
	"sync"
	"time"
)

// limiter is a token bucket for all requests and one for each host.
type limiter struct {
	now              func() time.Time
	perHost, inTotal Rate

	mu    sync.Mutex
	total bucket
	hosts map[string]*bucket
}

// Rate is how many requests may go out at once and how many a minute after
// that.
type Rate struct {
	Burst     int
	PerMinute int
}

type bucket struct {
	tokens float64
	at     time.Time
}

const maxHosts = 1000

func newLimiter(perHost, inTotal Rate, now func() time.Time) *limiter {
	return &limiter{now: now, perHost: perHost, inTotal: inTotal, hosts: map[string]*bucket{}}
}

func (b *bucket) fill(r Rate, now time.Time) {
	if b.at.IsZero() {
		b.tokens = float64(r.Burst)
	} else if dt := now.Sub(b.at); dt > 0 {
		b.tokens = min(b.tokens+dt.Minutes()*float64(r.PerMinute), float64(r.Burst))
	}
	b.at = now
}

// take is whether a request to host may go out now.
func (l *limiter) take(host string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	b := l.hosts[host]
	if b == nil {
		if len(l.hosts) >= maxHosts {
			for h, old := range l.hosts {
				if old.fill(l.perHost, now); old.tokens >= float64(l.perHost.Burst) {
					delete(l.hosts, h)
				}
			}
			if len(l.hosts) >= maxHosts {
				return false
			}
		}
		b = &bucket{}
		l.hosts[host] = b
	}
	b.fill(l.perHost, now)
	l.total.fill(l.inTotal, now)
	if b.tokens < 1 || l.total.tokens < 1 {
		return false
	}
	b.tokens--
	l.total.tokens--
	return true
}
