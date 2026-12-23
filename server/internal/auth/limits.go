package auth

import (
	"net"
	"net/netip"
	"strings"
	"time"
)

type failAttempt struct {
	id uint64
	at time.Time
}

func rateLimitKey(ip string) string {
	s := strings.TrimSpace(ip)
	if host, _, err := net.SplitHostPort(s); err == nil {
		s = host
	}
	addr, err := netip.ParseAddr(s)
	if err != nil {
		return s
	}
	addr = addr.Unmap()
	if addr.Is6() {
		return netip.PrefixFrom(addr, 64).Masked().String()
	}
	return addr.String()
}

func (m *Manager) checkIPRateLimitLocked(ipMap map[string][]failAttempt, key string) error {
	now := m.now()
	list := pruneAttempts(ipMap[key], now.Add(-m.ipWindow))
	if len(list) == 0 {
		delete(ipMap, key)
	} else {
		ipMap[key] = list
	}
	if len(list) >= m.ipMaxTries {
		return ErrRateLimited
	}
	return nil
}

func (m *Manager) recordAttemptLocked(ipMap map[string][]failAttempt, globList *[]failAttempt, key string) (attemptID uint64, ipCount, globCount int) {
	now := m.now()
	m.nextAttemptID++
	att := failAttempt{id: m.nextAttemptID, at: now}

	*globList = append(pruneAttempts(*globList, now.Add(-m.globWindow)), att)
	list := append(pruneAttempts(ipMap[key], now.Add(-m.ipWindow)), att)
	ipMap[key] = list

	// Bound memory if many distinct IPs hit us.
	if len(ipMap) > 4096 {
		cutoff := now.Add(-m.ipWindow)
		for k, v := range ipMap {
			if pv := pruneAttempts(v, cutoff); len(pv) == 0 {
				delete(ipMap, k)
			} else {
				ipMap[k] = pv
			}
		}
	}
	return att.id, len(list), len(*globList)
}

func (m *Manager) failureDelay(ipCount, globCount int) time.Duration {
	// Per-IP exponential delay: 250ms, 500ms, 1s, 2s, capped at 4s.
	shift := max(0, min(ipCount-1, 4))
	delay := (250 * time.Millisecond) << shift
	// Global failures add progressive delay (never a hard global lockout).
	if globCount > m.globMaxTries {
		excess := globCount - m.globMaxTries
		extra := time.Second + time.Duration(excess/5)*500*time.Millisecond
		if extra > 4*time.Second {
			extra = 4 * time.Second
		}
		delay += extra
	}
	if delay > 5*time.Second {
		delay = 5 * time.Second
	}
	return delay
}

func pruneAttempts(ts []failAttempt, cutoff time.Time) []failAttempt {
	keep := ts[:0]
	for _, t := range ts {
		if t.at.After(cutoff) {
			keep = append(keep, t)
		}
	}
	return keep
}

func removeAttempt(ts []failAttempt, id uint64) []failAttempt {
	keep := ts[:0]
	for _, t := range ts {
		if t.id != id {
			keep = append(keep, t)
		}
	}
	return keep
}
