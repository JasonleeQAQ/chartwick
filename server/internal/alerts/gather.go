package alerts

import (
	"sync"
	"time"
)

// An alert on a watchlist can fire for many of its symbols at once. The first
// is told of on a phone at once, the others together in one message that takes
// its place; by e-mail all of them are one letter. Each is in the log by itself,
// and each has its webhook, as programs want them.

const (
	gatherFor  = 2 * time.Second  // after each, for another one
	gatherMost = 10 * time.Second // from the first one on
)

type gatherer struct {
	mu      sync.Mutex
	bundles map[string]*bundle // by the id of the alert
	pause   time.Duration      // gatherFor, but in tests
}

type bundle struct {
	push, mail []LogEntry
	began      time.Time
	timer      *time.Timer
}

// sendOut sends what fired to where a page is not needed.
func (m *Manager) sendOut(f firing) {
	e := f.entry
	push, mail := m.push != nil && e.Notify.Push, e.Email != nil
	if !push && !mail {
		return
	}
	if f.alert.Watchlist == "" {
		if push {
			m.push([]LogEntry{e})
		}
		if mail {
			m.mailAll([]LogEntry{e})
		}
		return
	}
	g := &m.gather
	g.mu.Lock()
	b := g.bundles[e.AlertID]
	switch {
	case b == nil:
		b = &bundle{began: time.Now()}
		if g.bundles == nil {
			g.bundles = map[string]*bundle{}
		}
		g.bundles[e.AlertID] = b
		b.timer = time.AfterFunc(g.pause, func() { m.sendBundle(e.AlertID, b) })
	case time.Since(b.began)+g.pause < gatherMost:
		b.timer.Reset(g.pause)
	}
	if mail {
		b.mail = append(b.mail, e)
	}
	first := push && len(b.push) == 0
	if push {
		b.push = append(b.push, e)
	}
	g.mu.Unlock()
	if first {
		m.push([]LogEntry{e})
	}
}

// sendBundle sends what b has gathered, once.
func (m *Manager) sendBundle(id string, b *bundle) {
	g := &m.gather
	g.mu.Lock()
	if g.bundles[id] != b {
		g.mu.Unlock()
		return
	}
	delete(g.bundles, id)
	b.timer.Stop()
	g.mu.Unlock()
	if len(b.push) > 1 {
		m.push(b.push)
	}
	if len(b.mail) > 0 {
		m.mailAll(b.mail)
	}
}

// TellGathered sends at once what waits for more to come, before the program
// ends.
func (m *Manager) TellGathered() {
	m.gather.mu.Lock()
	all := make(map[string]*bundle, len(m.gather.bundles))
	for id, b := range m.gather.bundles {
		all[id] = b
	}
	m.gather.mu.Unlock()
	for id, b := range all {
		m.sendBundle(id, b)
	}
}

// mailAll sends one letter about list and writes down for each what became of it.
func (m *Manager) mailAll(list []LogEntry) {
	m.email(list, func(r WebhookResult) {
		for _, e := range list {
			m.sent(e.ID, func(e *LogEntry) { e.Email = &r })
		}
	})
}
