package alerts

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"maps"
	"os"
)

// figureFile holds the alerts on companies and how far they have got. Like
// that of the events it is one of its own: the version before does not know
// such alerts, and would write the others back without them.
type figureFile struct {
	Version int                 `json:"version"`
	Alerts  []Alert             `json:"alerts"`
	States  map[string]*figured `json:"states,omitempty"`
}

const (
	figuresName    = "alerts_figures.json"
	figuresVersion = 1
)

// apart is whether a has a file other than alertsName.
func (a *Alert) apart() bool { return a.event() != nil || a.company() != nil }

// figuresPart encodes the file with how far the alerts have got now. The
// caller holds m.mu, but need not for what is given back.
func (m *Manager) figuresPart() func([]Alert) ([]byte, error) {
	states := map[string]map[string]*figured{} // by alert and key
	for id, members := range m.members {
		for _, symbol := range members {
			key := stateKey(id, symbol)
			if st := m.figures[key]; st != nil {
				if states[id] == nil {
					states[id] = map[string]*figured{}
				}
				now := *st
				states[id][key] = &now
			}
		}
	}
	return func(list []Alert) ([]byte, error) {
		f := figureFile{Version: figuresVersion, Alerts: list, States: map[string]*figured{}}
		for _, a := range list {
			maps.Copy(f.States, states[a.ID])
		}
		return encode(f)
	}
}

// loadFigures reads the file. One that cannot be read is kept beside the new
// one: the other alerts do not need it.
func (m *Manager) loadFigures() error {
	raw, err := os.ReadFile(m.path(figuresName))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read %s: %w", figuresName, err)
	}
	m.figuresKept = true
	var f figureFile
	err = json.Unmarshal(raw, &f)
	if err == nil && f.Version > figuresVersion {
		err = fmt.Errorf("it is of version %d, newer than this server", f.Version)
	}
	if err == nil {
		if m.enterFigures(f) {
			return nil
		}
		err = errors.New("some of its alerts are not valid here")
	}
	name := figuresName + "." + m.now().UTC().Format("20060102-150405") + ".unread"
	log.Printf("alerts: not all of %s can be read, a copy is kept as %s: %v", figuresName, name, err)
	return backup(m.path(name), raw)
}

// enterFigures puts the alerts between the others, by when they were made, and
// says whether that went for all.
func (m *Manager) enterFigures(f figureFile) bool {
	all := true
	for i := range f.Alerts {
		a := &f.Alerts[i]
		o := a.company()
		if o == nil || a.ID == "" || checkFigure(o) != nil || checkCompany(&a.Conditions[0]) != nil ||
			a.Conditions[0].Right.Type == SrcValue && a.Conditions[0].Right.Value == nil {
			all = false
			continue
		}
		m.sortIn(a)
		m.figuresSaved = append(m.figuresSaved, a.clone())
	}
	for key, st := range f.States {
		if st != nil {
			m.figures[key] = st
		}
	}
	return all
}
