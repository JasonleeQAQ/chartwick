package provider

import (
	"slices"
	"testing"

	"candle/market"
)

func TestUSVenues(t *testing.T) {
	got := usVenues([]byte("Nasdaq Traded|Symbol|Security Name|Listing Exchange|Market Category|ETF\n" +
		"Y|AAPL|Apple Inc. - Common Stock|Q|Q|N\nY|BRK.B|Berkshire Hathaway|N| |N\nY|SPY|SPDR S&P 500|P| |Y\nFile Creation Time: 1222202521:31|||||\n"))
	want := map[string]string{"US:AAPL": "Nasdaq", "US:BRK-B": "NYSE", "US:SPY": "NYSE Arca"}
	if len(got) != len(want) {
		t.Fatalf("%v", got)
	}
	for s, v := range want {
		if got[s] != v {
			t.Errorf("%s is listed on %q, want %q", s, got[s], v)
		}
	}
}

// What an export writes is read back as the same symbol.
func TestTickerOf(t *testing.T) {
	mp, _ := LoadMapper("../../../seed/symbol_map.json")
	for _, in := range slices.Concat(market.Futures, market.NextFutures, market.Indices, market.Forex) {
		if got, ok := mp.Normalize(TickerOf(in.ID, "")); !ok || got != in.ID {
			t.Errorf("%s is written %s and read %q", in.ID, TickerOf(in.ID, ""), got)
		}
	}
	for _, c := range []struct{ sym, venue, want string }{
		{"US:AAPL", "Nasdaq", "NASDAQ:AAPL"},
		{"US:BRK-B", "NYSE", "NYSE:BRK.B"},
		{"US:SPY", "NYSE Arca", "AMEX:SPY"},
		{"US:JEPI", "NYSE Arca", "AMEX:JEPI"},
		{"US:NONE", "", "US:NONE"},
		{"CME:NQ", "", "CME_MINI:NQ1!"},
		{"CME:GC", "", "COMEX:GC1!"},
		{"CME:GC2!", "", "COMEX:GC2!"},
		{"HKEX:00700", "", "HKEX:700"},
		{"HKEX:HSI", "", "HKEX:HSI"},
		{"BTCUSDT.P", "", "BINANCE:BTCUSDT.P"},
		{"BYBIT:BTCUSDT", "", "BYBIT:BTCUSDT"},
		{"US:AAPL/US:MSFT", "", "US:AAPL/US:MSFT"},
	} {
		got := TickerOf(c.sym, c.venue)
		back, ok := mp.Normalize(got)
		if got != c.want || !ok || back != c.sym {
			t.Errorf("%s is written %s, want %s, and read %s", c.sym, got, c.want, back)
		}
	}
	for sym, want := range map[string]bool{"FOO:BAR": true, "BYBIT:BTCUSDT": false, "BTCUSDT": false, "HKEX:00700": false} {
		if in, err := StaticInfo(sym); err != nil || in.Unlisted != want {
			t.Errorf("%s unlisted: %v %v", sym, in.Unlisted, err)
		}
	}
}

// The second month is its own market or none: never the front month's prices
// under another name.
func TestSecondMonth(t *testing.T) {
	mp, _ := LoadMapper("../../../seed/symbol_map.json")
	for in, want := range map[string]string{"CME_MINI:NQ2!": "CME:NQ2!", "CME:nq2!": "CME:NQ2!", "NYMEX:CL2!": "CME:CL2!", "CME_MINI:NQ1!": "CME:NQ", "CME_MINI:RTY2!": "CME:RTY2!"} {
		if got, ok := mp.Normalize(in); !ok || got != want {
			t.Errorf("%s is %s", in, got)
		}
	}
	info, err := StaticInfo("CME:NQ2!")
	if err != nil || info.Kind != "future" || info.Source != "Sina" || info.HasVolume || info.DefaultSession != SessionETH || len(info.Sessions) != 2 || !slices.Equal(info.Months, []string{"CME:NQ", "CME:NQ2!"}) || info.Tick == nil || *info.Tick != 0.25 {
		t.Errorf("%+v %v", info, err)
	}
	if _, err := StaticInfo("CME:RTY2!"); err == nil {
		t.Error("there is no second month of RTY")
	}
}
