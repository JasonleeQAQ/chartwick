// Package indicators compiles, executes, and caches Pine Script
// indicators (the library's, two of OpenBar's, and the user's) on the server.
package indicators

import (
	"cmp"
	"fmt"
	"io/fs"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"

	"candle/lang"
	"candle/pine"
)

func init() {
	// Ensure Pine compile/runtime messages are reported in English.
	lang.Set("en")
}

// IndicatorInfo describes an indicator returned by GET /api/indicators.
type IndicatorInfo struct {
	ID        string      `json:"id"`
	Name      string      `json:"name"`
	Short     string      `json:"short"`
	Category  string      `json:"category"`
	Kind      string      `json:"kind"` // "builtin" | "upstream" | "extra" | "user"
	Alias     string      `json:"alias,omitempty"`
	Pane      string      `json:"pane"` // "overlay" | "separate"
	Inputs    []InputSpec `json:"inputs"`
	UpdatedAt int64       `json:"updatedAt,omitempty"`
	Error     string      `json:"error,omitempty"`
	ErrorZh   string      `json:"errorZh,omitempty"` // the same in Chinese
	Scan      bool        `json:"scan,omitempty"`    // it can be run over many symbols, see Scans
	*LibraryMeta
}

type catalogEntry struct {
	info   IndicatorInfo
	source string // compiled anew when it is first run: few of them ever are
	works  bool
	// lower: it estimates from smaller bars, and the page says from which
	lower bool
	// bars: it is run on that many at least
	bars int
}

// A catalog is the list as it is shown, and every script that can be run.
type catalog struct {
	list []*catalogEntry
	byID map[string]*catalogEntry
}

type upstreamShippedDef struct {
	file     string
	name     string
	short    string
	category string
	alias    string
}

// Indicators shipped with OpenBar (upstream/work/indicators).
var upstreamShipped = []upstreamShippedDef{
	{"smc", "Smart Money Concepts (SMC)", "SMC", "Patterns", "SMC Smart Money Concepts BOS CHoCH FVG Order Block 聪明钱"},
	{"chan", "Chan Theory (缠论)", "Chan", "Patterns", "Chan Theory chanlun 缠论 分型 笔 线段 中枢"},
}

func loadCatalog(upstreamFS fs.FS, has []string) catalog {
	var list []*catalogEntry
	add := func(id, name, short, category, kind, alias, src string) {
		list = append(list, &catalogEntry{
			info:   IndicatorInfo{ID: id, Name: name, Short: short, Category: category, Kind: kind, Alias: alias, Scan: true},
			source: src,
		})
	}

	// Two scripts of OpenBar's that the library has no like of.
	if upstreamFS != nil {
		for _, ob := range upstreamShipped {
			data, err := fs.ReadFile(upstreamFS, ob.file+".pine")
			if err != nil {
				continue
			}
			add("upstream:"+ob.file, ob.name, ob.short, ob.category, "upstream", ob.alias, string(data))
		}
	}

	list = append(list, ofLibrary(has)...)
	compileAll(list)
	byID := make(map[string]*catalogEntry, len(list))
	for i, e := range list {
		if !e.works {
			list[i] = nil // the tests of the scripts report it
		} else {
			byID[e.info.ID] = e
		}
	}
	return catalog{slices.DeleteFunc(list, func(e *catalogEntry) bool { return e == nil }), byID}
}

// compileAll compiles the entries once, on every processor, for what the
// catalog says of them.
func compileAll(list []*catalogEntry) {
	var next atomic.Int64
	var all sync.WaitGroup
	for range min(runtime.GOMAXPROCS(0), len(list)) {
		all.Go(func() {
			for i := int(next.Add(1)) - 1; i < len(list); i = int(next.Add(1)) - 1 {
				e := list[i]
				s, err := guarded(e.source, pine.Options{})
				if err != nil {
					continue
				}
				e.works = true
				e.info.Name = cmp.Or(e.info.Name, s.Title)
				e.info.Short = cmp.Or(e.info.Short, s.Short, e.info.Name)
				e.info.Pane = "separate"
				if s.Overlay {
					e.info.Pane = "overlay"
				}
				e.info.Inputs = extractInputSpecs(s, nil, nil)
				e.info.Scan = e.info.Scan && scannable(s)
			}
		})
	}
	all.Wait()
}

// MatchQuery reports whether info matches a case-insensitive search query.
func MatchQuery(info IndicatorInfo, q string) bool {
	q = strings.ToLower(strings.TrimSpace(q))
	if q == "" {
		return true
	}
	hay := strings.ToLower(fmt.Sprintf("%s %s %s %s %s", info.ID, info.Name, info.Short, info.Category, info.Alias))
	for field := range strings.FieldsSeq(q) {
		if !strings.Contains(hay, field) {
			return false
		}
	}
	return true
}
