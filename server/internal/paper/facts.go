package paper

import (
	"strings"

	"chartwick/internal/provider"
)

// PointOf is what one point of price of a symbol is worth, 1 for all but futures.
func PointOf(symbol string) float64 { return provider.PointOf(symbol) }

// factsOf is what info tells the engine; Rate is still to be found.
func factsOf(info provider.Info) Facts {
	f := Facts{Class: info.Kind, Currency: currency(info.Currency), Tick: 0.01, Point: PointOf(info.Symbol)}
	if info.Tick != nil && good(*info.Tick) {
		f.Tick = *info.Tick
	}
	if f.Currency == "" {
		f.Currency = "USD"
	}
	return f
}

// currency takes the dollar coins for dollars.
func currency(c string) string {
	switch c = strings.ToUpper(c); c {
	case "USDT", "USDC", "FDUSD", "TUSD", "BUSD":
		return "USD"
	}
	return c
}

// Currencies are what an account can be kept in.
var Currencies = []string{"USD", "EUR", "GBP", "JPY", "CNY", "HKD", "CHF", "AUD", "CAD", "NZD"}
