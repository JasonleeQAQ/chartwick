package logos

import (
	_ "embed"
	"regexp"
	"strings"
	"sync"

	"chartwick/internal/events"
)

// A plan is where the logo of a symbol is looked for, in this order:
// "file:Name.svg;licence" is a picture of Wikimedia Commons, "site:apple.com"
// the icon of a website, "at:https://…" one address at one of the sites below,
// "none" ends the search.

// own is what is known better than the sources know it: by symbol, without US:,
// looked at by eye.
var own = map[string]string{
	"AMD": "site:ir.amd.com",
	// The service has none of it. The first is named by the company's own page as
	// its picture, the second as its icon.
	"BABA": "at:https://static.alibabagroup.com/static/c33a2ec2-de56-429a-b279-2d6211a83108.png at:https://static.alibabagroup.com/static/favicon.ico",
	"GOOG": "site:google.com", // abc.xyz has the photograph of a toy
	"INTC": "file:Intel_logo_2023.svg;Public_domain",
	"TSM":  "file:Tsmc-text.svg;Public_domain",
	"NFLX": "site:netflix.com",
	"NVDA": "site:developer.nvidia.com",
}

// sites are asked themselves for an "at:"; none has a robots.txt against it.
var sites = []string{"https://static.alibabagroup.com"}

// houses run funds; the first whose name begins that of a fund counts.
var houses = []struct{ begins, plan string }{
	{"State Street", "site:investors.statestreet.com"},
	{"SPDR", "site:investors.statestreet.com"},
	{"iShares", "site:ishares.com"},
	{"Invesco", "site:invesco.com"},
	{"ProShares", "site:proshares.com"},
	{"Roundhill", "site:roundhillinvestments.com"},
	{"Vanguard", "site:vanguard.com"},
	{"Innovator", "site:innovatoretfs.com"},
	{"First Trust", "site:ftportfolios.com"},
	{"FT Vest", "site:ftportfolios.com"},
	{"Direxion", "site:direxion.com"},
	{"Global X", "site:globalxetfs.com"},
	{"Leverage Shares", "site:leverageshares.com"},
	{"WisdomTree", "site:wisdomtree.com"},
	{"VanEck", "site:vaneck.com"},
	{"Defiance", "site:defianceetfs.com"},
	{"GraniteShares", "site:graniteshares.com"},
	{"Tradr", "site:tradretfs.com"},
	{"JPMorgan", "site:jpmorganchase.com"},
	{"Fidelity", "site:fidelity.com"},
	{"Pacer", "site:paceretfs.com"},
	{"PGIM", "site:pgim.com"},
	{"Franklin", "site:franklintempleton.com"},
	{"YieldMax", "site:yieldmaxetfs.com"},
	{"AllianzIM", "site:allianzim.com"},
	{"Goldman Sachs", "site:goldmansachs.com"},
	{"Amplify", "site:amplifyetfs.com"},
	{"Calamos", "site:calamos.com"},
	{"Xtrackers", "site:dws.com"},
	{"T. Rowe Price", "site:troweprice.com"},
	{"Simplify", "site:simplify.us"},
	{"MicroSectors", "site:microsectors.com"},
	{"Harbor", "site:harborcapital.com"},
	{"Schwab", "site:schwab.com"},
	{"Dimensional", "site:dimensional.com"},
	{"Avantis", "site:avantisinvestors.com"},
	{"T-REX", "site:rexshares.com"},
	{"REX", "site:rexshares.com"},
	{"Nuveen", "site:nuveen.com"},
	{"KraneShares", "site:kraneshares.com"},
	{"Capital Group", "site:capitalgroup.com"},
	{"Virtus", "site:virtus.com"},
	{"VictoryShares", "site:vcm.com"},
	{"BNY", "site:bny.com"},
	{"PIMCO", "site:pimco.com"},
	{"John Hancock", "site:johnhancock.com"},
	{"Hartford", "site:hartfordfunds.com"},
	{"ALPS", "site:alpsfunds.com"},
	{"NEOS", "site:neosfunds.com"},
	{"Cambria", "site:cambriafunds.com"},
	{"Janus Henderson", "site:janushenderson.com"},
	{"Sprott", "site:sprott.com"},
	{"Principal", "site:principal.com"},
	{"Grayscale", "site:grayscale.com"},
	{"Bitwise", "site:bitwiseinvestments.com"},
	{"ARK", "site:ark-funds.com"},
	{"21Shares", "site:21shares.com"},
	{"abrdn", "site:abrdn.com"},
	{"Morgan Stanley", "site:morganstanley.com"},
}

//go:embed marks.txt
var markList string

// marks are the plans of companies by the SEC's number, those listed elsewhere
// by symbol.
var marks = sync.OnceValue(func() map[string]string {
	out := map[string]string{}
	for l := range strings.Lines(markList) {
		f := strings.Fields(l)
		if len(f) < 2 || f[0] == "#" {
			continue
		}
		out[f[0]] = strings.Join(f[1:], " ")
	}
	return out
})

// planOf is the plan our own tables have for a symbol, "" where they have none.
func planOf(symbol string) string {
	if !strings.Contains(symbol, ":") { // the keys without are the SEC's numbers
		return ""
	}
	code, us := strings.CutPrefix(symbol, "US:")
	if p := own[code]; p != "" {
		return p
	}
	if !us {
		return marks()[symbol]
	}
	return marks()[events.CIK(code)]
}

// planOfFund goes by the name a fund is listed with.
func planOfFund(name string) string {
	name = strings.TrimPrefix(name, "The ")
	for _, h := range houses {
		if n := len(h.begins); len(name) > n && strings.EqualFold(name[:n], h.begins) && words.FindStringIndex(name[n:]) != nil && !words.MatchString(name[n:n+1]) {
			return h.plan
		}
	}
	return ""
}

// Names looks a symbol up in the lists of shares and of funds.
func Names(share, fund func(symbol string) (string, error)) func(string) (string, bool, error) {
	return func(symbol string) (string, bool, error) {
		if name, err := share(symbol); name != "" || err != nil {
			return name, false, err
		}
		name, err := fund(symbol)
		return name, name != "", err
	}
}

var (
	legal = regexp.MustCompile(`(?i)\b(incorporated|inc|corporation|corp|company|co|limited|ltd|plc|llc|lp|nv|n\.v|sa|s\.a|ag|se|holdings?|group|the|class [a-z]|common stock|ordinary shares|american depositary shares?|ads)\b\.?`)
	words = regexp.MustCompile(`[\p{L}\p{N}]+`)
)

// sameName is whether two names are of one company: all words of the shorter
// begin the longer, legal forms aside.
func sameName(a, b string) bool {
	cut := func(s string) []string {
		s, _, _ = strings.Cut(s, " - ") // "- Class A Common Stock"
		return words.FindAllString(strings.ToLower(legal.ReplaceAllString(s, " ")), -1)
	}
	x, y := cut(a), cut(b)
	if len(x) > len(y) {
		x, y = y, x
	}
	if len(x) == 0 {
		return false
	}
	for i := range x {
		if x[i] != y[i] {
			return false
		}
	}
	return true
}
