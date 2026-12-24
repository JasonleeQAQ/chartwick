package markets

import (
	"testing"
	"time"

	"candle/market"
)

func TestMovesOfAnHour(t *testing.T) {
	at := func(text string) int64 {
		x, err := time.ParseInLocation("2006-01-02 15:04", text, newYork)
		if err != nil {
			t.Fatal(err)
		}
		return x.UnixMilli()
	}
	var b beats
	q := func(text string, price float64) Quote {
		return Quote{StockQuote: market.StockQuote{Symbol: "US:A", Price: price, At: at(text)}}
	}
	is := func(got *float64, want float64) {
		t.Helper()
		if got == nil || *got != want {
			t.Errorf("%v, want %v", got, want)
		}
	}
	none := func(got *float64) {
		t.Helper()
		if got != nil {
			t.Errorf("%v, want none", *got)
		}
	}
	// Friday 18 and Monday 21 December 2026.
	b.add(q("2026-12-18 09:00", 50)) // before the open
	b.add(q("2026-12-18 12:30", 80))
	b.add(q("2026-12-18 15:30", 90))
	b.add(q("2026-12-18 17:00", 60))                            // after the close
	none(b.move(q("2026-12-18 16:00", 100), hourBack, hourOff)) // 15:00
	is(b.move(q("2026-12-18 13:30", 100), hourBack, hourOff), 25)
	if len(b.of["US:A"]) != 2 {
		t.Fatal(b.of)
	}
	none(b.move(q("2026-12-18 13:30", 100), 240, fourOff))
	b.add(q("2026-12-21 10:00", 99))
	is(b.move(q("2026-12-21 10:00", 99), hourBack, hourOff), 10)    // 30 minutes of either session
	is(b.move(q("2026-12-21 10:00", 100), fourBack, fourOff), 25)   // 12:30
	is(b.move(q("2026-12-21 11:05", 108.9), hourBack, hourOff), 10) // five minutes off
	none(b.move(q("2026-12-21 11:30", 108.9), hourBack, hourOff))   // nobody looked at 10:30
	none(b.move(q("2026-12-21 10:00", 200), hourBack, hourOff))     // a split
	none(b.move(q("2026-12-21 08:00", 100), hourBack, hourOff))     // not in the session
	none(b.move(Quote{StockQuote: market.StockQuote{Symbol: "US:B", Price: 1, At: at("2026-12-21 10:00")}}, hourBack, hourOff))
	b.drop(map[string]bool{})
	if len(b.of) != 0 {
		t.Error(b.of)
	}
}
