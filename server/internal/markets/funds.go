package markets

import "regexp"

// A kind of fund goes by words of its name: no free source has the asset
// class of all funds. The first that fits counts.
var fundKinds = []struct {
	id           string
	fits, unless *regexp.Regexp // unless is nil for none
}{
	{
		"leveraged",
		regexp.MustCompile(`(?i)(\b|-)[1-4](\.\d+)?(x\b|\?)|\bultra(pro|short)\b|\b(bull|bear|inverse|leveraged)\b|^proshares (trust )?(short|ultra)\b`),
		regexp.MustCompile(`(?i)\bultrashort (bond|income|duration|treasur|muni|gov|term|corp)`),
	},
	{
		"options",
		regexp.MustCompile(`(?i)\b(buffer(ed)?|covered call|options?|premium income|buywrite|yieldmax|defined (outcome|income|protection)|0dte|autocallable|income boost|dual directional|laddered|protection|put-?write|collared|hedged equity|floor|barrier|yieldboost|weeklypay|target income|structured outcome|accelerated|uncapped)\b`),
		regexp.MustCompile(`(?i)\binflation[ -]protection\b`),
	},
	{
		"coins",
		regexp.MustCompile(`(?i)\b(bitcoin|ether|ethereum|solana|xrp|dogecoin|doge|crypto\w*|litecoin|cardano|avalanche|chainlink|polkadot|hyperliquid|sui|hedera|bnb|stellar|digital assets?)\b`),
		nil,
	},
	{
		"commodities",
		regexp.MustCompile(`(?i)\b(gold|silver|oil|copper|commodit\w+|platinum|palladium|uranium|natural gas|gasoline|agricultur\w+|metals?|brent|corn|wheat|soybeans?|sugar)\b`),
		regexp.MustCompile(`(?i)\b(miners?|mining|producers?|equity|equities|explor\w+|services|companies|stocks?|infrastructure|turbines|electrification|battery|nuclear)\b`),
	},
	{
		"bonds",
		regexp.MustCompile(`(?i)\b(bonds?|treasur\w+|municipals?|muni|credit|corporates?|aggregate|fixed[ -]income|duration|clos?|mortgage\w*|t-?bills?|loans?|ibonds|bulletshares|tips|inflation[ -]protected|mbs|floating rate|preferred|maturity|money market|ultra[ -]?short|short[ -]term|high yield|investment grade|securitized|asset[ -]backed|core plus|total return|strategic income|multisector income|sofr|government)\b`),
		regexp.MustCompile(`(?i)\bhigh yield (equity|dividend|stock)|\bcarbon credit`),
	},
}

// FundKind is what a fund holds, by its name: "leveraged", "options" (income
// from options and buffers), "coins", "commodities", "bonds", or "equity" for
// all others.
func FundKind(name string) string {
	for _, k := range fundKinds {
		if k.fits.MatchString(name) && (k.unless == nil || !k.unless.MatchString(name)) {
			return k.id
		}
	}
	return "equity"
}

const (
	// Of 1,500 funds the middle one trades 0.7% of its size on an average day.
	fundTraded = 0.007
	// Below this the size is not the fund's: the quote source still has the
	// shares of the company that had the code before (FB, TRIO, UN). Real funds
	// this quiet were small, and lose no more than the number.
	fundQuiet = 0.0005
)

// fundSize is the price times the shares of a fund, or 0 and "unsure" when so
// little of it is traded that the shares must be another's.
func fundSize(q Quote) (float64, string) {
	if q.Cap > 0 && q.AvgVolume*q.Price < q.Cap*fundQuiet {
		return 0, "unsure"
	}
	return q.Cap, ""
}

// weight orders the quotes for the table. A fund without a size counts by what
// is traded of it: the source has none for GLD, one of the largest.
func (s *Store) weight(q Quote) float64 {
	if s.twin == nil {
		return q.Cap
	}
	if size, _ := fundSize(q); size > 0 {
		return size
	}
	return q.AvgVolume * q.Price / fundTraded
}
