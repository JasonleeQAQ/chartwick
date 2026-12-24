package alerts

import (
	"encoding/json"
	"slices"
)

// FollowDrawings brings the alerts on drawings of a document up to date with
// it; data is nil when it was deleted. Saves may be worked off in another order
// than they were made: a revision before one that was seen counts for nothing
// (0 where it is not known), nor does a drawing older than the one an alert has,
// unless anew: then the document was put back to what it was on purpose.
func (m *Manager) FollowDrawings(docID string, rev int64, data json.RawMessage, anew bool) {
	var found map[string]docDrawing
	var gone map[string]int64
	if data != nil {
		var err error
		if found, gone, err = drawingsIn(data); err != nil {
			return
		}
	}
	m.ioMu.Lock()
	defer m.ioMu.Unlock()
	if rev > 0 {
		if rev < m.docRevs[docID] {
			return
		}
		m.docRevs[docID] = rev
	}
	m.mu.Lock()
	next, at := map[string]*Alert{}, m.now().Unix()
	for _, a := range m.alerts {
		c := a.clone()
		changed := false
		for i := range c.Conditions {
			for _, o := range c.Conditions[i].operands() {
				d := o.Drawing
				if d == nil || d.DocID != docID || d.ID == "" {
					continue
				}
				now, ok := found[d.ID]
				switch {
				case !anew && ok && modOf(now.Mod) > 0 && modOf(now.Mod) < d.Mod, !anew && !ok && data != nil && gone[d.ID] < d.Mod:
					// The document is of before the alert's version, or knows
					// nothing of the drawing yet.
				case ok:
					changed = d.follow(now, at) || changed
				case !d.Gone:
					d.Gone, changed = true, true
				}
			}
		}
		if changed {
			next[a.ID] = &c
		}
	}
	m.mu.Unlock()
	if len(next) == 0 {
		return
	}
	_ = m.edit(func() ([]*Alert, error) {
		list := slices.Clone(m.alerts)
		for i, a := range list {
			if c := next[a.ID]; c != nil {
				moved := a.clone()
				moved.Conditions = c.Conditions
				if at, ok := moved.moment(); ok {
					if was, _ := a.moment(); was != at {
						moved.ArmedAt = m.now().Unix() // it waits for another moment from now on
					}
				}
				moved.setLegacy()
				list[i] = &moved
			}
		}
		return list, nil
	})
}

// DrawingDocs are the documents of the drawings a is on, of those whose version
// is known: only then can an older one be told from a newer.
func (a *Alert) DrawingDocs() (out []string) {
	for i := range a.Conditions {
		for _, o := range a.Conditions[i].operands() {
			if d := o.Drawing; d != nil && d.DocID != "" && d.Mod > 0 && !slices.Contains(out, d.DocID) {
				out = append(out, d.DocID)
			}
		}
	}
	return out
}
