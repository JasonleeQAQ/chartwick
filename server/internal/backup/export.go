package backup

import (
	"bytes"
	"fmt"
	"io"
	"maps"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"chartwick/internal/alerts"
	"chartwick/internal/docs"
	"chartwick/internal/indicators"
	"chartwick/internal/state"
)

// Config names the stores a Keeper reads and writes.
type Config struct {
	DataDir string
	State   *state.Store
	Docs    *docs.Store
	Scripts *indicators.ScriptStore
	Alerts  *alerts.Manager
	Now     func() time.Time
}

// Keeper makes files, puts them back and keeps some of its own.
type Keeper struct {
	Config
	mu sync.Mutex // one import at a time, and the files of this package
	up *upload
}

// New makes a Keeper. What an earlier process had begun to receive goes.
func New(cfg Config) *Keeper {
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	k := &Keeper{Config: cfg}
	k.dropUploads()
	return k
}

// Selection is what of everything goes into a file.
type Selection struct {
	Parts    []string
	Webhooks bool
	// Layout is the id of the only layout wanted, with its own drawings and
	// the scripts on its charts; Parts do not matter then.
	Layout string
}

// Everything is what is kept on the server before an import.
func Everything() Selection { return Selection{Parts: Parts, Webhooks: true} }

// Check is whether sel can be written.
func (k *Keeper) Check(sel Selection) error {
	if sel.Layout != "" {
		_, err := k.Docs.Get("layout", sel.Layout)
		return err
	}
	if len(sel.Parts) == 0 {
		return fmt.Errorf("%w: no parts", ErrPart)
	}
	return checkParts(sel.Parts)
}

func checkParts(parts []string) error {
	for _, p := range parts {
		if !slices.Contains(Parts, p) {
			return fmt.Errorf("%w %q", ErrPart, p)
		}
	}
	return nil
}

// Write writes a file with sel to w.
func (k *Keeper) Write(to io.Writer, sel Selection) error {
	if err := k.Check(sel); err != nil {
		return err
	}
	w := &writer{w: to}
	h := header{MadeAt: k.Now().Unix(), Parts: sel.Parts, Webhooks: sel.Webhooks}
	if sel.Layout != "" {
		h.Parts, h.Layout = []string{}, sel.Layout
		w.begin(h)
		k.writeLayout(w, sel.Layout)
		return w.end()
	}
	has := func(part string) bool { return slices.Contains(sel.Parts, part) }
	st := k.State.Get()
	w.begin(h)
	if has(Settings) {
		prefs := maps.Clone(st.Prefs)
		delete(prefs, state.PrefFlags)
		w.field(Settings, prefs)
	}
	if has(Watchlists) {
		w.field(Watchlists, lists{Active: st.ActiveWatchlist, Lists: st.Watchlists, Flags: st.Prefs[state.PrefFlags]})
	}
	if has(Scripts) {
		k.writeScripts(w, func(string) bool { return true })
	}
	if has(Layouts) {
		w.field("activeLayout", st.ActiveLayout)
	}
	w.list("docs")
	for _, part := range Parts {
		if !has(part) {
			continue
		}
		for _, kind := range kindsOf[part] {
			if err := k.writeDocs(w, kind, func(id string) bool { return ours(kind, id) }, sel.Webhooks, nil); err != nil {
				return err
			}
		}
	}
	w.text("]")
	if has(Alerts) {
		w.list(Alerts)
		for _, a := range k.Alerts.Save(sel.Webhooks) {
			w.item(a)
		}
		w.text("]")
		if q := k.Alerts.SavedQuiet(); q != nil {
			w.field(alertTimes, q)
		}
	}
	return w.end()
}

// writeDocs writes the documents of kind wanted, telling see of each.
func (k *Keeper) writeDocs(w *writer, kind string, wanted func(id string) bool, webhooks bool, see func([]byte)) error {
	list, err := k.Docs.List(kind)
	if err != nil {
		return err
	}
	for _, m := range list {
		if w.err != nil {
			return w.err
		}
		if !wanted(m.ID) {
			continue
		}
		d, err := k.Docs.Get(kind, m.ID)
		if err == docs.ErrNotFound {
			continue // deleted meanwhile
		}
		if err != nil {
			return err
		}
		if see != nil {
			see(d.Data)
		}
		if kind == alertPreset && !webhooks {
			d.Data = withoutWebhook(d.Data)
		}
		w.item(document{Kind: kind, ID: m.ID, Data: d.Data})
	}
	return nil
}

func (k *Keeper) writeScripts(w *writer, wanted func(id string) bool) {
	w.list(Scripts)
	for _, x := range k.Scripts.Save() {
		if !wanted(x.ID) {
			continue
		}
		if b, _ := encode(x); len(b) > maxItem/2 {
			x.Past = nil // more old versions than an entry has room for
		}
		w.item(x)
	}
	w.text("]")
}

var (
	pictureRef = regexp.MustCompile(`"(` + picturePrefix + `[A-Za-z0-9_-]{1,120})"`)
	scriptRef  = regexp.MustCompile(`"(user:[A-Za-z0-9_-]{1,64})"`)
)

func refs(re *regexp.Regexp, into map[string]bool) func([]byte) {
	return func(data []byte) {
		for _, m := range re.FindAllSubmatch(data, -1) {
			into[string(m[1])] = true
		}
	}
}

func (k *Keeper) writeLayout(w *writer, id string) {
	scripts, pictures := map[string]bool{}, map[string]bool{}
	fail := func(err error) {
		if w.err == nil {
			w.err = err
		}
	}
	d, err := k.Docs.Get("layout", id)
	if err != nil {
		fail(err)
		return
	}
	refs(scriptRef, scripts)(d.Data)
	k.writeScripts(w, func(id string) bool { return scripts[id] })
	w.list("docs")
	w.item(document{Kind: "layout", ID: id, Data: bytes.Clone(d.Data)})
	fail(k.writeDocs(w, "drawings", func(doc string) bool { return strings.HasPrefix(doc, id+"~") }, true, refs(pictureRef, pictures)))
	fail(k.writeDocs(w, "misc", func(id string) bool { return pictures[id] }, true, nil))
	w.text("]")
}
