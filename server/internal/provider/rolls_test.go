package provider

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"candle/market"
)

func nyDay(month time.Month, day, hour int) int64 {
	return time.Date(2026, month, day, hour, 0, 0, 0, newYork).UnixMilli()
}

func bar(t int64, o, h, l, c float64) Bar { return Bar{T: t, O: o, H: h, L: l, C: c, V: 1} }

// Monday 14 December begins with the next month, which is 10 dearer; in
// September it was 5.
var twoRolls = func(context.Context, string) ([]market.Roll, error) {
	return []market.Roll{{Day: nyDay(9, 14, 0), Gap: 5}, {Day: nyDay(12, 14, 0), Gap: 10}}, nil
}

// given has bars by their size, and takes notice of end and limit.
func given(all map[string][]Bar) klines {
	return func(_ context.Context, _, interval string, end int64, limit int) ([]Bar, error) {
		var out []Bar
		for _, b := range all[interval] {
			if end <= 0 || b.T <= end {
				out = append(out, b)
			}
		}
		return out[max(len(out)-limit, 0):], nil
	}
}

func TestBackAdjustedDays(t *testing.T) {
	src := map[string][]Bar{
		"1d": {bar(nyDay(9, 11, 0), 90, 91, 89, 90), bar(nyDay(9, 14, 0), 95, 96, 94, 95), bar(nyDay(12, 11, 0), 100, 101, 99, 100), bar(nyDay(12, 14, 0), 110, 111, 109, 110)},
	}
	for size, want := range map[string][]float64{"1d": {105, 105, 110, 110}} {
		got, err := BackKlines(context.Background(), "CME:NQ", size+backAdjusted, 0, 100, given(src), twoRolls)
		if err != nil {
			t.Fatal(err)
		}
		var closes []float64
		for _, b := range got {
			closes = append(closes, b.C)
			if b.H < b.C || b.L > b.C || b.V != 1 {
				t.Errorf("%s: %+v", size, b)
			}
		}
		if !slices.Equal(closes, want) {
			t.Errorf("%s: closes %v, want %v", size, closes, want)
		}
	}
	if src["1d"][0].C != 90 {
		t.Error("the bars of the source were changed")
	}
}

// The minutes go over when their source likes: in the middle of a bar, between
// two, or the evening before. Off by one bar is a jump of the whole gap.
func TestBackAdjustedMinutes(t *testing.T) {
	const quarter = int64(15 * 60_000)
	roll := market.Roll{Day: nyDay(12, 14, 0), Gap: 270}
	var plain []Bar // from Friday noon to Tuesday noon, without a jump
	price := 26000.0
	for at := nyDay(12, 11, 12); at < nyDay(12, 15, 12); at += quarter {
		if at >= nyDay(12, 11, 17) && at < nyDay(12, 13, 18) || at >= nyDay(12, 14, 17) && at < nyDay(12, 14, 18) {
			continue
		}
		to := price + float64(at/quarter%7-3)*8
		switch at { // the price itself moves by as much as the gap, up and down
		case nyDay(12, 14, 9) + 2*quarter:
			to = price + 270
		case nyDay(12, 14, 11):
			to = price - 270
		}
		plain, price = append(plain, bar(at, price, max(price, to)+2, min(price, to)-2, to)), to
	}
	now := time.UnixMilli(nyDay(12, 16, 0))
	for name, c := range map[string]change{
		"in the bar of 16:45": {nyDay(12, 14, 17) - quarter, true},
		"at 18:00":            {nyDay(12, 14, 18), false},
		"the evening before":  {nyDay(12, 13, 18), false},
	} {
		for _, gap := range []float64{270, -270} {
			raw := slices.Clone(plain)
			for i, b := range raw {
				if b.T < c.at {
					raw[i] = moved(b, -gap)
				} else if b.T == c.at && c.within {
					raw[i].O -= gap
					raw[i].L, raw[i].H = min(b.L, b.L-gap), max(b.H, b.H-gap)
				}
			}
			src := given(map[string][]Bar{"15m": raw})
			more := func(end int64, limit int) ([]Bar, error) { return src(context.Background(), "", "15m", end, limit) }
			r := roll
			r.Gap = gap
			// All of them; pages that begin or end on the day of the roll, on both sides of the jump.
			for _, part := range [][2]int64{{0, 0}, {nyDay(12, 14, 9), 0}, {nyDay(12, 14, 20), 0}, {0, nyDay(12, 14, 9)}, {0, nyDay(12, 14, 20)}, {0, nyDay(12, 11, 15)}} {
				in := func(l []Bar) []Bar {
					return slices.DeleteFunc(slices.Clone(l), func(b Bar) bool { return b.T < part[0] || part[1] > 0 && b.T > part[1] })
				}
				if got := backMinutes(in(raw), []market.Roll{r}, quarter, part[1], now, more); !slices.Equal(got, in(plain)) {
					t.Errorf("%s, gap %v, page %v: not the bars without the jump", name, gap, part)
				}
			}
			// While the day lasts nothing is moved: the live bars may be of either month.
			if got := backMinutes(slices.Clone(raw), []market.Roll{r}, quarter, 0, time.UnixMilli(nyDay(12, 14, 17)), more); !slices.Equal(got, raw) {
				t.Errorf("%s: moved before the day was over", name)
			}
		}
	}
	// A gap no larger than the price moves anyway: the close of the day.
	r := roll
	r.Gap = 10
	if got := changeOf(plain, r, quarter); got != (change{at: nyDay(12, 14, 17)}) {
		t.Errorf("a small gap: %+v", got)
	}
}

func TestBackAdjustedWeekWithBothMonths(t *testing.T) {
	// The roll is on a Wednesday here: 100, 102 | 114, 111.
	roll := func(context.Context, string) ([]market.Roll, error) {
		return []market.Roll{{Day: nyDay(12, 9, 0), Gap: 10}}, nil
	}
	src := map[string][]Bar{
		"1w": {bar(nyDay(11, 30, 0), 95, 101, 94, 100), bar(nyDay(12, 7, 0), 100, 116, 98, 111), bar(nyDay(12, 14, 0), 111, 113, 110, 112)},
		"1d": {bar(nyDay(12, 4, 0), 100, 101, 99, 100), bar(nyDay(12, 7, 0), 100, 101, 98, 101), bar(nyDay(12, 8, 0), 101, 103, 100, 102), bar(nyDay(12, 9, 0), 112, 116, 112, 114), bar(nyDay(12, 10, 0), 114, 115, 110, 111), bar(nyDay(12, 14, 0), 111, 113, 110, 112)},
	}
	want := []Bar{bar(nyDay(11, 30, 0), 105, 111, 104, 110), bar(nyDay(12, 7, 0), 110, 116, 108, 111), bar(nyDay(12, 14, 0), 111, 113, 110, 112)}
	got, err := BackKlines(context.Background(), "CME:NQ", "1w"+backAdjusted, 0, 10, given(src), roll)
	if err != nil || !slices.Equal(got, want) {
		t.Fatalf("%v\n%+v\n%+v", err, got, want)
	}
	// A page of older bars ends before the roll: the week after is not mixed in.
	got, err = BackKlines(context.Background(), "CME:NQ", "1w"+backAdjusted, nyDay(12, 1, 0), 1, given(src), roll)
	if err != nil || !slices.Equal(got, want[:1]) {
		t.Fatalf("%v\n%+v", err, got)
	}
	// Live, the week that has both keeps how it began.
	src["1w"], want = src["1w"][:2], want[:2]
	var seen []Bar
	live := func(_ context.Context, _, interval string, fn func(Bar, bool, int64)) error {
		if interval != "1w" {
			t.Errorf("asked for %s", interval)
		}
		fn(bar(nyDay(12, 7, 0), 100, 116, 98, 117), false, 0)
		fn(bar(nyDay(12, 14, 0), 117, 118, 117, 118), false, 0)
		return nil
	}
	if err := BackStream(context.Background(), "CME:NQ", "1w"+backAdjusted, func(b Bar, _ bool, _ int64) { seen = append(seen, b) }, given(src), live, roll); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(seen, []Bar{bar(nyDay(12, 7, 0), 110, 117, 108, 117), bar(nyDay(12, 14, 0), 117, 118, 117, 118)}) {
		t.Fatalf("%+v", seen)
	}
}

func TestBackAdjustmentIsOnlyForWhatRolls(t *testing.T) {
	m, err := LoadMapper("")
	if err != nil {
		t.Fatal(err)
	}
	for sym, want := range map[string]string{"CME:NQ": "1h+rth+back", "CME:ES": "1h+rth+back", "US:AAPL": "1h", "BTCUSDT": "1h"} {
		session := ""
		if isFuture(sym) {
			session = SessionRTH
		}
		s, err := ResolveAdjusted(m, sym, "1h", session, AdjBack)
		if err != nil || s.Interval != want {
			t.Errorf("%s: %+v, %v", sym, s, err)
		}
		size, _ := SplitInterval(s.Interval)
		if size != "1h" || SplitsOnly(s.Interval) || BackAdjusted(s.Interval) != (s.Adj == AdjBack) {
			t.Errorf("%s: %s", sym, size)
		}
	}
}

func TestRollsAreKept(t *testing.T) {
	var c rollCache
	asked := 0
	ask := func(context.Context, string) ([]market.Roll, error) {
		if asked++; asked > 1 {
			return nil, errors.New("refused")
		}
		return []market.Roll{{Gap: 1}}, nil
	}
	for range 2 {
		if got, err := c.of(context.Background(), "CME:NQ", ask); err != nil || len(got) != 1 || asked != 1 {
			t.Fatal(got, err, asked)
		}
	}
	c.known["CME:NQ"] = rollsAt{c.known["CME:NQ"].list, time.Now().Add(-2 * rollsFor)}
	if got, err := c.of(context.Background(), "CME:NQ", ask); err != nil || len(got) != 1 || asked != 2 {
		t.Fatal("older rolls are better than none", got, err, asked)
	}
	if _, err := c.of(context.Background(), "CME:ES", ask); err == nil {
		t.Fatal("no rolls and no error")
	}
}
