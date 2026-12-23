package provider

import (
	"strings"

	"candle/market"
)

// usVenueNames are the codes of Nasdaq's list for where a security is listed.
var usVenueNames = map[string]string{"Q": "Nasdaq", "N": "NYSE", "A": "NYSE American", "P": "NYSE Arca", "Z": "Cboe BZX", "V": "IEX"}

// usVenues reads from Nasdaq's list where each symbol is listed.
func usVenues(data []byte) map[string]string {
	out := map[string]string{}
	for l := range strings.Lines(string(data)) {
		f := strings.SplitN(l, "|", 5)
		if len(f) < 5 {
			continue
		}
		if name := usVenueNames[f[3]]; name != "" {
			out["US:"+strings.ReplaceAll(f[1], ".", "-")] = name
		}
	}
	return out
}

// venue is the exchange a US symbol is listed on, "" if there is none, and
// whether the list of them is there to tell.
func (s *searcher) venue(sym string) (string, bool) {
	if !market.IsUSStock(sym) {
		return "", false
	}
	s.loadUS()
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.venues[sym], len(s.venues) > 0
}

var usPrefixes = map[string]string{
	"Nasdaq": "NASDAQ:", "NYSE": "NYSE:", "NYSE American": "AMEX:", "NYSE Arca": "AMEX:", "Cboe BZX": "CBOE:",
}

var futurePrefixes = map[string]string{
	"YM": "CBOT_MINI:", "MYM": "CBOT_MINI:", "GC": "COMEX:", "SI": "COMEX:", "MGC": "COMEX_MINI:", "CL": "NYMEX:", "MCL": "NYMEX_MINI:",
}

// TickerOf writes a symbol with the prefix of its exchange; one that has no
// other name keeps OpenBar's.
func TickerOf(sym, venue string) string {
	prefix, code, found := strings.Cut(sym, ":")
	switch {
	case IsExpr(sym):
	case !found:
		return "BINANCE:" + sym
	case prefix == "US" && usPrefixes[venue] != "":
		return usPrefixes[venue] + strings.ReplaceAll(code, "-", ".")
	case isFuture(sym):
		code, month := strings.CutSuffix(code, "2!")
		nth := "1!"
		if month {
			nth = "2!"
		}
		if p := futurePrefixes[code]; p != "" {
			return p + code + nth
		}
		return "CME_MINI:" + code + nth
	case prefix == "HKEX" && len(code) == 5 && strings.Trim(code, "0123456789") == "":
		return "HKEX:" + strings.TrimLeft(code, "0")
	case sym == "TVC:SPX":
		return "SP:SPX"
	case sym == "TVC:DJI":
		return "DJ:DJI"
	case sym == "TVC:IXIC":
		return "NASDAQ:IXIC"
	case sym == "CBOE:VIX":
		return "TVC:VIX"
	}
	return sym
}
