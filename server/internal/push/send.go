package push

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"slices"
	"time"

	"chartwick/internal/safehttp"
)

const (
	// atOnce is how many alerts get a message each when they come together;
	// more are told of in one.
	atOnce = 3
	// keepFor is how long the push service holds a message for a device that
	// is off.
	keepFor = 12 * time.Hour
	unsent  = safehttp.ClassNetwork // nothing that a user could do about it
)

// pauses are waited before each try; the last one is given up.
var pauses = []time.Duration{0, 10 * time.Second, time.Minute}

// Tell sends a to all devices, in the background.
func (m *Manager) Tell(a Alert) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.ctx.Err() != nil {
		return
	}
	for _, d := range m.devices {
		if d.Over > 0 {
			continue
		}
		d.waiting = append(d.waiting, a)
		if !d.busy {
			d.busy = true
			m.wg.Go(func() { m.send(d) })
		}
	}
}

// send works off what waits for d. What comes while one message is on its way
// goes into the next, so that many alerts at once are few messages.
func (m *Manager) send(d *device) {
	for {
		m.mu.Lock()
		list, lang := d.waiting, d.Lang
		d.waiting = nil
		if len(list) == 0 || m.ctx.Err() != nil {
			d.busy = false
			m.mu.Unlock()
			return
		}
		m.mu.Unlock()
		if len(list) > atOnce {
			m.deliver(d, manyNote(list, lang))
			continue
		}
		for _, a := range list {
			m.deliver(d, alertNote(a, lang))
		}
	}
}

// Test sends an example to the device of session at once.
func (m *Manager) Test(ctx context.Context, session string) (safehttp.Result, error) {
	m.Check()
	m.mu.Lock()
	d := m.find(func(d *device) bool { return d.Session == session && d.Over == 0 })
	if d == nil {
		m.mu.Unlock()
		return safehttp.Result{}, ErrNotFound
	}
	n := plainNote("test", d.Lang, false)
	m.mu.Unlock()
	n.At, n.urgent = m.now().Unix(), true
	res := m.once(ctx, d, n)
	m.done(d, res)
	return res, nil
}

// deliver sends n to d, a few times if that may help.
func (m *Manager) deliver(d *device, n note) {
	for i, pause := range m.pauses {
		select {
		case <-m.ctx.Done():
			return
		case <-time.After(pause):
		}
		if !m.wanted(d) {
			return
		}
		res := m.once(m.ctx, d, n)
		if m.ctx.Err() != nil {
			return
		}
		if res.OK || !passing(res) || i == len(m.pauses)-1 {
			m.done(d, res)
			return
		}
	}
}

// wanted is whether d may still get messages: the user can have removed it or
// signed it out a moment ago.
func (m *Manager) wanted(d *device) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !slices.Contains(m.devices, d) {
		return false
	}
	if d.Over > 0 {
		return true // only the word that it is over is ever sent to it
	}
	_, ok := m.ends(d.Session)
	return ok
}

// passing is whether a failure may be over in a minute.
func passing(r safehttp.Result) bool {
	switch r.Error {
	case safehttp.ClassTimeout, safehttp.ClassDNS, safehttp.ClassConnect, safehttp.ClassNetwork, safehttp.ClassRateLimit:
		return true
	}
	return r.Status == http.StatusTooManyRequests || r.Status >= 500
}

// Gone is whether the push service says that there is no such browser any
// more.
func Gone(r safehttp.Result) bool {
	return r.Status == http.StatusNotFound || r.Status == http.StatusGone
}

func (m *Manager) once(ctx context.Context, d *device, n note) safehttp.Result {
	m.mu.Lock()
	sub := d.Subscription
	m.mu.Unlock()
	failed := safehttp.Result{Error: unsent}
	_, origin, err := serviceOf(sub.Endpoint)
	if err != nil {
		return failed
	}
	to, err := parseReceiver(sub.Key, sub.Secret)
	if err != nil {
		return failed
	}
	text, err := n.encode()
	if err != nil {
		return failed
	}
	body, err := seal(text, to)
	if err != nil {
		return failed
	}
	auth, err := m.signer.authorization(origin)
	if err != nil {
		return failed
	}
	urgency := "normal"
	if n.urgent {
		urgency = "high"
	}
	return m.client.Send(ctx, sub.Endpoint, http.Header{
		"Authorization":    {auth},
		"Content-Type":     {"application/octet-stream"},
		"Content-Encoding": {"aes128gcm"},
		"Ttl":              {fmt.Sprint(int(keepFor / time.Second))},
		"Urgency":          {urgency},
	}, body)
}

// done writes down what became of a message to d, and forgets a browser that
// is gone.
func (m *Manager) done(d *device, res safehttp.Result) {
	m.mu.Lock()
	defer m.mu.Unlock()
	i := slices.Index(m.devices, d)
	if i < 0 {
		return
	}
	now := m.now().Unix()
	service, _, _ := serviceOf(d.Endpoint)
	switch {
	case Gone(res):
		m.devices = slices.Delete(slices.Clone(m.devices), i, i+1)
		log.Printf("push: %s does not know a device any more, removed", service)
	case res.OK:
		if d.Error == "" && now-d.SentAt < 60 {
			d.SentAt = now
			return // not a write for each of many
		}
		d.SentAt, d.FailedAt, d.Error, d.Code = now, 0, "", 0
	default:
		d.FailedAt, d.Error, d.Code = now, res.Error, res.Status
		log.Printf("push: message to %s failed: %s %d", service, res.Error, res.Status)
	}
	m.saveOrLog()
}
