package state

import (
	"encoding/json"
	"fmt"
	"strings"

	"chartwick/internal/provider"
)

// The first version of state.json, read by the migration only.

type stateV1 struct {
	Version         int
	ActiveWatchlist string
	Watchlists      []Watchlist
	Layout          layoutV1
	Layouts         []savedLayoutV1
	Alerts          json.RawMessage
}

type layoutV1 struct {
	Symbol     string        `json:"symbol"`
	TF         string        `json:"tf"`
	Theme      string        `json:"theme"`
	Indicators []indicatorV1 `json:"indicators"`
}

type savedLayoutV1 struct {
	ID     string   `json:"id"`
	Name   string   `json:"name"`
	Layout layoutV1 `json:"layout"`
}

// indicatorV1 keeps every field it finds, known or not.
type indicatorV1 map[string]json.RawMessage

func (in indicatorV1) str(field string) string {
	var s string
	_ = json.Unmarshal(in[field], &s)
	return s
}

// parseV1 reads what it can of a v1 file. Only a file that is not a JSON
// object at all is an error; parts of the wrong type are left out and named
// in lost.
func parseV1(raw []byte) (st stateV1, lost []string, err error) {
	var top map[string]json.RawMessage
	if err := json.Unmarshal(raw, &top); err != nil {
		return st, nil, fmt.Errorf("parse state.json: %w", err)
	}
	read := func(name string, raw json.RawMessage, v any) bool {
		if len(raw) == 0 || string(raw) == "null" {
			return false
		}
		if json.Unmarshal(raw, v) != nil {
			lost = append(lost, name)
			return false
		}
		return true
	}
	read("version", top["version"], &st.Version)
	read("activeWatchlist", top["activeWatchlist"], &st.ActiveWatchlist)

	var lists []json.RawMessage
	read("watchlists", top["watchlists"], &lists)
	for i, rl := range lists {
		var wl struct {
			ID       string            `json:"id"`
			Name     string            `json:"name"`
			Sections []json.RawMessage `json:"sections"`
		}
		name := fmt.Sprintf("watchlists[%d]", i)
		if !read(name, rl, &wl) {
			continue
		}
		out := Watchlist{ID: wl.ID, Name: wl.Name, Sections: []Section{}}
		for j, rs := range wl.Sections {
			var sec struct {
				Name    string            `json:"name"`
				Symbols []json.RawMessage `json:"symbols"`
			}
			name := fmt.Sprintf("%s.sections[%d]", name, j)
			if !read(name, rs, &sec) {
				continue
			}
			o := Section{Name: sec.Name, Symbols: []WatchSymbol{}}
			for k, ry := range sec.Symbols {
				var sym WatchSymbol
				if read(fmt.Sprintf("%s.symbols[%d]", name, k), ry, &sym) {
					o.Symbols = append(o.Symbols, sym)
				}
			}
			out.Sections = append(out.Sections, o)
		}
		st.Watchlists = append(st.Watchlists, out)
	}

	readLayout := func(name string, raw json.RawMessage) (l layoutV1) {
		var parts map[string]json.RawMessage
		if !read(name, raw, &parts) {
			return l
		}
		read(name+".symbol", parts["symbol"], &l.Symbol)
		read(name+".tf", parts["tf"], &l.TF)
		read(name+".theme", parts["theme"], &l.Theme)
		var inds []json.RawMessage
		read(name+".indicators", parts["indicators"], &inds)
		for i, ri := range inds {
			var in indicatorV1
			if read(fmt.Sprintf("%s.indicators[%d]", name, i), ri, &in) {
				l.Indicators = append(l.Indicators, in)
			}
		}
		return l
	}
	st.Layout = readLayout("layout", top["layout"])
	var saved []json.RawMessage
	read("layouts", top["layouts"], &saved)
	for i, rs := range saved {
		var sl struct {
			ID     string          `json:"id"`
			Name   string          `json:"name"`
			Layout json.RawMessage `json:"layout"`
		}
		name := fmt.Sprintf("layouts[%d]", i)
		if read(name, rs, &sl) {
			st.Layouts = append(st.Layouts, savedLayoutV1{ID: sl.ID, Name: sl.Name, Layout: readLayout(name+".layout", sl.Layout)})
		}
	}
	if a := top["alerts"]; len(a) > 0 && string(a) != "null" {
		st.Alerts = a
	}
	return st, lost, nil
}

// normalizeV1 fills what version 1 filled when it opened a file: symbols in
// OpenBar's names, canonical timeframes, a theme.
func normalizeV1(st *stateV1, mapper *provider.Mapper) {
	normalizeWatchlists(&st.Watchlists, &st.ActiveWatchlist, mapper)
	fix := func(l *layoutV1, symbol string) {
		if l.Symbol == "" {
			l.Symbol = symbol
		}
		if norm, ok := mapper.Normalize(l.Symbol); ok {
			l.Symbol = norm
		}
		if canon, _, ok := provider.ParseTF(l.TF); ok {
			l.TF = canon
		} else {
			l.TF = "1D"
		}
		if l.Theme != "light" {
			l.Theme = "dark"
		}
	}
	fix(&st.Layout, firstSymbol(st.Watchlists))
	for i := range st.Layouts {
		st.Layouts[i].Name = strings.TrimSpace(st.Layouts[i].Name)
		fix(&st.Layouts[i].Layout, st.Layout.Symbol)
	}
}
