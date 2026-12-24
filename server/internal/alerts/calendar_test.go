package alerts

import (
	"strings"
	"testing"
	"time"

	"chartwick/internal/indicators"
	"chartwick/internal/provider"
)

func TestBarEnds(t *testing.T) {
	ms := func(s string) int64 {
		v, err := time.Parse("2006-01-02 15:04", s)
		if err != nil {
			t.Fatal(err)
		}
		return v.UnixMilli()
	}
	for _, c := range [][4]string{
		{"US:SPY", "1m", "2026-12-16 15:30", "2026-12-16 15:31"},
		{"US:SPY", "4h", "2026-12-16 18:30", "2026-12-16 21:00"}, // the bell comes first
		{"US:SPY", "1d", "2026-12-16 00:00", "2026-12-16 21:00"},
		{"US:SPY", "1d", "2026-12-16 14:30", "2026-12-16 21:00"},
		{"US:SPY", "1w", "2026-12-14 00:00", "2026-12-18 21:00"},
		// Christmas Eve ends at one, and with it the week.
		{"US:SPY", "1h", "2026-12-24 17:30", "2026-12-24 18:00"},
		{"US:SPY", "1h+eth", "2026-12-24 21:00", "2026-12-24 22:00"},
		{"US:SPY", "1d", "2026-12-24 14:30", "2026-12-24 18:00"},
		{"US:SPY", "1w", "2026-12-21 14:30", "2026-12-24 18:00"},
		{"TVC:SPX", "1d", "2026-12-24 14:30", "2026-12-24 18:00"},
		{"TVC:SPX", "1M", "2026-12-01 14:30", "2026-12-31 21:00"},
		{"CBOE:VIX", "1d", "2026-12-24 08:00", "2026-12-24 18:15"},
		{"CME:NQ", "1d", "2026-12-23 23:00", "2026-12-24 19:00"}, // not later than that
		{"CME:NQ", "1h", "2027-01-18 17:00", "2027-01-18 18:00"},
		{"CME:NQ", "1d", "2027-01-18 23:00", "2027-01-19 22:00"},
		{"US:SPY", "1w", "2027-01-19 14:30", "2027-01-22 21:00"},
		{"BITSTAMP:BTCUSD", "1d", "2026-12-24 00:00", "2026-12-25 00:00"},
		{"BITSTAMP:BTCUSD", "1d", "2026-12-16 00:00", "2026-12-17 00:00"},
		{"BITSTAMP:BTCUSD", "1M", "2026-02-01 00:00", "2026-03-01 00:00"},
	} {
		if got := BarEnd(c[0], c[1], ms(c[2])); got != ms(c[3]) {
			t.Errorf("%s %s from %s ends %s, want %s", c[0], c[1], c[2], time.UnixMilli(got).UTC(), c[3])
		}
	}
	for _, c := range [][4]string{
		{"BITSTAMP:BTCUSD", "15m", "2026-12-16 15:44", "2026-12-16 15:30"},
		{"US:SPY", "1h", "2026-12-16 15:44", "2026-12-16 15:30"},
		{"BITSTAMP:BTCUSD", "1w", "2026-12-16 15:44", "2026-12-14 00:00"},
		{"BITSTAMP:BTCUSD", "1M", "2026-12-16 15:44", "2026-12-01 00:00"},
	} {
		if got := barOpen(c[0], c[1], ms(c[2])); got != ms(c[3]) {
			t.Errorf("%s %s at %s opened %s, want %s", c[0], c[1], c[2], time.UnixMilli(got).UTC(), c[3])
		}
	}
}

// A future's prices come ten minutes late: its newest bar has just begun when
// it is over by the clock, and an alert at the close must wait for the rest.
func TestABarOfALateSourceIsNotOverByTheClock(t *testing.T) {
	bar := time.Date(2026, 12, 16, 15, 30, 0, 0, time.UTC)
	const yahoo, sina = 10 * time.Minute, 0
	for _, c := range []struct {
		symbol string
		late   time.Duration
		after  time.Duration
		over   bool
	}{
		{"US:SPY", 0, 4 * time.Minute, false}, {"US:SPY", 0, 5*time.Minute + 6*time.Second, true},
		{"CME:NQ", yahoo, 10*time.Minute + 10*time.Second, false}, {"CME:NQ", yahoo, 14 * time.Minute, false}, {"CME:NQ", yahoo, 15*time.Minute + time.Second, true},
		{"CME:NQ", sina, 5*time.Minute + 4*time.Second, false}, {"CME:NQ", sina, 5*time.Minute + 5*time.Second, true},
	} {
		v := &view{bars: []provider.Bar{{T: bar.UnixMilli()}}}
		v.over(&seriesLock{}, provider.Series{Symbol: c.symbol, Interval: "5m"}, 0, bar.Add(c.after).UnixMilli(), lateBy(func() time.Duration { return c.late }))
		if v.closed != c.over {
			t.Errorf("%s from a source %s late, %s after the bar began: over %v", c.symbol, c.late, c.after, v.closed)
		}
	}
}

func lateBy(late func() time.Duration) closer {
	return indicators.NewEngine(nil, nil, nil, indicators.Config{Late: func(string, string) provider.Lateness { return provider.Lateness{Source: late()} }})
}

// Another source takes over while a bar goes on: the later of the two counts,
// and a bar that was judged is not judged again.
func TestTheSourceChangesAtTheClose(t *testing.T) {
	bar := time.Date(2026, 12, 16, 15, 30, 0, 0, time.UTC)
	late := time.Duration(0)
	settled := lateBy(func() time.Duration { return late })
	lock := &seriesLock{}
	at := func(after time.Duration) *view {
		v := &view{bars: []provider.Bar{{T: bar.UnixMilli()}}}
		v.over(lock, provider.Series{Symbol: "CME:NQ", Interval: "5m"}, 0, bar.Add(after).UnixMilli(), settled)
		return v
	}
	step := func(after time.Duration, over bool, due time.Duration) {
		t.Helper()
		if v := at(after); v.closed != over || v.due != bar.Add(due).UnixMilli() {
			t.Errorf("%s after the bar began: over %v, due %s after it", after, v.closed, time.UnixMilli(v.due).Sub(bar))
		}
	}
	step(5*time.Minute+2*time.Second, false, 5*time.Minute+5*time.Second)
	bar, late = bar.Add(5*time.Minute), 10*time.Minute
	step(5*time.Minute+2*time.Second, false, 15*time.Minute)
	late = 0 // the one that is not late is back, but the bar has the prices of the other
	step(6*time.Minute, false, 15*time.Minute)
	step(15*time.Minute, true, 15*time.Minute)
	bar = bar.Add(15 * time.Minute)
	step(5*time.Minute+5*time.Second, true, 5*time.Minute+5*time.Second)
	late = 10 * time.Minute
	step(5*time.Minute+10*time.Second, true, 5*time.Minute+5*time.Second)
}

// What a script says at the close, and an alert on its line, come once and
// with the last prices, whichever source has them.
func TestTheCloseFromTwoSources(t *testing.T) {
	b := newBench(t)
	b.bars = flat(50, 100)
	id := script(b, "Close", `//@version=6
indicator("Close")
plot(close)
alertcondition(barstate.isconfirmed, "Over", "over {{close}}")
alert("said " + str.tostring(close), alert.freq_once_per_bar_close)
`)
	b.create(on("US:SPY", "1m", TriggerBarClose, Condition{Left: Operand{Type: SrcCondition, IndicatorID: id, PlotTitle: "Over"}}))
	b.create(on("US:SPY", "1m", "", Condition{Left: Operand{Type: SrcAlert, IndicatorID: id}}))
	b.judgeBars()
	look := func(after time.Duration, want string) {
		t.Helper()
		b.setClock(testStart.Add(after))
		var said []string
		for _, e := range b.judgeBars() {
			said = append(said, e.Message)
		}
		if got := strings.Join(said, ", "); got != want {
			t.Errorf("%s after the start: %q, want %q", after, got, want)
		}
	}
	b.bar(1, 101, 101, 101, 101)
	look(61*time.Second, "over 100, said 100")
	look(2*time.Minute+6*time.Second, "over 101, said 101")
	b.late.Source = 10 * time.Minute
	look(3*time.Minute, "")
	b.bar(2, 102, 102, 102, 102)
	look(4*time.Minute, "")
	b.bar(2, 102, 103, 102, 103)
	b.late.Source = 0
	look(12*time.Minute, "")
	look(13*time.Minute, "over 103, said 103")
	b.late.Source = 10 * time.Minute
	look(14*time.Minute, "")
}
