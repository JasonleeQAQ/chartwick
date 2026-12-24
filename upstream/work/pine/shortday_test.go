package pine

import (
	"testing"
	"time"

	"candle/market"
)

// On Christmas Eve the session ends at one o'clock: what comes after it is late
// trading, and the last bar of the day is that of half past twelve.
func TestSessionOfAShortDay(t *testing.T) {
	ny, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	at := func(hour, minute int) int64 { return time.Date(2026, 12, 24, hour, minute, 0, 0, ny).UnixMilli() }
	var bars []market.Bar
	for _, x := range [][2]int{{9, 0}, {9, 30}, {12, 30}, {13, 0}, {16, 30}} {
		bars = append(bars, market.Bar{T: at(x[0], x[1]), O: 1, H: 1, L: 1, C: 1, V: 1})
	}
	m := &Machine{bars: bars, env: Env{Loc: ny, IntervalMs: 30 * 60_000, Info: &SymbolInfo{Hours: "0930-1600", Trades: "0400-2000", Session: "extended", Calendar: market.CalendarShares, Weekdays: true}}}
	for i, want := range []int{hoursPre, hoursRegular, hoursRegular, hoursPost, hoursPost} {
		if got := m.hours(i); got != want {
			t.Errorf("bar %d: %d, want %d", i, got, want)
		}
	}
	if !m.edge(2, 1, true) || m.edge(1, 1, true) || m.edge(3, 1, false) || !m.edge(4, 1, false) {
		t.Error("the last bar of the session, and of the day")
	}
	if got := m.barClose(at(16, 30)); got != at(17, 0) {
		t.Errorf("late trading ends %s", time.UnixMilli(got).In(ny))
	}
	m.env.Info = &SymbolInfo{Hours: "0930-1600", Weekdays: true}
	if m.hours(3) != hoursRegular {
		t.Error("without a calendar the day has its usual hours")
	}
}
