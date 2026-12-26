package state

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"chartwick/internal/provider"
)

type seedMapEntry struct {
	Symbol string `json:"symbol"`
	OK     bool   `json:"ok"`
}

// seedState is the state of a first start and the symbol to open.
func seedState(cfg Config) (State, string) {
	fallback := State{
		Version:         CurrentVersion,
		ActiveWatchlist: "default",
		Watchlists: []Watchlist{{
			ID:   "default",
			Name: "Watchlist",
			Sections: []Section{{
				Name: "DEFAULT",
				Symbols: []WatchSymbol{
					{Symbol: "TVC:SPX", Display: "SPX"},
					{Symbol: "US:SPY", Display: "SPY"},
					{Symbol: "US:QQQ", Display: "QQQ"},
					{Symbol: "BITSTAMP:BTCUSD", Display: "BTCUSD"},
				},
			}},
		}},
		Prefs: seedPrefs(),
	}
	const spx = "TVC:SPX"

	readSeedFile := func(name string) ([]byte, error) {
		if cfg.SeedDir != "" {
			if b, err := os.ReadFile(filepath.Join(cfg.SeedDir, name)); err == nil {
				return b, nil
			}
		}
		if cfg.SeedFS != nil {
			return fs.ReadFile(cfg.SeedFS, name)
		}
		return nil, os.ErrNotExist
	}

	symMap := map[string]seedMapEntry{}
	if data, err := readSeedFile("symbol_map.json"); err == nil {
		var raw map[string]seedMapEntry
		if json.Unmarshal(data, &raw) == nil {
			for k, v := range raw {
				symMap[strings.ToUpper(k)] = v
			}
		}
	}

	if len(cfg.OwnList) > 0 {
		st, symbol, skipped := seedList(cfg.OwnList, symMap, cfg.Mapper)
		err := errors.New("no symbol in it")
		if symbol != "" {
			err = validateWatchlists(st.Watchlists, nil)
		}
		if err == nil {
			if len(skipped) > 0 {
				cfg.Problem(fmt.Errorf("no symbol, left out: line %s", strings.Join(skipped, ", ")))
			}
			return st, symbol
		}
		cfg.Problem(err)
	}
	wlBytes, err := readSeedFile("watchlist.txt")
	if err != nil {
		return fallback, spx
	}
	if st, symbol, _ := seedList(wlBytes, symMap, cfg.Mapper); symbol != "" {
		return st, symbol
	}
	return fallback, spx
}

// seedList reads a watchlist.txt: the state with its first list, the symbol to
// open, "" where it has none, and the numbers of the lines that are no symbol.
func seedList(data []byte, symMap map[string]seedMapEntry, mapper *provider.Mapper) (State, string, []string) {
	var skipped []string
	var sections []Section
	curIdx := -1
	wlName := "Watchlist"
	inMainList := false
	seenList := false
	seenSym := map[string]bool{}

	sc := bufio.NewScanner(bytes.NewReader(data))
	for n := 1; sc.Scan(); n++ {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "## ") {
			// Take the first active/custom watchlist as the default watchlist.
			if seenList {
				break
			}
			seenList = true
			inMainList = true
			if n := extractListName(line); n != "" {
				wlName = n
			}
			continue
		}
		if strings.HasPrefix(line, "###") {
			if !inMainList {
				continue
			}
			name := strings.TrimSpace(strings.TrimPrefix(line, "###"))
			sections = append(sections, Section{Name: name, Symbols: []WatchSymbol{}})
			curIdx = len(sections) - 1
			continue
		}
		if strings.HasPrefix(line, "#") {
			continue
		}
		if !inMainList {
			inMainList = true
		}

		// Names as other programs write them become ours; skip ok:false.
		upper := strings.ToUpper(line)
		var ob string
		if entry, ok := symMap[upper]; ok {
			if !entry.OK || entry.Symbol == "" {
				continue
			}
			ob = entry.Symbol
		} else if norm, ok := mapper.Normalize(line); ok {
			ob = norm
		} else {
			skipped = append(skipped, strconv.Itoa(n))
			continue
		}

		if seenSym[ob] {
			continue
		}
		seenSym[ob] = true

		if curIdx < 0 {
			sections = append(sections, Section{Name: "WATCHLIST", Symbols: []WatchSymbol{}})
			curIdx = 0
		}
		sections[curIdx].Symbols = append(sections[curIdx].Symbols, WatchSymbol{
			Symbol:  ob,
			Display: provider.ShortName(ob),
		})
	}

	// Drop empty sections if any.
	nonEmpty := sections[:0]
	for _, sec := range sections {
		if len(sec.Symbols) > 0 {
			nonEmpty = append(nonEmpty, sec)
		}
	}
	if len(nonEmpty) == 0 {
		return State{}, "", skipped
	}

	defaultSym := "TVC:SPX"
	if !seenSym[defaultSym] {
		defaultSym = nonEmpty[0].Symbols[0].Symbol
	}
	return State{
		Version:         CurrentVersion,
		ActiveWatchlist: "default",
		Watchlists: []Watchlist{{
			ID:       "default",
			Name:     wlName,
			Sections: nonEmpty,
		}},
		Prefs: seedPrefs(),
	}, defaultSym, skipped
}

func seedPrefs() Prefs { return Prefs{"theme": json.RawMessage(`"dark"`)} }

func extractListName(header string) string {
	const key = "name='"
	i := strings.Index(header, key)
	if i < 0 {
		return ""
	}
	rest := header[i+len(key):]
	j := strings.IndexByte(rest, '\'')
	if j <= 0 {
		return ""
	}
	return rest[:j]
}
