// Package indicators compiles, executes, and caches Pine Script
// indicators (the library's, two of OpenBar's, and the user's) on the server.
package indicators

import (
	"fmt"
	"io/fs"
	"strings"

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
	Kind      string      `json:"kind"` // "builtin" | "upstream" | "user"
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
	source string
	script *pine.Script
	// lower: it estimates from smaller bars, and the page says from which
	lower bool
	// bars: it is run on that many at least
	bars int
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

func loadCatalog(upstreamFS fs.FS, has []string) ([]*catalogEntry, map[string]*catalogEntry) {
	var list []*catalogEntry
	byID := map[string]*catalogEntry{}

	add := func(id, name, short, category, kind, alias, src string) {
		s, err := compile(src, nil)
		if err != nil {
			// Skip broken optional entry gracefully; log would be noisy in tests.
			return
		}
		if name == "" {
			name = s.Title
		}
		if short == "" {
			short = s.Short
			if short == "" {
				short = name
			}
		}
		pane := "separate"
		if s.Overlay {
			pane = "overlay"
		}
		entry := &catalogEntry{
			info: IndicatorInfo{
				ID:       id,
				Name:     name,
				Short:    short,
				Category: category,
				Kind:     kind,
				Alias:    alias,
				Pane:     pane,
				Inputs:   extractInputSpecs(s, nil, nil),
				Scan:     scannable(s),
			},
			source: src,
			script: s,
		}
		list = append(list, entry)
		byID[id] = entry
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

	return withLibrary(list, byID, has), byID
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
