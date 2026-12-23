// Package library holds Chartwick's own indicator scripts: one Pine file per
// indicator under pine/, written from the public formula named in its header.
package library

import (
	"cmp"
	"embed"
	"fmt"
	"io/fs"
	"slices"
	"strconv"
	"strings"
	"sync"
)

//go:embed pine/*.pine
var files embed.FS

// Categories in the order the catalog shows them.
var Categories = []string{
	"moving averages", "bands & channels", "trend", "oscillators", "momentum", "volatility",
	"volume", "breadth & calendar", "patterns", "financials", "strategies", "other",
}

// What a script may need beyond the chart's own bars.
const (
	NeedsSymbol     = "security_symbol" // request.security on another symbol
	NeedsLowerTF    = "lower_tf"        // request.security_lower_tf
	NeedsDerivs     = "derivs"          // open interest, funding, … as symbols: see docs/ENGINE-GAPS.md
	NeedsVisible    = "visible_range"   // chart.left_visible_bar_time
	NeedsEvents     = "events"          // request.dividends, request.splits, request.earnings
	NeedsFinancials = "financials"      // request.financial
	NeedsCoins      = "coins"           // request.financial of a coin: COIN_FEES, …
	NeedsEconomy    = "economy"         // request.economic
	NeedsTargets    = "targets"         // syminfo.target_price_…
)

var knownNeeds = []string{NeedsSymbol, NeedsLowerTF, NeedsDerivs, NeedsVisible, NeedsEvents, NeedsFinancials, NeedsCoins, NeedsEconomy, NeedsTargets}

// Entry is one indicator of the library.
type Entry struct {
	ID       string // also the file's name
	NameEN   string
	NameZH   string
	Short    string
	Category string
	Aliases  string // search words, English and Chinese
	DescEN   string
	DescZH   string
	Formula  string
	Source   string   // public reference of the formula
	Needs    []string // data the engine may not have yet
	Bars     int      // it is run on that many at least, for one whose first value comes late
	Pine     string   // the whole script, header included
}

// Strategy tells a strategy from an indicator.
func (e Entry) Strategy() bool { return e.Category == "strategies" }

var load = sync.OnceValues(func() ([]Entry, map[string]int) {
	names, err := fs.Glob(files, "pine/*.pine")
	if err != nil {
		panic(err)
	}
	list := make([]Entry, 0, len(names))
	for _, name := range names {
		src, err := files.ReadFile(name)
		if err != nil {
			panic(err)
		}
		e, err := Parse(string(src))
		if err != nil {
			panic(fmt.Sprintf("%s: %v", name, err)) // the test keeps this from shipping
		}
		list = append(list, e)
	}
	slices.SortFunc(list, func(a, b Entry) int {
		return cmp.Or(
			cmp.Compare(slices.Index(Categories, a.Category), slices.Index(Categories, b.Category)),
			cmp.Compare(strings.ToLower(a.NameEN), strings.ToLower(b.NameEN)),
		)
	})
	byID := make(map[string]int, len(list))
	for i, e := range list {
		byID[e.ID] = i
	}
	return list, byID
})

// All is every indicator, by category and then by name. The slice is the caller's.
func All() []Entry {
	list, _ := load()
	return slices.Clone(list)
}

// Get finds an indicator by its id.
func Get(id string) (Entry, bool) {
	list, byID := load()
	i, ok := byID[id]
	if !ok {
		return Entry{}, false
	}
	return list[i], true
}

// Parse reads the //@ header of a script. Every field but needs and bars is required.
func Parse(src string) (Entry, error) {
	e := Entry{Pine: src}
	fields := map[string]*string{
		"id": &e.ID, "name.en": &e.NameEN, "name.zh": &e.NameZH, "short": &e.Short, "category": &e.Category,
		"aliases": &e.Aliases, "desc.en": &e.DescEN, "desc.zh": &e.DescZH, "formula": &e.Formula, "source": &e.Source,
	}
	for line := range strings.Lines(src) {
		rest, ok := strings.CutPrefix(strings.TrimSpace(line), "//@")
		if !ok {
			break
		}
		key, val, _ := strings.Cut(rest, " ")
		val = strings.TrimSpace(val)
		if strings.HasPrefix(key, "version") {
			continue
		}
		if key == "needs" {
			e.Needs = strings.Fields(strings.ReplaceAll(val, ",", " "))
			for _, n := range e.Needs {
				if !slices.Contains(knownNeeds, n) {
					return e, fmt.Errorf("unknown need %q", n)
				}
			}
			continue
		}
		if key == "bars" {
			var err error
			if e.Bars, err = strconv.Atoi(val); err != nil || e.Bars <= 0 {
				return e, fmt.Errorf("header //@bars is no number of bars: %q", val)
			}
			continue
		}
		p := fields[key]
		if p == nil {
			return e, fmt.Errorf("unknown header //@%s", key)
		}
		if *p != "" {
			return e, fmt.Errorf("header //@%s given twice", key)
		}
		*p = val
	}
	for key, p := range fields {
		if *p == "" {
			return e, fmt.Errorf("header //@%s is missing", key)
		}
	}
	if !slices.Contains(Categories, e.Category) {
		return e, fmt.Errorf("unknown category %q", e.Category)
	}
	return e, nil
}
