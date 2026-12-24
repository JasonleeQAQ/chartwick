package backup

import (
	"cmp"
	"errors"
	"fmt"
	"io"
	"log"
	"maps"
	"slices"

	"chartwick/internal/docs"
	"chartwick/internal/indicators"
	"chartwick/internal/state"
)

// ErrChanged is an import whose plan is another one than was shown.
var ErrChanged = errors.New("something has changed since this was looked at")

// Result is what an import did.
type Result struct {
	// Kept names the file on the server with everything as it was before.
	Kept string `json:"kept"`
	Plan Plan   `json:"plan"`
	// Failed are entries of the plan that could not be carried out.
	Failed []Entry `json:"failed"`
	// What the other tabs have to be told of.
	Docs  []DocChange   `json:"-"`
	State *state.Tagged `json:"-"`
}

// DocChange is a document an import has stored, or deleted.
type DocChange struct {
	Kind, ID string
	Rev      int64
	Deleted  bool
}

// Look says what putting the file back would do. It changes nothing.
func (k *Keeper) Look(src Source, o Options) (Plan, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	open, err := k.open(src)
	if err != nil {
		return Plan{}, err
	}
	p, err := k.planOf(open, o)
	if err != nil {
		return Plan{}, err
	}
	return p.plan, nil
}

// Import puts the file back if what it does is still what digest names; with
// ErrChanged the result has the new plan. Everything as it was is kept in a
// file on the server first.
func (k *Keeper) Import(src Source, o Options, digest string) (Result, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	open, err := k.open(src)
	if err != nil {
		return Result{}, err
	}
	p, err := k.planOf(open, o)
	if err != nil {
		return Result{}, err
	}
	res := Result{Plan: p.plan, Failed: []Entry{}}
	if digest != p.plan.Digest {
		return res, ErrChanged
	}
	if res.Kept, err = k.keep(); err != nil {
		return Result{}, fmt.Errorf("keep what there is: %w", err)
	}
	p.carryOut(open, &res)
	if len(res.Failed) > 0 {
		log.Printf("backup: import left out %d entries, first: %s %s: %s", len(res.Failed), res.Failed[0].Part, res.Failed[0].Kind, res.Failed[0].Why)
	}
	k.dropUploads()
	return res, nil
}

// carryOut does what the plan says. Scripts come before the layouts and
// alerts that use them, and what goes away goes last.
func (p *planner) carryOut(open func() (io.ReadCloser, error), res *Result) {
	k := p.k
	fail := func(part, kind, id string, err error) {
		e := Entry{Part: part, Kind: kind, ID: id, Do: Refuse, Why: err.Error()}
		if i := slices.IndexFunc(p.plan.Entries, func(x Entry) bool { return x.Part == part && x.Kind == kind && x.ID == id }); i >= 0 {
			e.Name = p.plan.Entries[i].Name
		}
		res.Failed = append(res.Failed, e)
	}
	nothing := func(header) error { return nil }
	// An entry is taken once: the plan refused it the second time.
	taken := func(part, kind, id string) bool {
		at := key(part, kind, id)
		ok := p.take[at]
		delete(p.take, at)
		return ok
	}
	err := errors.Join(
		k.reading(open, visitor{header: nothing, script: func(x indicators.SavedScript) error {
			if taken(Scripts, "", x.ID) {
				if err := k.Scripts.PutBack(x); err != nil {
					fail(Scripts, "", x.ID, err)
				}
			}
			return nil
		}}),
		k.reading(open, visitor{header: nothing, doc: func(d document) error {
			d = p.moved(d)
			if part := partOf(d.Kind); taken(part, d.Kind, d.ID) {
				if now, err := k.Docs.Replace(d.Kind, d.ID, d.Data); err != nil {
					fail(part, d.Kind, d.ID, err)
				} else {
					res.Docs = append(res.Docs, DocChange{Kind: d.Kind, ID: d.ID, Rev: now.Rev})
				}
			}
			return nil
		}}),
	)
	if err != nil { // the file has been read before; now the disk fails
		fail("", "", "", err)
	}

	var removeAlerts []string
	for _, e := range p.plan.Entries {
		if e.Do != Remove {
			continue
		}
		var err error
		switch e.Part {
		case Layouts, Templates, Notes, Portfolios:
			var rev int64
			if rev, err = k.Docs.Delete(e.Kind, e.ID); err == nil {
				res.Docs = append(res.Docs, DocChange{Kind: e.Kind, ID: e.ID, Rev: rev, Deleted: true})
			} else if errors.Is(err, docs.ErrNotFound) {
				err = nil
			}
		case Alerts:
			removeAlerts = append(removeAlerts, e.ID)
		}
		if err != nil {
			fail(e.Part, e.Kind, e.ID, err)
		}
	}
	if err := p.putState(res); err != nil {
		fail(Settings, "", "", err)
	}
	if p.quiet != nil {
		if err := k.Alerts.PutBackQuiet(*p.quiet); err != nil {
			fail(Alerts, alertTimes, alertTimes, err)
		}
	}
	refused, err := k.Alerts.PutBack(p.kept, removeAlerts)
	if err != nil {
		fail(Alerts, "", "", err)
	}
	for _, id := range slices.Sorted(maps.Keys(refused)) {
		fail(Alerts, "", id, refused[id])
	}
	// Last: an alert that is gone now needs its script no more.
	for _, e := range p.plan.Entries {
		if e.Do == Remove && e.Part == Scripts {
			if err := k.Scripts.Delete(e.ID); err != nil && !errors.Is(err, indicators.ErrScriptNotFound) {
				fail(Scripts, "", e.ID, err)
			}
		}
	}
}

func (p *planner) putState(res *Result) error {
	layouts := map[string]bool{}
	list, err := p.k.Docs.List("layout")
	if err != nil {
		return err
	}
	for _, m := range list {
		layouts[m.ID] = true
	}
	open := p.k.State.Get().ActiveLayout
	if (p.exact(Layouts) || !layouts[open]) && layouts[p.active] {
		open = p.active
	}
	if only := cmp.Or(p.o.As, p.plan.Layout); p.plan.Layout != "" && layouts[only] {
		open = only // it was brought to be looked at
	}
	if !layouts[open] && len(list) > 0 {
		open = list[0].ID
	}
	if p.prefs == nil && p.lists == nil && open == p.k.State.Get().ActiveLayout {
		return nil
	}
	now, err := p.k.State.Change(func(st state.State) state.State {
		if p.prefs != nil {
			st.Prefs = mergePrefs(st.Prefs, p.prefs, p.exact(Settings))
		}
		if in := p.lists; in != nil {
			exact := p.exact(Watchlists)
			st.Watchlists = mergeLists(st.Watchlists, in.Lists, exact)
			if exact {
				st.ActiveWatchlist = in.Active
				delete(st.Prefs, state.PrefFlags)
			}
			if len(in.Flags) > 0 {
				st.Prefs[state.PrefFlags] = in.Flags
			}
		}
		st.ActiveLayout = open
		return st
	})
	if err == nil {
		res.State = &now
	}
	return err
}
