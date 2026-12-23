package provider

import (
	"encoding/json"
	"io/fs"
	"os"
	"regexp"
	"slices"
	"strings"

	"candle/market"

	"chartwick/internal/fsutil"
	"chartwick/internal/symexpr"
)

func writeFileAtomic(path string, data []byte) error { return fsutil.WriteFileAtomic(path, data) }

// symbolRe is what a symbol may look like on the API: exchange prefix,
// colon, ticker; letters, digits and the few marks tickers use.
var symbolRe = regexp.MustCompile(`^[A-Za-z0-9_.!^=&/-]{1,24}(:[A-Za-z0-9_.!^=&/-]{1,32})?$`)

// ValidSymbol is whether s is shaped like a symbol at all, or is an
// expression of symbols.
func ValidSymbol(s string) bool {
	if IsExpr(s) {
		return true
	}
	if strings.ContainsAny(s, "/^") || !symbolRe.MatchString(s) {
		return false
	}
	if strings.Contains(s, "..") || strings.HasPrefix(s, ".") || strings.HasPrefix(s, "/") || strings.HasSuffix(s, "/") {
		return false
	}
	return true
}

// Mapper turns the symbols other charting programs write (AMEX:SPY,
// CME_MINI:NQ1!) into ours (US:SPY, CME:NQ), from seed/symbol_map.json and a
// few rules; ours pass through unchanged.
type Mapper struct {
	m map[string]string
}

// LoadMapper reads symbol_map.json ({"EXCHANGE:SYM": {"symbol": "...", "ok": true}}).
// A missing file gives a mapper with the rules only.
func LoadMapper(path string) (*Mapper, error) {
	return LoadMapperWithFS(path, nil)
}

// LoadMapperWithFS reads symbol_map.json from path if present, falling back to
// seedFS/symbol_map.json if available.
func LoadMapperWithFS(path string, seedFS fs.FS) (*Mapper, error) {
	mp := &Mapper{m: map[string]string{}}
	var data []byte
	var err error
	if path != "" {
		data, err = os.ReadFile(path)
		if err != nil && !os.IsNotExist(err) {
			return nil, err
		}
	}
	if len(data) == 0 && seedFS != nil {
		if b, ferr := fs.ReadFile(seedFS, "symbol_map.json"); ferr == nil {
			data = b
		}
	}
	if len(data) == 0 {
		return mp, nil
	}
	var raw map[string]struct {
		Symbol string `json:"symbol"`
		OK     bool   `json:"ok"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, err
	}
	for tv, e := range raw {
		if e.OK && e.Symbol != "" {
			mp.m[strings.ToUpper(tv)] = e.Symbol
		}
	}
	return mp, nil
}

// Known reports whether tv is in the seed map and what it maps to; skipped
// (ok:false) entries are not known.
func (mp *Mapper) Known(tv string) (string, bool) {
	if mp == nil {
		return "", false
	}
	s, ok := mp.m[strings.ToUpper(tv)]
	return s, ok
}

var usExchanges = []string{"NASDAQ", "NYSE", "AMEX", "ARCA", "NYSEARCA", "BATS", "CBOE", "OTC", "NYSEAMERICAN"}
var cmeExchanges = []string{"CME", "CME_MINI", "CBOT", "CBOT_MINI", "COMEX", "COMEX_MINI", "NYMEX", "NYMEX_MINI"}

func isIndex(id string) bool {
	return slices.ContainsFunc(market.Indices, func(in market.Instrument) bool { return in.ID == id })
}

func isFuture(id string) bool {
	return market.IsNextFuture(id) || slices.ContainsFunc(market.Futures, func(in market.Instrument) bool { return in.ID == id })
}

// Normalize returns OpenBar's ID for s, or false if s is not a symbol.
func (mp *Mapper) Normalize(s string) (string, bool) {
	s = strings.TrimSpace(s)
	if e := exprOf(s); e != nil {
		e, ok := e.Map(mp.Normalize)
		if !ok || len(e.String()) > symexpr.MaxLen {
			return "", false
		}
		return e.String(), true
	}
	if !ValidSymbol(s) {
		return "", false
	}
	if v, ok := mp.Known(s); ok {
		return v, true
	}
	prefix, code, found := strings.Cut(s, ":")
	if !found {
		return s, true // Binance pairs have no prefix: BTCUSDT
	}
	up := strings.ToUpper(prefix)
	ucode := strings.ToUpper(code)
	switch {
	case up == "US":
		return "US:" + ucode, true
	case up == "TVC" || up == "SP" || up == "DJ" || up == "NASDAQ" && strings.HasPrefix(ucode, "IXIC"):
		for _, pre := range []string{"TVC:", "CBOE:"} {
			if isIndex(pre + ucode) {
				return pre + ucode, true
			}
		}
		if up == "TVC" {
			return "TVC:" + ucode, true
		}
	case slices.Contains(cmeExchanges, up):
		if root, ok := strings.CutSuffix(ucode, "2!"); ok { // the second month, which not every contract has here
			return "CME:" + root + "2!", true
		}
		root := strings.TrimRight(ucode, "0123456789!")
		if isFuture("CME:" + root) {
			return "CME:" + root, true
		}
		return "CME:" + ucode, true
	case up == "CRYPTO" || up == "COINBASE":
		return "BITSTAMP:" + ucode, true
	case up == "BINANCE":
		return ucode, true
	case up == "HKEX" && len(ucode) < 5 && strings.Trim(ucode, "0123456789") == "":
		return "HKEX:" + strings.Repeat("0", 5-len(ucode)) + ucode, true
	}
	if slices.Contains(usExchanges, up) {
		if up == "CBOE" && isIndex("CBOE:"+ucode) {
			return "CBOE:" + ucode, true
		}
		// Yahoo writes share classes with a dash: BRK.B is BRK-B.
		return "US:" + strings.ReplaceAll(ucode, ".", "-"), true
	}
	return s, true
}
