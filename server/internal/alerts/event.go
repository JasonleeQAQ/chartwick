package alerts

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"maps"
	"math"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"chartwick/internal/happening"
)

// An alert on events waits for something that is told, not for a price: a
// story, the day of a company's report, its results, a filing. Config.Events
// knows what there is; here is which of it an alert has been told of.

type (
	// Event is what an Operand of the type "event" waits for.
	Event = happening.Event
	// Happening is one thing that was told.
	Happening = happening.Happening
)

const (
	maxWords     = 300
	maxForms     = 20
	maxEventDays = 30
	eventsEvery  = 15 // seconds between two looks
	eventsAtOnce = 5  // entries one look may write for an alert
	rememberFor  = 120 * 24 * 3600
	// A story older than two days is not told of anyway.
	rememberStory = 4 * 24 * 3600
	maxRemembered = 6000 // for an alert
)

var formRe = regexp.MustCompile(`^[A-Z0-9][A-Z0-9 /-]{0,15}$`)

// remembered is what an alert was told of.
type remembered struct {
	Based map[string]bool  `json:"based,omitempty"` // symbols whose old events are in Keys
	Since map[string]int64 `json:"since,omitempty"` // when a symbol was first looked after
	Keys  map[string]int64 `json:"keys,omitempty"`  // when each was noted, Unix seconds; of a name, the time of the last that had it
	Armed int64            `json:"armed"`           // ArmedAt of the alert it belongs to
}

func (r *remembered) fill() {
	if r.Based == nil {
		r.Based = map[string]bool{}
	}
	if r.Since == nil {
		r.Since = map[string]int64{}
	}
	if r.Keys == nil {
		r.Keys = map[string]int64{}
	}
}

// knows is whether h was told of already, be it by another paper.
func (r *remembered) knows(h Happening) bool {
	return slices.ContainsFunc(h.Keys, func(k string) bool { _, ok := r.Keys[k]; return ok }) ||
		slices.ContainsFunc(h.Names, func(k string) bool { at, ok := r.Keys[k]; return ok && h.At < at+happening.Again })
}

// note says whether anything of h is new to r.
func (r *remembered) note(h Happening, now int64) (anew bool) {
	for _, k := range h.Keys {
		// What is still told of is noted anew, so that it is not forgotten first.
		if at, ok := r.Keys[k]; !ok || now-at > 24*3600 {
			r.Keys[k], anew = now, true
		}
	}
	for _, k := range h.Names {
		if at, ok := r.Keys[k]; !ok || h.At > at {
			r.Keys[k], anew = h.At, true
		}
	}
	return anew
}

// event is what a waits for, nil for an alert on something else.
func (a *Alert) event() *Event {
	if len(a.Conditions) != 1 || a.Conditions[0].Left.Type != SrcEvent {
		return nil
	}
	return a.Conditions[0].Left.Event
}

func checkEvent(o *Operand) error {
	e := o.Event
	if e == nil {
		return bad("the event is missing")
	}
	clean := Event{Kind: e.Kind}
	switch e.Kind {
	case happening.Story:
		clean.Words, clean.Not, clean.Lang, clean.Flow = oneLine(e.Words), oneLine(e.Not), e.Lang, e.Flow
		if len(clean.Words) > maxWords || len(clean.Not) > maxWords {
			return bad("the words are longer than %d characters", maxWords)
		}
		if e.Lang != "" && e.Lang != "en" && e.Lang != "zh" {
			return bad("unknown language %q", e.Lang)
		}
		if e.Flow != "" && !docIDRe.MatchString(e.Flow) {
			return bad("invalid news flow")
		}
	case happening.Earnings:
		if e.Days < 0 || e.Days > maxEventDays {
			return bad("days must be from 0 to %d", maxEventDays)
		}
		clean.Days = e.Days
	case happening.Results:
	case happening.Enters, happening.Leaves:
		if clean.Flow = e.Flow; !docIDRe.MatchString(e.Flow) {
			return bad("invalid screen")
		}
	case happening.Filing:
		if len(e.Forms) > maxForms {
			return bad("too many forms")
		}
		for _, f := range e.Forms {
			if f = strings.ToUpper(strings.TrimSpace(f)); !formRe.MatchString(f) {
				return bad("invalid form %q", f)
			} else if !slices.Contains(clean.Forms, f) {
				clean.Forms = append(clean.Forms, f)
			}
		}
	default:
		return bad("unknown event %q", e.Kind)
	}
	o.Event = &clean
	return nil
}

// setEvent has an alert on events say only what means something for one.
func (a *Alert) setEvent() {
	a.TF, a.Session, a.Adj = "", "", ""
	if a.Trigger != TriggerOnce {
		a.Trigger = TriggerEvery
	}
}

// eventClock looks every few seconds; what is asked of a source and how often
// is Config.Events' to say.
func (m *Manager) eventClock() {
	defer m.wg.Done()
	t := time.NewTicker(eventsEvery * time.Second)
	defer t.Stop()
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-m.lookNow:
			m.LookForEvents()
		case <-t.C:
			m.LookForEvents()
		}
	}
}

// LookForEvents tells of what has happened since the last look.
func (m *Manager) LookForEvents() {
	if m.events == nil {
		return
	}
	m.lookMu.Lock()
	defer m.lookMu.Unlock()
	type question struct {
		alert Alert
		watch happening.Watch
	}
	var list []question
	now := m.now().Unix()
	m.mu.Lock()
	for id := range m.heard {
		if m.index(id) < 0 {
			delete(m.heard, id)
			delete(m.eventProblems, id)
		}
	}
	for _, a := range m.alerts {
		if e := a.event(); e != nil && a.on(now) && (e.Flow != "" || len(m.members[a.ID]) > 0) {
			list = append(list, question{a.clone(), happening.Watch{Event: *e, Symbols: slices.Clone(m.members[a.ID])}})
		}
	}
	m.mu.Unlock()
	var watches []happening.Watch
	for _, q := range list {
		watches = append(watches, q.watch)
	}
	var fits []bool
	if m.room != nil {
		fits = m.room(watches, true)
	}
	for i, q := range list {
		if m.ctx.Err() != nil {
			return
		}
		if fits != nil && !fits[i] {
			m.tell(&q.alert, happening.Found{Problem: &happening.Problem{Code: happening.NoRoom, Message: "nothing is asked for this alert: the ones before it on news and filings are about as many symbols as may be asked for", Zh: "这个提醒没有在查询：前面的新闻和公告提醒已经用满了可查询的品种数"}})
			continue
		}
		m.tell(&q.alert, m.events(m.ctx, q.watch))
	}
}

// hasRoom is whether what a waits for can be asked for beside what the others
// wait for. An alert that is only switched on again, or read from a backup, is
// not refused: the list says it of that one.
func (m *Manager) hasRoom(a *Alert) error {
	now := m.now().Unix()
	if m.room == nil || a.event() == nil || !a.on(now) {
		return nil
	}
	var list []happening.Watch
	m.mu.Lock()
	for _, b := range m.alerts {
		if e := b.event(); e != nil && b.ID != a.ID && b.on(now) {
			list = append(list, happening.Watch{Event: *e, Symbols: slices.Clone(m.members[b.ID])})
		}
	}
	symbols, _ := m.symbolsOf(a)
	m.mu.Unlock()
	if a.event().Flow != "" {
		symbols = nil
	}
	if fits := m.room(append(list, happening.Watch{Event: *a.event(), Symbols: symbols}), false); !fits[len(list)] {
		return ErrNoRoom
	}
	return nil
}

// fresh is what of found a has not been told of, the oldest first; all of it
// is noted. The caller holds m.mu.
func (m *Manager) fresh(a *Alert, found happening.Found) []Happening {
	now := m.now().Unix()
	mem, since := m.heard[a.ID], now
	if mem == nil || mem.Armed != a.ArmedAt {
		mem = &remembered{Armed: a.ArmedAt}
		mem.fill()
		m.heard[a.ID] = mem
		m.dirtyEvents = true
		since = a.ArmedAt
	}
	// One that comes into the list later does not bring its old stories.
	for _, s := range m.members[a.ID] {
		if _, ok := mem.Since[s]; !ok {
			mem.Since[s] = since
			m.dirtyEvents = true
		}
	}
	list := slices.Clone(found.List)
	slices.SortStableFunc(list, func(x, y Happening) int { return cmp.Compare(x.At, y.At) })
	var out []Happening
	for _, h := range list {
		known := mem.knows(h)
		m.dirtyEvents = mem.note(h, now) || m.dirtyEvents
		if !known && (h.Fresh && h.At > max(a.ArmedAt, mem.Since[h.Symbol]) || !h.Fresh && mem.Based[h.Symbol]) {
			out = append(out, h)
		}
	}
	for _, s := range found.Known {
		if !mem.Based[s] {
			mem.Based[s] = true
			m.dirtyEvents = true
		}
	}
	most := int64(rememberFor)
	if e := a.event(); e != nil && e.Kind == happening.Story {
		most = rememberStory
	}
	for k, at := range mem.Keys {
		if now-at > most {
			delete(mem.Keys, k)
		}
	}
	if n := len(mem.Keys) - maxRemembered; n > 0 {
		var ages []int64
		for _, at := range mem.Keys {
			ages = append(ages, at)
		}
		slices.Sort(ages)
		for k, at := range mem.Keys {
			if at < ages[n] {
				delete(mem.Keys, k)
			}
		}
	}
	return out
}

func (m *Manager) tell(asked *Alert, found happening.Found) {
	bar := m.noPrice()
	if found.Problem == nil && asked.Symbol != "" && len(found.List) > 0 {
		m.mu.Lock()
		one := slices.ContainsFunc(found.List, func(h Happening) bool {
			mem := m.heard[asked.ID]
			return mem == nil || !mem.knows(h)
		})
		m.mu.Unlock()
		if one { // something may be told: with the price of now
			bar = m.priceNow(asked)
		}
	}
	m.mu.Lock()
	i, now := m.index(asked.ID), m.now()
	if i < 0 || !m.alerts[i].on(now.Unix()) || m.alerts[i].ArmedAt != asked.ArmedAt || m.ctx.Err() != nil {
		m.mu.Unlock()
		return // it was changed meanwhile
	}
	a := m.alerts[i]
	if p := found.Problem; p != nil {
		m.eventProblems[a.ID] = &Problem{Code: p.Code, Message: p.Message, Zh: p.Zh}
	} else {
		delete(m.eventProblems, a.ID)
	}
	list := m.fresh(a, found)
	if a.Trigger == TriggerEvery && a.CooldownSec > 0 && len(list) > 0 {
		if now.Unix()-a.LastTriggeredAt < int64(a.CooldownSec) {
			list = nil
		} else {
			list = list[len(list)-1:]
		}
	}
	more := 0
	if a.Trigger == TriggerOnce && len(list) > 1 {
		list = list[len(list)-1:]
	} else if more = len(list) - eventsAtOnce; more > 0 {
		list = list[more:]
	}
	var fired []firing
	for n := range list {
		h := &list[n]
		if n == 0 && more > 0 {
			h.Text += " (and " + strconv.Itoa(more) + " more)"
		}
		r := &runner{a: a, symbol: h.Symbol, conds: []condPlan{{op: OpHappens, left: &source{Operand: &a.Conditions[0].Left}}}}
		if a.Trigger == TriggerOnce {
			a.Enabled, a.Stopped = false, StatusTriggered
		}
		fired = append(fired, m.fire(r, hit{bar: bar, value: math.NaN(), level: math.NaN(), at: -1, event: h}, now))
	}
	if len(fired) == 0 {
		dirty := m.dirtyEvents
		m.mu.Unlock()
		if dirty {
			m.saveSoon()
		}
		return
	}
	m.finish(fired)
}

// eventFile holds the alerts on events and what they were told of. It is one
// of its own: the version before knows nothing of them, and would write the
// others back without what it does not know.
type eventFile struct {
	Version int                    `json:"version"`
	Alerts  []Alert                `json:"alerts"`
	Told    map[string]*remembered `json:"told,omitempty"`
}

const (
	eventsName    = "alerts_events.json"
	eventsVersion = 1
)

// eventsPart encodes the events file with what alerts were told of up to now.
// The caller holds m.mu, but need not for what is given back.
func (m *Manager) eventsPart() func([]Alert) ([]byte, error) {
	told := map[string]*remembered{}
	for id, mem := range m.heard {
		told[id] = &remembered{Based: maps.Clone(mem.Based), Since: maps.Clone(mem.Since), Keys: maps.Clone(mem.Keys), Armed: mem.Armed}
	}
	return func(list []Alert) ([]byte, error) {
		f := eventFile{Version: eventsVersion, Alerts: list, Told: map[string]*remembered{}}
		for _, a := range list {
			if mem := told[a.ID]; mem != nil {
				f.Told[a.ID] = mem
			}
		}
		return encode(f)
	}
}

// loadEvents reads the events file. One that cannot be read is kept beside
// the new one: the other alerts do not need it.
func (m *Manager) loadEvents() error {
	raw, err := os.ReadFile(m.path(eventsName))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read %s: %w", eventsName, err)
	}
	m.eventsKept = true
	var f eventFile
	err = json.Unmarshal(raw, &f)
	if err == nil && f.Version > eventsVersion {
		err = fmt.Errorf("it is of version %d, newer than this server", f.Version)
	}
	if err == nil && m.enterEvents(f) {
		return nil
	}
	name := eventsName + "." + m.now().UTC().Format("20060102-150405") + ".unread"
	log.Printf("alerts: not all of %s can be read, a copy is kept as %s: %v", eventsName, name, err)
	return backup(m.path(name), raw)
}

// enterEvents puts the alerts on events between the others, by when they were
// made, and says whether that went for all.
func (m *Manager) enterEvents(f eventFile) bool {
	all := true
	for i := range f.Alerts {
		a := &f.Alerts[i]
		if a.event() == nil || a.ID == "" {
			all = false
			continue
		}
		counts := m.sortIn(a)
		m.eventsSaved = append(m.eventsSaved, a.clone())
		if !counts {
			continue
		}
		if mem := f.Told[a.ID]; mem != nil {
			mem.fill()
			m.heard[a.ID] = mem
		}
	}
	return all
}

// lookSoon has the events looked for now, not at the next turn.
func (m *Manager) lookSoon() {
	select {
	case m.lookNow <- struct{}{}:
	default:
	}
}
