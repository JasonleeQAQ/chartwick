package provider

import "strings"

// BuyUnknown is Bar.Buy where the source tells how much of the volume was
// bought, but this bar was kept before the program remembered it. Zero is an
// answer: nothing was.
const BuyUnknown = -1

// TellsBought is whether the source of sym says how much of each bar's volume
// was bought at the ask: Binance does, for its own pairs and perpetuals. For
// all others Bar.Buy says nothing.
func TellsBought(sym string) bool {
	return sym != "" && !strings.Contains(sym, ":") && !IsExpr(sym)
}
