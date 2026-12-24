package market

import (
	"slices"
	"testing"
	"time"
)

// Before the half hours, a day's open is the open of its first bar, and the high
// and the low only move as far as that shows them wrong.
func TestTheOpenOfADay(t *testing.T) {
	at := func(day, hour, minute int) int64 {
		return time.Date(2026, 11, day, hour, minute, 0, 0, newYork).UnixMilli()
	}
	bars := []Bar{
		{T: at(3, 9, 30), O: 10.4, H: 10.4, L: 9.9, C: 10, V: 5}, {T: at(3, 10, 30), O: 10, H: 10.1, L: 9.8, C: 9.9, V: 5},
		{T: at(4, 9, 30), O: 10.4, H: 10.4, L: 9.9, C: 10, V: 5}, {T: at(5, 9, 30), O: 10.4, H: 10.4, L: 9.9, C: 10, V: 5},
	}
	want := slices.Clone(bars)
	want[0].O, want[0].H = 10.9, 10.9
	openOfDays(between(bars, at(3, 0, 0), at(5, 0, 0)), []Bar{
		{T: at(3, 0, 0), O: 10.9, H: 11.5, L: 9.5, C: 9.9}, {T: at(4, 0, 0), O: 5.4, H: 5.7, L: 4.7, C: 5}, // of other prices
		{T: at(5, 0, 0), O: 10.9, H: 11.5, L: 9.5, C: 9.9}, // not asked for
	})
	if !slices.Equal(bars, want) {
		t.Errorf("%+v, want %+v", bars, want)
	}
}

// Where Sina's bars are of closes, it is told from when on they are right.
func TestSaysFromWhenBarsAreSure(t *testing.T) {
	var bars, ones []Bar // a share whose bars are all of trades
	for i := range int64(180) {
		x := Bar{T: time.Date(2026, 12, 22, 9, 30, 0, 0, newYork).UnixMilli() + i*60_000, O: 10, H: 11, L: 9, C: 10, V: 1}
		if ones = append(ones, x); i%5 == 0 {
			x.V = 5
			bars = append(bars, x)
		}
	}
	if from := withTrades(bars, ones, 300_000); from != 0 {
		t.Errorf("right bars are said to be right from %s only", stamp(from))
	}
}

func TestOnesAge(t *testing.T) {
	at := func(minute, second int) time.Time { return time.Date(2026, 12, 22, 16, minute, second, 0, time.UTC) }
	for _, c := range []struct {
		now  time.Time
		want time.Duration
	}{{at(5, 1), minutesAge}, {at(5, 20), 20 * time.Second}, {at(9, 59), histAge}} {
		if got := onesAge(c.now); got != c.want {
			t.Errorf("at %s: %s, want %s", c.now.Format("15:04:05"), got, c.want)
		}
	}
}
