package app

import (
	"testing"
	"time"

	"chartwick/internal/provider"
)

func TestTradedBetween(t *testing.T) {
	ny, _ := time.LoadLocation("America/New_York")
	hk, _ := time.LoadLocation("Asia/Hong_Kong")
	at := func(loc *time.Location, day, hour, minute int) time.Time { // of December 2026; the 18th is a Friday
		return time.Date(2026, 12, day, hour, minute, 0, 0, loc)
	}
	for _, c := range []struct {
		what, symbol string
		from, to     time.Time
		want         bool
	}{
		{"while it trades", "US:AAPL", at(ny, 18, 11, 0), at(ny, 18, 11, 2), true},
		{"over its close", "US:AAPL", at(ny, 18, 15, 59), at(ny, 18, 18, 0), true},
		{"before a late source has its close", "US:AAPL", at(ny, 18, 16, 10), at(ny, 18, 16, 20), true},
		{"in the evening", "US:AAPL", at(ny, 18, 17, 0), at(ny, 18, 23, 0), false},
		{"over the weekend", "US:AAPL", at(ny, 18, 17, 0), at(ny, 21, 9, 0), false},
		{"until Monday's open", "US:AAPL", at(ny, 18, 17, 0), at(ny, 21, 9, 31), true},
		{"on Christmas Day", "US:AAPL", at(ny, 24, 17, 0), at(ny, 25, 15, 0), false},
		{"after a short day", "US:AAPL", at(ny, 24, 14, 0), at(ny, 24, 23, 0), false},
		{"an index on Christmas Day", "TVC:SPX", at(ny, 24, 14, 0), at(ny, 25, 15, 0), false},
		{"the VIX on Christmas Day", "CBOE:VIX", at(ny, 24, 14, 30), at(ny, 25, 15, 0), false},
		{"a future on Christmas Day", "CME:NQ", at(ny, 24, 15, 0), at(ny, 25, 20, 0), false},
		{"a future after Christmas", "CME:NQ", at(ny, 24, 15, 0), at(ny, 27, 18, 1), true},
		{"Hong Kong while New York trades", "HKEX:00700", at(ny, 17, 10, 0), at(ny, 17, 15, 0), false},
		{"Hong Kong in its morning", "HKEX:00700", at(hk, 18, 9, 0), at(hk, 18, 9, 40), true},
		{"a pair on Saturday", "FX:EURUSD", at(ny, 19, 10, 0), at(ny, 19, 20, 0), false},
		{"a coin on Saturday", "BITSTAMP:BTCUSD", at(ny, 19, 10, 0), at(ny, 19, 10, 2), true},
		{"a future on Saturday", "CME:NQ", at(ny, 19, 10, 0), at(ny, 19, 20, 0), false},
		{"a future on Sunday evening", "CME:NQ", at(ny, 20, 17, 0), at(ny, 20, 19, 0), true},
	} {
		info, err := provider.StaticInfo(c.symbol)
		if err != nil {
			t.Fatal(err)
		}
		if got := tradedBetween(info, c.from, c.to); got != c.want {
			t.Errorf("%s: %v", c.what, got)
		}
	}
}
