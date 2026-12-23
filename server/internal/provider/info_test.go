package provider

import (
	"encoding/json"
	"testing"
	"time"

	"candle/market"
)

func TestStaticInfo(t *testing.T) {
	for _, c := range []struct {
		sym, kind, currency, zone, delay, source, def string
		tick                                          float64
		decimals                                      int
	}{
		{"US:AAPL", "stock", "USD", "America/New_York", `"unknown"`, "Yahoo Finance", "rth", 0.01, 2},
		{"CME:NQ", "future", "USD", "America/New_York", "10", "Yahoo Finance", "eth", 0.25, 2},
		{"CME:SI", "future", "USD", "America/New_York", "10", "Yahoo Finance", "eth", 0.005, 3},
		{"TVC:SPX", "index", "USD", "America/New_York", `"realtime"`, "Yahoo Finance", "rth", 0.01, 2},
		{"CBOE:VIX", "index", "", "America/New_York", "15", "Yahoo Finance", "rth", 0.01, 2},
		{"FX:USDJPY", "fx", "JPY", "Europe/London", `"realtime"`, "Yahoo Finance", "rth", 0.001, 3},
		{"SSE:600519", "stock", "CNY", "Asia/Shanghai", `"realtime"`, "Eastmoney", "rth", 0.01, 2},
		{"BITSTAMP:BTCUSD", "crypto", "USD", "UTC", `"realtime"`, "Bitstamp", "rth", 0, 0},
		{"BTCUSDT", "crypto", "USDT", "UTC", `"realtime"`, "Binance", "rth", 0, 0},
	} {
		in, err := StaticInfo(c.sym)
		if err != nil {
			t.Errorf("%s: %v", c.sym, err)
			continue
		}
		delay, _ := json.Marshal(in.Delay)
		if in.Kind != c.kind || in.Currency != c.currency || in.Timezone != c.zone || string(delay) != c.delay || in.Source != c.source || in.DefaultSession != c.def {
			t.Errorf("%s: %+v delay %s", c.sym, in, delay)
		}
		if c.tick == 0 != (in.Tick == nil) || in.Tick != nil && (*in.Tick != c.tick || *in.Decimals != c.decimals) {
			t.Errorf("%s: tick %v decimals %v", c.sym, in.Tick, in.Decimals)
		}
		if _, err := time.LoadLocation(in.Timezone); err != nil {
			t.Error(err)
		}
	}
	for _, list := range [][]market.Instrument{market.Futures, market.Indices, market.Forex} {
		for _, in := range list {
			if info, err := StaticInfo(in.ID); err != nil || info.Name == "" || info.Exchange == "" || info.Tick == nil {
				t.Errorf("%s: %+v %v", in.ID, info, err)
			}
		}
	}
}

func TestConvertedInfo(t *testing.T) {
	for sym, want := range map[string]struct {
		currency string
		decimals int // -1 unknown
	}{
		"US:AAPL*FX:USDJPY":              {"JPY", -1},
		"US:AAPL/FX:EURUSD":              {"EUR", -1},
		"HKEX:00700/FX:USDHKD":           {"USD", -1},
		"CME:GC/31.1034768":              {"USD", 3},
		"CME:GC*32.15074657":             {"USD", 1},
		"CME:GC*FX:USDCNH/31.1034768":    {"CNH", -1},
		"US:AAPL/US:MSFT":                {"", -1},
		"US:AAPL-US:MSFT":                {"USD", 2},
		"BITSTAMP:BTCUSD*FX:USDJPY":      {"JPY", -1},
		"KRX:005930/FX:USDJPY*FX:EURUSD": {"", -1},
	} {
		in, err := StaticInfo(sym)
		if err != nil {
			t.Fatal(sym, err)
		}
		decimals := -1
		if in.Decimals != nil {
			decimals = *in.Decimals
		}
		if in.Currency != want.currency || decimals != want.decimals {
			t.Errorf("%s: %q and %d decimals, want %+v", sym, in.Currency, decimals, want)
		}
	}
}
