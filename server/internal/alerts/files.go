package alerts

import (
	"cmp"
	"errors"
	"fmt"
	"log"
	"maps"
	"reflect"
	"slices"
)

// Alerts are in three files: those the version before knows in alertsName,
// those on events and those on companies apart. An edit may take one from a
// file to another, and the program may stop between two writes, so the file it
// goes to is written first. Should it stop there, the alert is in two of them,
// and the older one counts: the edit was not finished, and nobody was told it
// was (see sortIn).

// alertFile is one of them, as it is to be written.
type alertFile struct {
	name string
	list []Alert // that belong into it now
	// Of the Manager, guarded by ioMu: the alerts in the file on disk, and
	// whether there is such a file.
	disk  *[]Alert
	there *bool
	dirty *bool // guarded by mu: it is to be written though its alerts are the same

	write  bool
	eased  bool // written with some that are yet to leave
	broken bool // cannot be encoded
	encode func([]Alert) ([]byte, error)
}

// alertFiles are the three files, of which those are to be written whose alerts
// are not as on disk; with dirtyToo also those that are dirty. The caller holds
// ioMu and mu, but needs only ioMu to write them.
func (m *Manager) alertFiles(dirtyToo bool) []*alertFile {
	files := []*alertFile{
		{name: alertsName, disk: &m.alertsSaved, there: &m.alertsKept, dirty: &m.dirtyAlerts, encode: func(list []Alert) ([]byte, error) {
			return encode(alertsFile{Version: fileVersion, Alerts: forFile(list)})
		}},
		{name: eventsName, disk: &m.eventsSaved, there: &m.eventsKept, dirty: &m.dirtyEvents},
		{name: figuresName, disk: &m.figuresSaved, there: &m.figuresKept, dirty: &m.dirtyFigures},
	}
	for _, a := range m.alerts {
		f := files[0]
		switch {
		case a.event() != nil:
			f = files[1]
		case a.company() != nil:
			f = files[2]
		}
		f.list = append(f.list, a.clone())
	}
	for _, f := range files {
		// What it holds beside the alerts is no reason for a first one.
		f.write = !same(f.list, *f.disk) || f.name == alertsName && !*f.there ||
			dirtyToo && *f.dirty && *f.there && f.name != alertsName
	}
	if files[1].write {
		files[1].encode = m.eventsPart()
	}
	if files[2].write {
		files[2].encode = m.figuresPart()
	}
	return files
}

func same(a, b []Alert) bool {
	return len(a) == len(b) && (len(a) == 0 || reflect.DeepEqual(a, b))
}

// leaving are the alerts on disk in f that belong into another file and are
// not there yet as they are now: what an edit that failed left of one there is
// not the alert.
func (f *alertFile) leaving(files []*alertFile) []Alert {
	var out []Alert
	for _, a := range *f.disk {
		for _, to := range files {
			i := slices.IndexFunc(to.list, func(b Alert) bool { return b.ID == a.ID })
			if to == f || i < 0 {
				continue
			}
			if !slices.ContainsFunc(*to.disk, func(b Alert) bool { return b.ID == a.ID && reflect.DeepEqual(b, to.list[i]) }) {
				out = append(out, a)
			}
		}
	}
	return out
}

// writeAlertFiles writes the files that are to be, in their order but for
// this: one that loses an alert to another goes after that. When two wait for
// each other one is written twice, at first with those that leave it. The
// first write that fails ends it. The caller holds ioMu.
func (m *Manager) writeAlertFiles(files []*alertFile) error {
	var broken error
	for {
		var next *alertFile
		var extra []Alert
		for _, f := range files {
			if !f.write {
				continue
			}
			left := f.leaving(files)
			if len(left) == 0 {
				next, extra = f, nil
				break
			}
			if next == nil && !f.eased {
				next, extra = f, left
			}
		}
		if next == nil {
			return broken
		}
		list := slices.Concat(next.list, extra)
		if list == nil {
			list = []Alert{}
		}
		if len(extra) > 0 { // should they stay, then in their places
			slices.SortStableFunc(list, func(a, b Alert) int { return cmp.Compare(a.CreatedAt, b.CreatedAt) })
		}
		data, err := next.encode(list)
		if err != nil { // the others can do without it
			broken = errors.Join(broken, fmt.Errorf("encode %s: %w", next.name, err))
			next.write, next.broken = false, true
			continue
		}
		if err := m.writeFile(m.path(next.name), data); err != nil {
			return errors.Join(broken, fmt.Errorf("write %s: %w", next.name, err))
		}
		*next.disk, *next.there = list, true
		next.eased = true
		next.write = len(extra) > 0
	}
}

// allDirty has all files of alerts compared with what is on disk, and written
// where they differ. The caller holds mu.
func (m *Manager) allDirty() {
	m.dirtyAlerts, m.dirtyEvents, m.dirtyFigures = true, true, true
}

// writeAlerts writes the files whose alerts changed. The caller holds ioMu and
// mu, or is alone.
func (m *Manager) writeAlerts() error { return m.writeAlertFiles(m.alertFiles(false)) }

// sortIn puts an alert of one of the files apart between the others, by when it
// was made. An id that is there already is of an edit that stopped between two
// files; false when the one that is there counts.
func (m *Manager) sortIn(a *Alert) bool {
	a.setLegacy()
	if i := m.index(a.ID); i >= 0 {
		m.allDirty() // one of the files is to lose it
		log.Printf("alerts: %s was in two files, the older one is kept", a.ID)
		if m.alerts[i].UpdatedAt <= a.UpdatedAt {
			return false
		}
		m.alerts = slices.Delete(m.alerts, i, i+1)
	}
	at := slices.IndexFunc(m.alerts, func(b *Alert) bool { return b.CreatedAt > a.CreatedAt })
	if at < 0 {
		at = len(m.alerts)
	}
	m.alerts = slices.Insert(m.alerts, at, a)
	return true
}

// clones are the alerts of a file as they are compared later.
func clones(list []*Alert) []Alert {
	out := make([]Alert, 0, len(list))
	for _, a := range list {
		out = append(out, a.clone())
	}
	return out
}

// judged is how far judging has got, to be put back when an edit fails.
type judged struct {
	states  map[string]*runState
	figures map[string]*figured
}

func (m *Manager) judged() judged { return judged{maps.Clone(m.states), maps.Clone(m.figures)} }
