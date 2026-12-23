package indicators

import (
	"slices"

	"chartwick/internal/indicators/library"
)

// LibraryMeta is what the catalog tells about an indicator of our own library
// beyond the fields every indicator has.
type LibraryMeta struct {
	NameZH  string `json:"nameZh,omitempty"`
	Desc    string `json:"desc,omitempty"`
	DescZH  string `json:"descZh,omitempty"`
	Formula string `json:"formula,omitempty"`
	Ref     string `json:"ref,omitempty"` // public reference of the formula
}

// engineHas are the library.Needs* that storeData and the page serve. A script that needs
// anything else stays out of the catalog, so that nothing dead is offered.
func engineHas(cfg Config) []string {
	has := []string{library.NeedsSymbol, library.NeedsLowerTF, library.NeedsVisible}
	if cfg.Derivs != nil {
		has = append(has, library.NeedsDerivs)
	}
	if cfg.Events != nil {
		has = append(has, library.NeedsEvents)
	}
	if cfg.Company != nil {
		has = append(has, library.NeedsFinancials)
	}
	if cfg.Economy != nil {
		has = append(has, library.NeedsEconomy)
	}
	return has
}

var libraryCategories = map[string]string{
	"moving averages": "Moving Averages", "bands & channels": "Channels", "trend": "Trend", "oscillators": "Oscillators",
	"momentum": "Momentum", "volatility": "Volatility", "volume": "Volume", "breadth & calendar": "Breadth & Calendar",
	"patterns": "Patterns", "financials": "Financials", "strategies": "Strategies", "other": "Other",
}

// withLibrary adds the library as "lib:<id>".
func withLibrary(list []*catalogEntry, byID map[string]*catalogEntry, has []string) []*catalogEntry {
	var lib []*catalogEntry
	for _, e := range library.All() {
		if slices.ContainsFunc(e.Needs, func(n string) bool { return !slices.Contains(has, n) }) {
			continue
		}
		s, err := compile(e.Pine, nil)
		if err != nil {
			continue // the library's own tests report it
		}
		pane := "separate"
		if s.Overlay {
			pane = "overlay"
		}
		entry := &catalogEntry{
			info: IndicatorInfo{
				ID: "lib:" + e.ID, Name: e.NameEN, Short: e.Short, Category: libraryCategories[e.Category], Kind: "builtin",
				Alias: e.NameZH + " " + e.Aliases, Pane: pane, Inputs: extractInputSpecs(s, nil, nil),
				Scan:        scannable(s) && !slices.ContainsFunc(e.Needs, func(n string) bool { return n != library.NeedsSymbol }),
				LibraryMeta: &LibraryMeta{NameZH: e.NameZH, Desc: e.DescEN, DescZH: e.DescZH, Formula: e.Formula, Ref: e.Source},
			},
			source: e.Pine,
			script: s,
			lower:  slices.Contains(e.Needs, library.NeedsLowerTF),
			bars:   e.Bars,
		}
		lib = append(lib, entry)
		byID[entry.info.ID] = entry
	}
	return append(list, lib...)
}
