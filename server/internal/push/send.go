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
	if m.ending() {
		return
	}
	for _, d := range m.devices {
		if d.Over > 0 {
			continue
		}
		b := a
		if len(a.All) > 0 { // the one about the first alone may not even have gone out
			n := len(d.waiting)
			d.waiting = slices.DeleteFunc(slices.Clone(d.waiting), func(w Alert) bool { return w.ID == a.ID })
			b.unheard = a.Silent || len(d.waiting) < n
		}
		d.waiting = append(d.waiting, b)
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
			m.deliver(d, manyNote(list, lang), list...)
			continue
		}
		for _, a := range list {
			a.unheard = a.unheard || slices.Contains(d.lost, a.ID)
			m.deliver(d, alertNote(a, lang), a)
		}
	}
}

// maxLost is how many alerts a device remembers it has not heard of.
const maxLost = 100

// heard remembers whether the message about list arrived at d. Only the one
// goroutine that sends to d knows of it.
func (d *device) heard(ok bool, list []Alert) {
	if len(list) == 0 {
		return // of no alert, and may go out beside others
	}
	for _, a := range list {
		d.lost = slices.DeleteFunc(d.lost, func(id string) bool { return id == a.ID })
		if !ok {
			d.lost = append(d.lost, a.ID)
		}
	}
	d.lost = d.lost[max(0, len(d.lost)-maxLost):]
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

// deliver sends n, which is about list, to d, a few times if that may help.
func (m *Manager) deliver(d *device, n note, list ...Alert) {
	ok := false
	defer func() { d.heard(ok, list) }()
	for i, pause := range m.pauses {
		if i > 0 {
			select {
			case <-m.closing:
				return
			case <-time.After(pause):
			}
		}
		if !m.wanted(d) {
			return
		}
		res := m.once(m.ctx, d, n)
		ok = res.OK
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
	if i < 0 || res.Error == safehttp.ClassSilent {
		return // of a device that was not even asked there is nothing to say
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
