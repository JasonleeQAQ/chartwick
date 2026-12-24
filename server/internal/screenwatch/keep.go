package screenwatch

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"os"
	"slices"
	"strings"

	"chartwick/internal/fsutil"
)

// What is known of the screens is kept in two files. The one at Config.Path has
// all of it and is written seldom, for it names every symbol that was judged;
// beside it stands, a line for each look, what has changed since. When the
// watcher is closed the first has everything, as versions before this one, which
// know of no other, expect.

// file is the first of the two.
type file struct {
	Version int              `json:"version"`
	Screens map[string]*held `json:"screens"`
	// Changes names the changes that go with it, which begin with the same name.
	Changes string `json:"changes,omitempty"`
}

// mostChanges is how many bytes of changes there may be before all is written anew.
const mostChanges = 1 << 20

// A change is what one look has changed. Whole is instead of the rest when
// nothing was known before.
type change struct {
	Of     string           `json:"of,omitempty"` // only in the first line: see file.Changes
	ID     string           `json:"id,omitempty"`
	Whole  *held            `json:"whole,omitempty"`
	At     int64            `json:"at,omitempty"`
	In     map[string]int64 `json:"in,omitempty"` // new, or since another time
	Gone   []string         `json:"gone,omitempty"`
	Left   map[string]int64 `json:"left,omitempty"`
	Stale  []string         `json:"stale,omitempty"` // no longer among those that left
	Out    string           `json:"out,omitempty"`   // as held.Out
	NotOut string           `json:"notOut,omitempty"`
}

// changed is what makes before into h, and whether that is anything.
func (h *held) changed(id string, before held) (change, bool) {
	c := change{ID: id, At: h.At}
	if before.In == nil {
		c.Whole = h
		return c, true
	}
	c.In, c.Gone = differ(before.In, h.In)
	c.Left, c.Stale = differ(before.Left, h.Left)
	if before.Out != h.Out {
		was, is := strings.Fields(before.Out), strings.Fields(h.Out)
		c.Out, c.NotOut = without(is, was), without(was, is)
	}
	return c, len(c.In)+len(c.Gone)+len(c.Left)+len(c.Stale)+len(c.Out)+len(c.NotOut) > 0
}

func differ(was, is map[string]int64) (set map[string]int64, gone []string) {
	for sym, at := range is {
		if old, ok := was[sym]; !ok || old != at {
			if set == nil {
				set = map[string]int64{}
			}
			set[sym] = at
		}
	}
	for sym := range was {
		if _, ok := is[sym]; !ok {
			gone = append(gone, sym)
		}
	}
	return set, gone
}

// without is list but for those in others, with spaces between.
func without(list, others []string) string {
	drop := map[string]bool{}
	for _, sym := range others {
		drop[sym] = true
	}
	return strings.Join(slices.DeleteFunc(slices.Clone(list), func(sym string) bool { return drop[sym] }), " ")
}

func (h *held) apply(c change) {
	h.At = c.At
	h.Left = put(h.Left, c.Left, c.Stale)
	h.In = put(h.In, c.In, c.Gone)
	if c.Out != "" || c.NotOut != "" {
		out := append(strings.Fields(without(strings.Fields(h.Out), strings.Fields(c.NotOut))), strings.Fields(c.Out)...)
		slices.Sort(out)
		h.Out = strings.Join(slices.Compact(out), " ")
	}
}

func put(m, set map[string]int64, gone []string) map[string]int64 {
	if m == nil {
		m = map[string]int64{}
	}
	for _, sym := range gone {
		delete(m, sym)
	}
	for sym, at := range set {
		m[sym] = at
	}
	return m
}

func (w *Watcher) changesPath() string { return strings.TrimSuffix(w.c.Path, ".json") + ".changes" }

// load reads both files.
func (w *Watcher) load() {
	raw, err := os.ReadFile(w.c.Path)
	if errors.Is(err, fs.ErrNotExist) {
		return
	}
	var f file
	if err == nil {
		err = json.Unmarshal(raw, &f)
	}
	if err != nil || f.Version != version {
		log.Printf("screens: %s is begun anew: version %d, %v", w.c.Path, f.Version, err)
		return
	}
	if raw, err = os.ReadFile(w.changesPath()); err == nil && f.Changes != "" {
		w.unwritten = f.replay(raw)
	}
	for id, h := range f.Screens {
		if h != nil && h.In != nil {
			h.since = w.c.Now().Unix()
			w.screens[id] = h
		}
	}
}

// replay carries out the changes that go with f, and says whether there are any.
// The last line may have been cut off by a loss of power.
func (f *file) replay(raw []byte) (some bool) {
	for line := range bytes.Lines(raw) {
		var c change
		if json.Unmarshal(line, &c) != nil {
			return some
		}
		if !some {
			if c.Of != f.Changes {
				return false
			}
			some = true
			continue
		}
		if c.Whole != nil {
			if f.Screens == nil {
				f.Screens = map[string]*held{}
			}
			f.Screens[c.ID] = c.Whole
		} else if h := f.Screens[c.ID]; h != nil {
			h.apply(c)
		}
	}
	return some
}

// keep writes a change behind the others, or everything when it is time for it.
// line is c as JSON. One look after the other calls it.
func (w *Watcher) keep(line []byte) {
	w.writing.Lock()
	defer w.writing.Unlock()
	w.mu.Lock()
	many := len(w.screens) > mostHeld
	w.mu.Unlock()
	w.unwritten = true
	if many || w.name == "" || w.size+len(line) > mostChanges {
		w.writeAll()
		return
	}
	mode := os.O_WRONLY | os.O_APPEND
	if w.size == 0 {
		head, _ := json.Marshal(change{Of: w.name})
		line = slices.Concat(head, []byte("\n"), line)
		mode = os.O_WRONLY | os.O_CREATE | os.O_TRUNC
	}
	f, err := os.OpenFile(w.changesPath(), mode, 0o600)
	if err == nil {
		_, err = f.Write(append(line, '\n'))
		err = errors.Join(err, f.Sync(), f.Close())
	}
	w.size += len(line) + 1
	if err != nil {
		log.Printf("screens: %v", err)
		w.name = "" // what came after half a line would not be read
	}
}

// writeAll writes the first file; the changes before it count no longer. The
// caller holds w.writing.
func (w *Watcher) writeAll() {
	w.mu.Lock()
	for len(w.screens) > mostHeld { // the one that was looked at longest ago
		oldest := ""
		for id, h := range w.screens {
			if !h.busy && (oldest == "" || h.At < w.screens[oldest].At) {
				oldest = id
			}
		}
		if oldest == "" {
			break
		}
		delete(w.screens, oldest)
	}
	f := file{Version: version, Screens: map[string]*held{}, Changes: rand.Text()}
	for id, h := range w.screens {
		if h.In != nil {
			f.Screens[id] = h
		}
	}
	raw, err := json.Marshal(f)
	w.mu.Unlock()
	if err == nil {
		err = fsutil.WriteFileAtomic(w.c.Path, raw)
	}
	if err != nil {
		log.Printf("screens: %v", err)
		w.name = ""
		return
	}
	w.name, w.size, w.unwritten = f.Changes, 0, false
	if err := os.Remove(w.changesPath()); err != nil && !errors.Is(err, fs.ErrNotExist) {
		log.Printf("screens: %v", err)
	}
}
