package alerts

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	quietName    = "alerts_quiet.json"
	maxSpans     = 20
	maxLoud      = 31 * 24 * 3600 // seconds "loud until" may be away
	newYork      = "America/New_York"
	PushSilent   = "silent"
	PushNone     = "none"
	quietAhead   = 9 // days looked ahead for the next change: a week, whatever the zone
	quietVersion = 1
)

// Quiet is when alerts may make noise. One that fires at another time is
// logged, and pushed silently or not at all; its webhook goes out unless
// HoldWebhooks. An alert with Notify.Loud does not care.
type Quiet struct {
	On           bool   `json:"on"`
	Loud         []Span `json:"loud"` // when they may
	Push         string `json:"push"` // at other times: PushSilent, PushNone
	HoldWebhooks bool   `json:"holdWebhooks,omitempty"`
	// LoudUntil ends an exception: until then all is loud. Unix seconds.
	LoudUntil int64 `json:"loudUntil,omitempty"`
}

// Span is a time of the day on some days of the week, by the clocks of Zone:
// the hours of New York move by one in Singapore when its summer time begins.
type Span struct {
	Days []int  `json:"days"` // on which it begins, 0 for Sunday
	From string `json:"from"` // "09:30"
	To   string `json:"to"`   // on the next day when it is not after From
	Zone string `json:"zone"` // an IANA name
}

// QuietNow is what there is to show.
type QuietNow struct {
	Quiet
	Now    int64 `json:"now"`   // of the clock that decides
	Hushed bool  `json:"quiet"` // it is quiet now
	// Until is when that changes, 0 for never.
	Until int64 `json:"until,omitempty"`
}

// defaultQuiet is off; its hours are those of the US exchanges.
func defaultQuiet() Quiet {
	return Quiet{Push: PushSilent, Loud: []Span{{Days: []int{1, 2, 3, 4, 5}, From: "09:30", To: "16:00", Zone: newYork}}}
}

var clockRe = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)

// check puts q in order.
func (q *Quiet) check() error {
	if len(q.Loud) > maxSpans {
		return bad("more than %d times", maxSpans)
	}
	loud := make([]Span, 0, len(q.Loud))
	for _, s := range q.Loud {
		s.Days = slices.Clone(s.Days)
		slices.Sort(s.Days)
		s.Days = slices.Compact(s.Days)
		if len(s.Days) == 0 || s.Days[0] < 0 || s.Days[len(s.Days)-1] > 6 {
			return bad("days are from 0 to 6, one at least")
		}
		if !clockRe.MatchString(s.From) || !clockRe.MatchString(s.To) {
			return bad("a time of the day is like 09:30")
		}
		if _, err := zoneOf(s.Zone); err != nil {
			return err
		}
		loud = append(loud, s)
	}
	q.Loud = loud
	switch q.Push {
	case "":
		q.Push = PushSilent
	case PushSilent, PushNone:
	default:
		return bad("push is %q or %q", PushSilent, PushNone)
	}
	return nil
}

// zones keeps those that were asked for, by name: reading one is reading a file,
// and it is asked for while prices wait.
var zones sync.Map

func zoneOf(name string) (*time.Location, error) {
	if loc, ok := zones.Load(name); ok {
		return loc.(*time.Location), nil
	}
	// "" and "Local" would be the zone of the server.
	if name == "" || strings.EqualFold(name, "local") || len(name) > 64 {
		return nil, bad("unknown time zone")
	}
	loc, err := time.LoadLocation(name)
	if err != nil {
		return nil, bad("unknown time zone")
	}
	zones.Store(name, loc)
	return loc, nil
}

func minutes(clock string) (hour, minute int) {
	_, _ = fmt.Sscanf(clock, "%d:%d", &hour, &minute)
	return hour, minute
}

type stretch struct{ from, to int64 }

// at is whether it is quiet at now, and when that changes, 0 for never.
func (q *Quiet) at(now time.Time) (quiet bool, until int64) {
	if !q.On {
		return false, 0
	}
	t := now.Unix()
	var loud []stretch
	add := func(s stretch) {
		if s.to > t && s.from < s.to {
			loud = append(loud, s)
		}
	}
	add(stretch{t, q.LoudUntil})
	for _, s := range q.Loud {
		zone, err := zoneOf(s.Zone)
		if err != nil {
			continue // checked when it was set
		}
		h1, m1 := minutes(s.From)
		h2, m2 := minutes(s.To)
		next := 0
		if s.To <= s.From {
			next = 1
		}
		y, mon, d := now.In(zone).Date()
		// The one that began yesterday may still last. Days are counted by
		// the calendar: one with a change of the clocks is not 24 hours.
		for i := -1; i <= quietAhead; i++ {
			if slices.Contains(s.Days, int(time.Date(y, mon, d+i, 12, 0, 0, 0, zone).Weekday())) {
				add(stretch{time.Date(y, mon, d+i, h1, m1, 0, 0, zone).Unix(), time.Date(y, mon, d+i+next, h2, m2, 0, 0, zone).Unix()})
			}
		}
	}
	if len(loud) == 0 {
		return true, 0
	}
	slices.SortFunc(loud, func(a, b stretch) int { return cmp.Compare(a.from, b.from) })
	if loud[0].from > t {
		return true, loud[0].from
	}
	end := t
	for _, s := range loud {
		if s.from > end {
			break
		}
		end = max(end, s.to)
	}
	if end > t+(quietAhead-1)*24*3600 && end != q.LoudUntil {
		return false, 0 // one follows the other the whole week
	}
	return false, end
}

// QuietNow is the times set and whether it is quiet.
func (m *Manager) QuietNow() QuietNow {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.quietNow()
}

func (m *Manager) quietNow() QuietNow {
	now := m.now()
	out := QuietNow{Quiet: m.quiet, Now: now.Unix()}
	out.Loud = slices.Clone(m.quiet.Loud)
	if out.LoudUntil <= out.Now {
		out.LoudUntil = 0
	}
	out.Hushed, out.Until = m.quiet.at(now)
	return out
}

// SetQuiet replaces the times. An exception that lasts goes on.
func (m *Manager) SetQuiet(q Quiet) (QuietNow, error) {
	if err := q.check(); err != nil {
		return QuietNow{}, err
	}
	return m.changeQuiet(func(old Quiet) Quiet {
		q.LoudUntil = old.LoudUntil
		return q
	})
}

// LoudUntil makes all alerts loud until then, Unix seconds; 0 ends that.
func (m *Manager) LoudUntil(until int64) (QuietNow, error) {
	if now := m.now().Unix(); until != 0 && (until <= now || until > now+maxLoud) {
		return QuietNow{}, bad("until must be within the next %d days", maxLoud/86400)
	}
	return m.changeQuiet(func(q Quiet) Quiet {
		q.LoudUntil = until
		return q
	})
}

type quietFile struct {
	Version int `json:"version"`
	Quiet
}

func (m *Manager) changeQuiet(change func(Quiet) Quiet) (QuietNow, error) {
	m.ioMu.Lock()
	defer m.ioMu.Unlock()
	m.mu.Lock()
	next := change(m.quiet) // only changed while ioMu is held
	m.mu.Unlock()
	b, err := encode(quietFile{quietVersion, next})
	if err != nil {
		return QuietNow{}, err
	}
	if err := m.writeFile(m.path(quietName), b); err != nil {
		return QuietNow{}, err
	}
	m.mu.Lock()
	m.quiet = next
	now := m.quietNow()
	m.wasQuiet = now.Hushed
	m.mu.Unlock()
	m.changed()
	return now, nil
}

// loadQuiet reads the times. A file that cannot be read must not silence
// anything, nor keep the server from starting.
func (m *Manager) loadQuiet() {
	m.quiet = defaultQuiet()
	_ = m.quiet.check() // has its zone read
	raw, err := os.ReadFile(m.path(quietName))
	if errors.Is(err, fs.ErrNotExist) {
		return
	}
	var f quietFile
	if err == nil {
		if err = json.Unmarshal(raw, &f); err == nil {
			err = f.check()
		}
	}
	if err != nil {
		log.Printf("alerts: %s cannot be read, alerts are loud at all times: %v", quietName, err)
		return
	}
	m.quiet = f.Quiet
	m.wasQuiet, _ = m.quiet.at(m.now())
}

// quietTurned is whether it has become quiet or loud since it was last asked.
// The caller holds m.mu.
func (m *Manager) quietTurned() bool {
	quiet, _ := m.quiet.at(m.now())
	turned := quiet != m.wasQuiet
	m.wasQuiet = quiet
	return turned
}

// hush takes the noise out of what n asks for if it is quiet now, and says
// whether it did. The caller holds m.mu.
func (m *Manager) hush(n Notify, now time.Time) (Notify, bool) {
	if quiet, _ := m.quiet.at(now); !quiet || n.Loud {
		return n, false
	}
	n.Popup, n.Sound = false, nil
	if m.quiet.Push == PushNone {
		n.Push, n.Email = false, false
	}
	if m.quiet.HoldWebhooks {
		n.Webhook = nil
	}
	return n, true
}

// SavedQuiet is the times for a backup, nil when none were ever set.
func (m *Manager) SavedQuiet() *Quiet {
	m.mu.Lock()
	defer m.mu.Unlock()
	q := m.quiet
	q.LoudUntil = 0
	if d := defaultQuiet(); q.same(d) {
		return nil
	}
	q.Loud = slices.Clone(q.Loud)
	return &q
}

func (q Quiet) same(o Quiet) bool {
	return q.On == o.On && q.Push == o.Push && q.HoldWebhooks == o.HoldWebhooks &&
		slices.EqualFunc(q.Loud, o.Loud, func(a, b Span) bool {
			return a.From == b.From && a.To == b.To && a.Zone == b.Zone && slices.Equal(a.Days, b.Days)
		})
}

// PutBackQuiet sets the times of a backup.
func (m *Manager) PutBackQuiet(q Quiet) error {
	_, err := m.SetQuiet(q)
	return err
}

// CheckQuiet is whether q could be put back, and what that would do.
func (m *Manager) CheckQuiet(q Quiet) (SavedState, error) {
	if err := q.check(); err != nil {
		return SavedChanged, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if q.same(m.quiet) {
		return SavedSame, nil
	}
	return SavedChanged, nil
}
