// Package backup writes what the user has made — settings, layouts with their
// drawings, watchlists, alerts, own scripts, templates and notes — into one
// file, and puts such a file back after saying what that would change.
// Passwords, sessions and the secret of known devices are no part of it: they
// belong to package auth, which this package does not know.
package backup

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"

	"chartwick/internal/alerts"
	"chartwick/internal/docs"
	"chartwick/internal/indicators"
	"chartwick/internal/jsonparts"
	"chartwick/internal/state"
)

// formatRe is how files begin that are read, whatever the program is called
// that has written them: it may be made from this one.
var formatRe = regexp.MustCompile(`^[a-z]{1,30}-backup$`)

const (
	format  = "chartwick-backup"
	version = 1

	// MaxFile is the largest file that is taken: all documents there may be,
	// and room for the rest.
	MaxFile = docs.DefaultMaxTotal + 64<<20
	// maxItem is how much of a file one entry may take: the largest document,
	// a script with some old versions, or all watchlists.
	maxItem = 6 << 20
	// maxSettings is well over what the server keeps of them.
	maxSettings = 1 << 20
)

// Three bytes of JSON can be a structure of hundreds in memory: so many
// objects, lists and commas an entry may have, several times what a real one has.
const (
	headParts  = 1_000
	entryParts = 20_000 // a script or an alert
	listsParts = 200_000
	noLimit    = maxItem // what is kept as text
)

// Parts of a file.
const (
	Settings   = "settings"
	Watchlists = "watchlists"
	Layouts    = "layouts" // with their drawings and the pictures in them
	Alerts     = "alerts"
	Scripts    = "scripts"
	Templates  = "templates"
	Notes      = "notes"
	Portfolios = "portfolios"
)

// Parts are all of them, in the order they are shown.
var Parts = []string{Settings, Watchlists, Layouts, Alerts, Scripts, Templates, Notes, Portfolios}

// alertTimes is the field with the times at which alerts may make noise, and
// the id of its entry in a plan. It belongs to the alerts.
const alertTimes = "alertTimes"

var kindsOf = map[string][]string{
	Layouts:    {"layout", "drawings", "misc"},
	Templates:  {"drawing_template", "indicator_template", "chart_template", "screener", "newsflow", alertPreset},
	Notes:      {"note"},
	Portfolios: {"portfolio"},
}

// picturePrefix begins the ids of the pictures in drawings. Other documents
// of the kind misc are links to screenshots and a running replay.
const picturePrefix = "img-"

func ours(kind, id string) bool {
	return kind != "misc" || len(id) > len(picturePrefix) && id[:len(picturePrefix)] == picturePrefix
}

func partOf(kind string) string {
	for part, kinds := range kindsOf {
		if slices.Contains(kinds, kind) {
			return part
		}
	}
	return ""
}

var (
	ErrFormat  = errors.New("this is not a backup file of this program")
	ErrVersion = errors.New("the file was made by a newer version")
	ErrDamaged = errors.New("the file is damaged")
)

// header begins every file.
type header struct {
	MadeAt int64 // Unix seconds
	// Parts are those of which the file has everything there was, so that
	// what it does not have can be told from what it leaves out.
	Parts []string
	// Webhooks is whether the addresses of webhooks are in it.
	Webhooks bool
	// Layout is the id of the layout in a file with only one.
	Layout string
}

type lists struct {
	Active string            `json:"active"`
	Lists  []state.Watchlist `json:"lists"`
	Flags  json.RawMessage   `json:"flags,omitempty"`
}

type document struct {
	Kind string          `json:"kind"`
	ID   string          `json:"id"`
	Data json.RawMessage `json:"data"`
}

// visitor is handed the entries of a file one at a time.
type visitor struct {
	header   func(header) error
	settings func(state.Prefs) error
	lists    func(lists) error
	script   func(indicators.SavedScript) error
	layout   func(active string) error
	doc      func(document) error
	alert    func(alerts.Saved) error
	times    func(alerts.Quiet) error
}

// writer writes the file piece by piece: all drawings together may be larger
// than should be in memory at once.
type writer struct {
	w     io.Writer
	err   error
	first bool // nothing in the present list yet
}

func (w *writer) text(s string) {
	if w.err == nil {
		_, w.err = io.WriteString(w.w, s)
	}
}

func (w *writer) value(v any) {
	b, err := encode(v)
	if w.err == nil {
		w.err = err
	}
	w.text(string(b))
}

// encode leaves documents byte for byte as they are stored: json.Marshal would
// escape HTML characters in them.
func encode(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	err := enc.Encode(v)
	return bytes.TrimSuffix(buf.Bytes(), []byte{'\n'}), err
}

func (w *writer) field(name string, v any) {
	w.text(",\n")
	w.value(name)
	w.text(":")
	w.value(v)
}

func (w *writer) list(name string) {
	w.text(",\n")
	w.value(name)
	w.text(":[")
	w.first = true
}

func (w *writer) item(v any) {
	if !w.first {
		w.text(",")
	}
	w.first = false
	w.text("\n")
	w.value(v)
}

func (w *writer) begin(h header) {
	w.text("{\"format\":")
	w.value(format)
	w.field("version", version)
	w.field("madeAt", h.MadeAt)
	w.field("parts", h.Parts)
	w.field("webhooks", h.Webhooks)
	if h.Layout != "" {
		w.field("layout", h.Layout)
	}
}

func (w *writer) end() error {
	w.text("\n}\n")
	return w.err
}

// meter fails when an entry of a file takes more than its share of memory.
type meter struct {
	r    io.Reader
	left int
}

func (m *meter) Read(p []byte) (int, error) {
	if m.left <= 0 {
		return 0, fmt.Errorf("%w: an entry is too large", ErrDamaged)
	}
	n, err := m.r.Read(p[:min(len(p), m.left)])
	m.left -= n
	return n, err
}

// decode reads the next value, which may have most parts, into x.
func decode(dec *json.Decoder, most int, x any) error {
	var raw json.RawMessage
	if err := dec.Decode(&raw); err != nil {
		return err
	}
	if !jsonparts.Within(raw, most) {
		return fmt.Errorf("%w: an entry has too many parts", ErrDamaged)
	}
	return json.Unmarshal(raw, x)
}

// sections are the fields with the entries.
var sections = []string{Settings, Watchlists, "activeLayout", Scripts, "docs", Alerts}

// read goes through a file and hands its entries to v, those it has a
// function for. Fields it does not know are passed over.
func read(r io.Reader, v visitor) error {
	in := &meter{r: r, left: maxItem}
	dec := json.NewDecoder(in)
	damaged := func(err error) error {
		if errors.Is(err, ErrDamaged) {
			return err
		}
		return fmt.Errorf("%w: %w", ErrDamaged, err)
	}
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return ErrFormat
	}
	var h header
	known, told := false, false
	had := map[string]bool{}
	for n := 0; dec.More(); n++ {
		in.left = maxItem
		t, err := dec.Token()
		if err != nil {
			return damaged(err)
		}
		name, _ := t.(string)
		if n == 0 && name != "format" {
			return ErrFormat
		}
		one := func(into any) error {
			if err := decode(dec, headParts, into); err != nil {
				return damaged(err)
			}
			return nil
		}
		if had[name] {
			return fmt.Errorf("%w: %.20q is in it twice", ErrDamaged, name)
		}
		if slices.Contains(sections, name) {
			had[name] = true
		}
		switch name {
		case "format":
			var f string
			if dec.Decode(&f) != nil || !formatRe.MatchString(f) {
				return ErrFormat
			}
			known = true
			continue
		case "version":
			var n int
			if err := one(&n); err != nil {
				return err
			}
			if n > version {
				return ErrVersion
			}
			continue
		case "madeAt":
			if err := one(&h.MadeAt); err != nil {
				return err
			}
			continue
		case "parts":
			if err := one(&h.Parts); err != nil {
				return err
			}
			continue
		case "webhooks":
			if err := one(&h.Webhooks); err != nil {
				return err
			}
			continue
		case "layout":
			if err := one(&h.Layout); err != nil {
				return err
			}
			continue
		}
		if !told {
			told = true
			if err := v.header(h); err != nil {
				return err
			}
		}
		switch name {
		case Settings:
			in.left = maxSettings
			err = single(dec, noLimit, v.settings, damaged)
		case Watchlists:
			err = single(dec, listsParts, v.lists, damaged)
		case "activeLayout":
			err = single(dec, headParts, v.layout, damaged)
		case Scripts:
			err = many(dec, in, entryParts, v.script, damaged)
		case "docs":
			err = many(dec, in, noLimit, v.doc, damaged)
		case Alerts:
			err = many(dec, in, entryParts, v.alert, damaged)
		case alertTimes:
			in.left = maxSettings
			err = single(dec, entryParts, v.times, damaged)
		default:
			err = single[json.RawMessage](dec, noLimit, nil, damaged)
		}
		if err != nil {
			return err
		}
	}
	if t, err := dec.Token(); err != nil || t != json.Delim('}') || !known {
		return fmt.Errorf("%w: it ends too early", ErrDamaged)
	}
	if !told {
		return v.header(h)
	}
	return nil
}

func single[T any](dec *json.Decoder, most int, fn func(T) error, damaged func(error) error) error {
	if fn == nil {
		var passed json.RawMessage
		if err := dec.Decode(&passed); err != nil {
			return damaged(err)
		}
		return nil
	}
	var x T
	if err := decode(dec, most, &x); err != nil {
		return damaged(err)
	}
	return fn(x)
}

func many[T any](dec *json.Decoder, in *meter, most int, fn func(T) error, damaged func(error) error) error {
	if t, err := dec.Token(); err != nil || t != json.Delim('[') {
		return damaged(errors.New("a list is missing"))
	}
	for dec.More() {
		in.left = maxItem
		if err := single(dec, most, fn, damaged); err != nil {
			return err
		}
	}
	if _, err := dec.Token(); err != nil {
		return damaged(err)
	}
	return nil
}
