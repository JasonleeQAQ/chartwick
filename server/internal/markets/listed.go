package markets

import (
	_ "embed"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"

	"candle/market"

	"chartwick/internal/events"
)

// Listed is a common stock or a fund listed in New York.
type Listed struct {
	Symbol string // "US:BRK-B"
	Name   string
	Venue  string // "NASDAQ", "NYSE", "AMEX"
	Kind   string // of a fund, as FundKind has it; "" for a stock
}

var venues = map[string]string{"Q": "NASDAQ", "N": "NYSE", "A": "AMEX", "P": "ARCA", "Z": "CBOE", "V": "IEX"}

// Notes and preferred shares stand in Nasdaq's list as stocks do.
var noStock = regexp.MustCompile(`(?i)\b(ETNs?|notes?|debentures?|preferred|preference|TruPS|subordinated|warrants?|rights?|due \d{4})\b|\d%`)

// Stocks reads the common stocks from Nasdaq's list of everything traded.
func Stocks(data []byte) ([]Listed, error) { return listed(data, false) }

// Funds reads the exchange-traded funds from the same list.
func Funds(data []byte) ([]Listed, error) { return listed(data, true) }

func listed(data []byte, funds bool) ([]Listed, error) {
	all, err := market.ParseUSList(data)
	if err != nil {
		return nil, err
	}
	names := make(map[string]string, len(all))
	for _, in := range all {
		names[in.Code] = in.Name
	}
	var out []Listed
	for l := range strings.Lines(string(data)) {
		f := strings.SplitN(l, "|", 9)
		if len(f) < 9 || (f[5] == "Y") != funds || f[7] != "N" {
			continue
		}
		code := strings.ReplaceAll(f[1], ".", "-")
		name, ok := names[code]
		if !ok || !funds && noStock.MatchString(f[2]) {
			continue
		}
		l := Listed{Symbol: "US:" + code, Name: strings.Clone(name), Venue: venues[f[3]]}
		if funds {
			l.Kind = FundKind(f[2])
		}
		out = append(out, l)
	}
	return out, nil
}

// Class is what is known of a company besides its prices.
type Class struct {
	Sector   string // one of the eleven ids of sectors.txt, "" for unknown
	Industry string
	Index    string // "500", "400" or "600": the S&P index it is in
	CIK      int    // the SEC's number, 0 for unknown
	rank     int    // in sectors.txt, about by size
}

// sectors.txt is made by scripts/us-sectors.py, of Wikipedia's lists of the
// S&P indices for the most part.
//
//go:embed sectors.txt
var sectorList string

var classes = sync.OnceValue(func() map[string]Class {
	out := map[string]Class{}
	for l := range strings.Lines(sectorList) {
		f := strings.Split(strings.TrimSpace(l), "|")
		if len(f) != 5 || strings.HasPrefix(l, "#") {
			continue
		}
		cik, _ := strconv.Atoi(f[4])
		out[f[0]] = Class{Sector: f[1], Industry: f[2], Index: f[3], CIK: cik, rank: len(out) + 1}
	}
	return out
})

func codeOf(symbol string) string { return strings.TrimPrefix(symbol, "US:") }

// classOf is what the lists have of a symbol; a class of shares they do not
// have is of the sector of the company's other one.
func classOf(symbol string) Class {
	code := codeOf(symbol)
	c, ok := classes()[code]
	if stem, letter, two := strings.Cut(code, "-"); two && (!ok || c.Industry == "") {
		other := "A"
		if letter == "A" {
			other = "B"
		}
		if o, ok := classes()[stem+"-"+other]; ok {
			c.Sector, c.Industry, c.CIK = o.Sector, o.Industry, o.CIK
		}
	}
	if c.CIK == 0 {
		c.CIK, _ = strconv.Atoi(events.CIK(code))
	}
	return c
}

// CIK is the SEC's number of a symbol's company, 0 where it is not known.
func CIK(symbol string) int { return classOf(symbol).CIK }

// Classified are the codes that have a sector, the largest first.
func Classified() []string {
	all := classes()
	out := slices.Collect(maps.Keys(all))
	slices.SortFunc(out, func(a, b string) int { return all[a].rank - all[b].rank })
	return out
}
