package paper

import (
	"strings"

	"chartwick/internal/provider"
)

// What one point of price is worth per contract, from the exchanges'
// contract specifications.
var points = map[string]float64{
	"CME:NQ": 20, "CME:MNQ": 2, "CME:ES": 50, "CME:MES": 5, "CME:YM": 5, "CME:MYM": 0.5, "CME:RTY": 50, "CME:M2K": 5,
	"CME:GC": 100, "CME:MGC": 10, "CME:SI": 5000, "CME:CL": 1000, "CME:MCL": 100,

	"SHFE:rb": 10, "SHFE:hc": 10, "SHFE:cu": 5, "SHFE:al": 5, "SHFE:zn": 5, "SHFE:pb": 5, "SHFE:ni": 1, "SHFE:sn": 1,
	"SHFE:au": 1000, "SHFE:ag": 15, "SHFE:ru": 10, "SHFE:fu": 10, "SHFE:bu": 10, "SHFE:sp": 10, "SHFE:ss": 5, "SHFE:ao": 20, "SHFE:br": 5, "SHFE:ad": 10, "SHFE:op": 40,
	"INE:sc": 1000, "INE:nr": 10, "INE:lu": 10, "INE:bc": 5, "INE:ec": 50,
	"DCE:i": 100, "DCE:j": 100, "DCE:jm": 60, "DCE:m": 10, "DCE:y": 10, "DCE:p": 10, "DCE:c": 10, "DCE:cs": 10, "DCE:a": 10, "DCE:b": 10,
	"DCE:l": 5, "DCE:v": 5, "DCE:pp": 5, "DCE:eg": 10, "DCE:eb": 5, "DCE:pg": 20, "DCE:lh": 16, "DCE:jd": 10, "DCE:rr": 10, "DCE:bz": 30, "DCE:lg": 90,
	"CZCE:SR": 10, "CZCE:CF": 5, "CZCE:TA": 5, "CZCE:MA": 10, "CZCE:RM": 10, "CZCE:OI": 10, "CZCE:FG": 20, "CZCE:SA": 20, "CZCE:SH": 30,
	"CZCE:PX": 5, "CZCE:PF": 5, "CZCE:PR": 15, "CZCE:PL": 20, "CZCE:UR": 20, "CZCE:SF": 5, "CZCE:SM": 5, "CZCE:AP": 10, "CZCE:CJ": 5, "CZCE:PK": 5,
	"CFFEX:IF": 300, "CFFEX:IH": 300, "CFFEX:IC": 200, "CFFEX:IM": 200, "CFFEX:TS": 20000, "CFFEX:TF": 10000, "CFFEX:T": 10000, "CFFEX:TL": 10000,
	"GFEX:si": 5, "GFEX:ps": 3, "GFEX:lc": 1, "GFEX:pt": 1000, "GFEX:pd": 1000,
}

// PointOf is what one point of price of a symbol is worth, 1 for all but futures.
func PointOf(symbol string) float64 {
	if p := points[strings.TrimSuffix(symbol, "2!")]; p > 0 {
		return p
	}
	return 1
}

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
