package app

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestWhichPricesAreFollowed(t *testing.T) {
	list := []string{"US:AAPL", "TVC:SPX", "BINANCE:BTCUSDT", "CME:ES", "TVC:NI225", "CBOE:VIX"}
	both := []string{"CBOE:VIX", "TVC:SPX"}
	vix := both[:1]
	for at, want := range map[string][]string{
		"2026-12-28T03:13:00-05:00": nil, // the VIX is told from three in the morning on, a quarter of an hour late
		"2026-12-28T03:15:00-05:00": vix,
		"2026-12-28T09:28:00-05:00": vix,
		"2026-12-28T09:29:30-05:00": both,
		"2026-12-28T15:59:00-05:00": both,
		"2026-12-28T16:01:30-05:00": both,
		"2026-12-28T16:03:00-05:00": vix, // until a quarter past four
		"2026-12-28T16:31:00-05:00": vix,
		"2026-12-28T16:33:00-05:00": nil,
		"2026-12-28T18:00:00-05:00": nil,
		"2026-12-24T12:59:00-05:00": both, // a short day: 13:00, the VIX 13:15
		"2026-12-24T13:03:00-05:00": vix,
		"2026-12-24T13:33:00-05:00": nil,
		"2026-12-25T11:00:00-05:00": nil, // Christmas
		"2026-12-26T11:00:00-05:00": nil,
		"2026-12-27T11:00:00-05:00": nil,
		"2027-01-01T11:00:00-05:00": nil,
		"2027-01-18T10:00:00-05:00": vix, // Martin Luther King's day: it is told until 11:30
		"2027-01-18T11:48:00-05:00": nil,
		"2026-12-29T10:00:00+09:00": {"TVC:NI225"},
	} {
		now, err := time.Parse(time.RFC3339, at)
		if err != nil {
			t.Fatal(err)
		}
		if got := tradingOnePrice(list, now); !slices.Equal(got, want) {
			t.Errorf("%s: %v, want %v", at, got, want)
		}
	}
}

// Prices are followed while the market is open, but not in the quarter of an hour
// after a source refused to answer; the last session is asked for once at the start,
// then each half an hour where it is not known.
func TestFollowingRests(t *testing.T) {
	spx, vix := "TVC:SPX", "CBOE:VIX"
	now := time.Date(2026, 12, 28, 9, 29, 30, 0, newYorkTime)
	var refused time.Time
	var steps []string
	at := func(clock, refusal string) {
		on := func(clock string) time.Time {
			v, err := time.ParseInLocation("2006-01-02 15:04:05", "2026-12-28 "+clock, newYorkTime)
			if err != nil {
				t.Fatal(err)
			}
			return v
		}
		if now = on(clock); refusal != "" {
			refused = on(refusal)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	f := &following{
		listed:  func() []string { return []string{spx, "US:AAPL", vix} },
		now:     func() time.Time { return now },
		refused: func() time.Time { return refused },
		follow:  func(s []string) { steps = append(steps, now.Format("15:04:05")+" follow "+strings.Join(s, " ")) },
		learn: func(_ context.Context, s []string, all bool) {
			steps = append(steps, fmt.Sprintf("%s learn %s %v", now.Format("15:04:05"), strings.Join(s, " "), all))
		},
	}
	for _, x := range [][2]string{{"08:00:00", ""}, {"08:10:00", ""}, {"09:29:30", ""}, {"10:00:05", "10:00:03"}, {"10:15:02", ""}, {"10:15:04", ""}, {"16:20:00", ""}, {"16:40:00", "16:39:00"}, {"16:55:00", ""}} {
		at(x[0], x[1])
		f.round(ctx)
	}
	want := []string{
		"08:00:00 follow " + vix, "08:00:00 learn " + spx + " US:AAPL true",
		"08:10:00 follow " + vix,
		"09:29:30 follow " + vix + " " + spx, "09:29:30 learn US:AAPL false",
		"10:00:05 follow ",
		"10:15:02 follow ",
		"10:15:04 follow " + vix + " " + spx, "10:15:04 learn US:AAPL false",
		"16:20:00 follow " + vix, "16:20:00 learn " + spx + " US:AAPL false",
		"16:40:00 follow ",
		"16:55:00 follow ", "16:55:00 learn " + spx + " US:AAPL " + vix + " false",
	}
	if !slices.Equal(steps, want) {
		t.Errorf("got\n%s\nwant\n%s", strings.Join(steps, "\n"), strings.Join(want, "\n"))
	}
}

var newYorkTime = func() *time.Location {
	l, err := time.LoadLocation("America/New_York")
	if err != nil {
		panic(err)
	}
	return l
}()

func TestFollowingEnds(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	var got [][]string
	now := time.Date(2026, 12, 28, 15, 0, 0, 0, time.UTC)
	f := &following{
		listed:  func() []string { return []string{"TVC:SPX"} },
		now:     func() time.Time { return now },
		refused: func() time.Time { return time.Time{} },
		follow:  func(s []string) { got = append(got, s); cancel() },
		learn:   func(context.Context, []string, bool) {},
	}
	f.run(ctx)
	if len(got) != 1 || !slices.Equal(got[0], []string{"TVC:SPX"}) {
		t.Errorf("%v", got)
	}
}
