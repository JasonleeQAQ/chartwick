package backup

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/url"
	"slices"
	"strings"

	"chartwick/internal/alerts"
	"chartwick/internal/docs"
	"chartwick/internal/indicators"
	"chartwick/internal/state"
)

// ErrPart is a request for a part there is not.
var ErrPart = errors.New("unknown part")

// What an import does with an entry.
const (
	Add     = "add"
	Replace = "replace"
	Same    = "same"
	Remove  = "remove"
	Refuse  = "refuse"
)

// Entry is one thing a file would change.
type Entry struct {
	Part string `json:"part"`
	Kind string `json:"kind,omitempty"` // of a document
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
	Do   string `json:"do"`
	Why  string `json:"why,omitempty"` // it is refused
}

// Options are what of a file is wanted.
type Options struct {
	Parts []string `json:"parts"` // nil for all it has
	// Exact also removes what the file does not have, in the parts of which
	// it has everything.
	Exact bool `json:"exact"`
	// As gives the layout of a file with only one another id, so that it does
	// not take the place of the one it was, and Name another name.
	As   string `json:"as,omitempty"`
	Name string `json:"name,omitempty"`
}

// Plan is what putting a file back would do.
type Plan struct {
	MadeAt int64 `json:"madeAt"`
	// Has are the parts the file has something of, Whole those of which it
	// has everything there was.
	Has   []string `json:"has"`
	Whole []string `json:"whole"`
	// Layout is the id of the layout in a file with only one.
	Layout string `json:"layout,omitempty"`
	// Webhooks is how many alerts are without the address of their webhook.
	Webhooks int `json:"webhooksLeftOut"`
	// SendsTo are the hosts that alerts to be made or changed send to.
	SendsTo []string       `json:"sendsTo,omitempty"`
	Same    map[string]int `json:"same"` // entries that change nothing, by part
	Entries []Entry        `json:"entries"`
	// Digest names this plan: an import with the digest of another one does
	// nothing.
	Digest string `json:"digest"`
}

// planner gathers a plan and what is needed to carry it out.
type planner struct {
	k    *Keeper
	o    Options
	plan Plan

	seen       map[string]bool // part, kind and id
	count      map[string]int  // documents by kind, as they would be
	total      int64           // of all documents
	scripts    map[string]bool // that will be there
	scriptText int             // by how much the sources grow
	alerts     int

	prefs  state.Prefs // to be set
	lists  *lists
	active string // the layout open in the file

	// What the second reading takes.
	take map[string]bool
	kept []alerts.Saved
	// quiet are the times of alerts to be set, if any.
	quiet *alerts.Quiet
}

func key(part, kind, id string) string { return part + "\x00" + kind + "\x00" + id }

func (p *planner) wants(part string) bool {
	if !slices.Contains(p.plan.Has, part) {
		p.plan.Has = append(p.plan.Has, part)
	}
	return p.o.Parts == nil || slices.Contains(p.o.Parts, part)
}

const (
	// mostEntries is three times what all limits together let a server have.
	mostEntries = 20_000
	mostID      = 200
	mostWhy     = 300
	// mostNamed is how large a document may be to be looked into for its name.
	mostNamed = 1 << 20
)

// full is whether the file has more entries than any server.
func (p *planner) full() error {
	if len(p.seen) > mostEntries {
		return fmt.Errorf("%w: it has too many entries", ErrDamaged)
	}
	return nil
}

func cut(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return strings.ToValidUTF8(s[:n], "")
}

// note adds an entry, once for each id. It is false for one that is refused.
func (p *planner) note(e Entry, err error) bool {
	if len(e.ID) > mostID {
		e.ID, err = cut(e.ID, mostID), errors.New("invalid id")
	}
	at := key(e.Part, e.Kind, e.ID)
	if p.seen[at] {
		e.Do, e.Why = Refuse, "it is in the file twice"
	} else if err != nil {
		e.Do, e.Why = Refuse, cut(err.Error(), mostWhy)
	}
	p.seen[at] = true
	if e.Do == Same {
		p.plan.Same[e.Part]++
		return true
	}
	if r := []rune(e.Name); len(r) > 200 {
		e.Name = string(r[:200])
	}
	p.plan.Entries = append(p.plan.Entries, e)
	if e.Do == Add || e.Do == Replace {
		p.take[at] = true
	}
	return e.Do != Refuse
}

// planOf reads a file and works out what it would change. open is called for
// each reading.
func (k *Keeper) planOf(open func() (io.ReadCloser, error), o Options) (*planner, error) {
	if err := checkParts(o.Parts); err != nil {
		return nil, err
	}
	p := &planner{
		k: k, o: o, seen: map[string]bool{}, count: map[string]int{}, scripts: map[string]bool{}, take: map[string]bool{},
		plan: Plan{Has: []string{}, Whole: []string{}, Same: map[string]int{}, Entries: []Entry{}},
	}
	for kind := range docs.Kinds {
		list, err := k.Docs.List(kind)
		if err != nil {
			return nil, err
		}
		p.count[kind] = len(list)
	}
	p.total = k.Docs.Total()
	p.alerts = len(k.Alerts.Save(false))
	begin := func(h header) error {
		if h.Layout != "" && !docs.ValidID(h.Layout) {
			return fmt.Errorf("%w: invalid id of the layout", ErrDamaged)
		}
		p.plan.MadeAt, p.plan.Layout = h.MadeAt, h.Layout
		for _, part := range Parts {
			if slices.Contains(h.Parts, part) {
				p.plan.Whole = append(p.plan.Whole, part)
				p.wants(part)
			}
		}
		return nil
	}
	// Alerts can be on scripts, wherever in the file those are.
	if err := k.reading(open, visitor{header: begin, script: p.script}); err != nil {
		return nil, err
	}
	nothing := func(header) error { return nil }
	if err := k.reading(open, visitor{
		header: nothing, settings: p.settings, lists: p.watchlists, doc: p.doc, alert: p.alert, times: p.alertTimes,
		layout: func(id string) error { p.active = id; return nil },
	}); err != nil {
		return nil, err
	}
	if o.Exact {
		if err := p.removals(); err != nil {
			return nil, err
		}
	}
	slices.SortFunc(p.plan.Has, func(a, b string) int { return slices.Index(Parts, a) - slices.Index(Parts, b) })
	b, err := encode(p.plan)
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(b)
	p.plan.Digest = hex.EncodeToString(sum[:16])
	return p, nil
}

func (k *Keeper) reading(open func() (io.ReadCloser, error), v visitor) error {
	f, err := open()
	if err != nil {
		return err
	}
	defer f.Close()
	return read(f, v)
}

func (p *planner) settings(in state.Prefs) error {
	if !p.wants(Settings) {
		return nil
	}
	delete(in, state.PrefFlags)
	now := p.k.State.Get()
	next := now
	next.Prefs = mergePrefs(now.Prefs, in, p.exact(Settings))
	err := p.k.State.Check(next)
	names := slices.Sorted(maps.Keys(in))
	if slices.ContainsFunc(names, func(s string) bool { return len(s) > mostID }) && err == nil {
		err = errors.New("a name is too long")
	}
	for _, name := range names {
		if err := p.full(); err != nil {
			return err
		}
		do := Add
		if was, ok := now.Prefs[name]; ok {
			do = Replace
			if err == nil && sameJSON(was, in[name]) {
				do = Same
			}
		}
		p.note(Entry{Part: Settings, ID: name, Do: do}, err)
	}
	if err == nil {
		p.prefs = in
	}
	return nil
}

func (p *planner) watchlists(in lists) error {
	if !p.wants(Watchlists) {
		return nil
	}
	if len(in.Lists) > state.MaxWatchlists {
		return fmt.Errorf("%w: it has too many watchlists", ErrDamaged)
	}
	ids := map[string]bool{}
	var twice []state.Watchlist
	in.Lists = slices.DeleteFunc(in.Lists, func(l state.Watchlist) bool {
		had := ids[l.ID]
		if ids[l.ID] = true; had {
			twice = append(twice, l)
		}
		return had
	})
	now := p.k.State.Get()
	next := now
	next.Watchlists = mergeLists(now.Watchlists, in.Lists, p.exact(Watchlists))
	if len(in.Flags) > 0 {
		next.Prefs = maps.Clone(now.Prefs)
		next.Prefs[state.PrefFlags] = in.Flags
	}
	err := p.k.State.Check(next)
	for i, l := range in.Lists {
		if l.ID == "" && err == nil {
			err = errors.New("a watchlist has no id")
		}
		do := Add
		if at := slices.IndexFunc(now.Watchlists, func(w state.Watchlist) bool { return w.ID == l.ID }); at >= 0 {
			do = Replace
			a, _ := encode(now.Watchlists[at])
			b, _ := encode(in.Lists[i])
			if sameJSON(a, b) {
				do = Same
			}
		}
		p.note(Entry{Part: Watchlists, ID: l.ID, Name: l.Name, Do: do}, err)
	}
	for _, l := range twice {
		p.note(Entry{Part: Watchlists, ID: l.ID, Name: l.Name, Do: Add}, nil)
	}
	switch had := now.Prefs[state.PrefFlags]; {
	case len(in.Flags) > 0 && len(had) == 0:
		p.note(Entry{Part: Watchlists, Kind: "flags", Do: Add}, err)
	case len(in.Flags) > 0 && !sameJSON(in.Flags, had):
		p.note(Entry{Part: Watchlists, Kind: "flags", Do: Replace}, err)
	case len(in.Flags) == 0 && len(had) > 0 && p.exact(Watchlists):
		p.note(Entry{Part: Watchlists, Kind: "flags", Do: Remove}, err)
	}
	if err == nil {
		p.lists = &in
	}
	return nil
}

func (p *planner) script(x indicators.SavedScript) error {
	if !p.wants(Scripts) {
		return nil
	}
	exists, same, err := p.k.Scripts.CheckSaved(x)
	e := Entry{Part: Scripts, ID: x.ID, Name: x.Name, Do: Add}
	switch {
	case same:
		e.Do = Same
	case exists:
		e.Do = Replace
	case err == nil && p.scriptsAfter() >= indicators.MaxUserScripts:
		err = indicators.ErrTooManyScripts
	}
	if err == nil && !same {
		was, _ := p.k.Scripts.Get(x.ID)
		grows := len(x.Source) - len(was.Source)
		if grows > 0 && p.k.Scripts.Size()+p.scriptText+grows > indicators.MaxAllSources {
			err = indicators.ErrTooMuchSource
		} else {
			p.scriptText += grows
		}
	}
	if err == nil {
		p.scripts[x.ID] = true
	}
	p.note(e, err)
	return p.full()
}

func (p *planner) scriptsAfter() int {
	n := len(p.k.Scripts.List())
	for _, e := range p.plan.Entries {
		if e.Part == Scripts && e.Do == Add {
			n++
		}
	}
	return n
}

// moved is d as it is to be stored: with the id and the name the layout is to
// have, and with the address a preset of alerts has here.
func (p *planner) moved(d document) document {
	if d.Kind == alertPreset {
		return p.k.withWebhook(d)
	}
	if p.o.As == "" || p.plan.Layout == "" {
		return d
	}
	switch rest, its := strings.CutPrefix(d.ID, p.plan.Layout+"~"); {
	case d.Kind == "drawings" && its:
		d.ID = p.o.As + "~" + rest
	case d.Kind == "layout" && d.ID == p.plan.Layout:
		d.ID = p.o.As
		var fields map[string]json.RawMessage
		if p.o.Name != "" && len(d.Data) <= mostNamed && json.Unmarshal(d.Data, &fields) == nil && fields != nil {
			fields["name"], _ = encode(p.o.Name)
			d.Data, _ = encode(fields)
		}
	}
	return d
}

func (p *planner) doc(d document) error {
	d = p.moved(d)
	part := partOf(d.Kind)
	if part == "" || !ours(d.Kind, d.ID) || !p.wants(part) {
		return nil
	}
	e := Entry{Part: part, Kind: d.Kind, ID: d.ID, Name: nameOf(d), Do: Add}
	data, err := docs.Check(d.Kind, d.ID, d.Data)
	if err == nil {
		cur, err2 := p.k.Docs.Get(d.Kind, d.ID)
		switch {
		case err2 == nil && bytes.Equal(cur.Data, data):
			e.Do = Same
		case err2 == nil:
			e.Do = Replace
			p.total += int64(len(data) - len(cur.Data))
		default:
			p.total += int64(len(data))
			if p.count[d.Kind]++; p.count[d.Kind] > docs.Kinds[d.Kind].MaxCount {
				err = docs.ErrTooMany
			}
		}
		if err == nil && p.total > docs.DefaultMaxTotal {
			err = docs.ErrFull
		}
	}
	if p.note(e, err) && e.Do != Same && d.Kind == alertPreset {
		p.sendsTo(webhookOf(data))
	}
	return p.full()
}

// nameOf is what a person calls a document, "" for one without a name.
func nameOf(d document) string {
	if d.Kind == "drawings" {
		_, symbol, _ := strings.Cut(d.ID, "~")
		return symbol
	}
	if d.Kind == "misc" {
		return ""
	}
	if len(d.Data) > mostNamed {
		return d.ID
	}
	var x struct {
		Name   any `json:"name"`
		Symbol any `json:"symbol"`
	}
	_ = json.Unmarshal(d.Data, &x)
	for _, v := range []any{x.Name, x.Symbol} {
		if s, ok := v.(string); ok && s != "" {
			return s
		}
	}
	return d.ID
}

func (p *planner) alert(s alerts.Saved) error {
	if !p.wants(Alerts) {
		return nil
	}
	e := Entry{Part: Alerts, ID: s.ID, Name: s.Name, Do: Add}
	if e.Name == "" {
		e.Name = s.Symbol
	}
	is, err := p.k.Alerts.CheckSaved(s, func(id string) bool { return p.scripts[id] })
	switch is {
	case alerts.SavedSame:
		e.Do = Same
	case alerts.SavedChanged:
		e.Do = Replace
	default:
		if p.alerts++; err == nil && p.alerts > alerts.MaxAlerts {
			err = alerts.ErrTooManyAlerts
		}
	}
	if s.NoWebhook && is == alerts.SavedNew && err == nil {
		p.plan.Webhooks++
	}
	if p.note(e, err) && e.Do != Same {
		p.kept = append(p.kept, s)
		if s.Notify != nil && s.Notify.Webhook != nil {
			p.sendsTo(s.Notify.Webhook.URL)
		}
	}
	return p.full()
}

func (p *planner) alertTimes(q alerts.Quiet) error {
	if !p.wants(Alerts) {
		return nil
	}
	e := Entry{Part: Alerts, Kind: alertTimes, ID: alertTimes, Do: Replace}
	is, err := p.k.Alerts.CheckQuiet(q)
	if is == alerts.SavedSame {
		e.Do = Same
	}
	if p.note(e, err) && e.Do != Same {
		p.quiet = &q
	}
	return nil
}

func (p *planner) sendsTo(address string) {
	if u, err := url.Parse(address); err == nil && u.Host != "" && !slices.Contains(p.plan.SendsTo, u.Host) {
		p.plan.SendsTo = append(p.plan.SendsTo, u.Host)
	}
}

func (p *planner) exact(part string) bool {
	return p.o.Exact && slices.Contains(p.plan.Whole, part) && (p.o.Parts == nil || slices.Contains(p.o.Parts, part))
}

// removals notes what there is and the file does not have.
func (p *planner) removals() error {
	gone := func(part, kind, id, name string) {
		if !p.seen[key(part, kind, id)] {
			p.plan.Entries = append(p.plan.Entries, Entry{Part: part, Kind: kind, ID: id, Name: name, Do: Remove})
		}
	}
	st := p.k.State.Get()
	if p.exact(Settings) && p.prefs != nil {
		for _, name := range slices.Sorted(maps.Keys(st.Prefs)) {
			if name != state.PrefFlags {
				gone(Settings, "", name, "")
			}
		}
	}
	if p.exact(Watchlists) && p.lists != nil && len(p.lists.Lists) > 0 {
		for _, w := range st.Watchlists {
			gone(Watchlists, "", w.ID, w.Name)
		}
	}
	for _, part := range Parts {
		if !p.exact(part) {
			continue
		}
		for _, kind := range kindsOf[part] {
			list, err := p.k.Docs.List(kind)
			if err != nil {
				return err
			}
			for _, m := range list {
				if !ours(kind, m.ID) || p.seen[key(part, kind, m.ID)] {
					continue
				}
				d, err := p.k.Docs.Get(kind, m.ID)
				if err != nil {
					return err
				}
				gone(part, kind, m.ID, nameOf(document{Kind: kind, ID: m.ID, Data: d.Data}))
			}
		}
	}
	if p.exact(Alerts) {
		for _, a := range p.k.Alerts.Save(false) {
			name := a.Name
			if name == "" {
				name = a.Symbol
			}
			gone(Alerts, "", a.ID, name)
		}
	}
	if p.exact(Scripts) {
		for _, x := range p.k.Scripts.List() {
			gone(Scripts, "", x.ID, x.Name)
		}
	}
	return p.keepLayout()
}

// keepLayout makes sure that one layout is left.
func (p *planner) keepLayout() error {
	if !p.exact(Layouts) {
		return nil
	}
	left := p.count["layout"]
	for _, e := range p.plan.Entries {
		if e.Kind == "layout" && e.Do == Remove {
			left--
		}
	}
	if left > 0 {
		return nil
	}
	p.plan.Entries = slices.DeleteFunc(p.plan.Entries, func(e Entry) bool { return e.Part == Layouts && e.Do == Remove })
	return nil
}
