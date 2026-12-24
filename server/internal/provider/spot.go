package provider

import "candle/market"

// spots are the metals biquote quotes against the dollar: prices of a broker, not of an exchange, and found by the names traders know them by.
var spots = []market.Instrument{
	{ID: "Biquote:XAUUSD", Code: "XAUUSD", Name: "Gold / US Dollar", Alias: "黄金 现货黄金 伦敦金", Tick: 0.01, FX: true},
	{ID: "Biquote:XAGUSD", Code: "XAGUSD", Name: "Silver / US Dollar", Alias: "白银 现货白银 伦敦银", Tick: 0.001, FX: true},
	{ID: "Biquote:XPTUSD", Code: "XPTUSD", Name: "Platinum / US Dollar", Alias: "铂金 现货铂金", Tick: 0.01, FX: true},
	{ID: "Biquote:XPDUSD", Code: "XPDUSD", Name: "Palladium / US Dollar", Alias: "钯金 现货钯金", Tick: 0.01, FX: true},
}

// metals: a perpetual on one comes after its future and its price.
var metals = map[string]int{"XAU": 1001, "XAG": 1001, "XPT": 1001, "XPD": 1001}

func spotOf(sym string) (market.Instrument, bool) {
	for _, in := range spots {
		if in.ID == sym {
			return in, true
		}
	}
	return market.Instrument{}, false
}
