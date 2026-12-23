package events

import (
	"testing"
	"time"
)

func TestPlainSplits(t *testing.T) {
	for _, c := range []struct {
		n, o  float64
		plain bool
	}{
		{4, 1, true}, {3, 2, true}, {1, 8, true}, {50, 1, true}, {1, 3, true}, {21, 20, true}, {105, 100, true}, {5, 4, true},
		{1323, 1000, false}, {1281, 1000, false}, {1998, 1000, false}, {1907, 2000, false}, {239, 100, false}, {1046, 1000, false}, {1324, 1000, false}, {10000, 9947, false}, {1, 1, false},
	} {
		if got := (Division{New: c.n, Old: c.o}).Plain(); got != c.plain {
			t.Errorf("%v:%v is plain: %v", c.n, c.o, got)
		}
	}
	for _, bad := range []string{"", "4", "4:0", "-1:2", "NaN:1", "Inf:1", "a:b"} {
		if d, ok := divisionOf(Event{Kind: Split, Date: "2020-08-31", Ratio: bad}); ok {
			t.Errorf("%q: %+v", bad, d)
		}
	}
}

func TestPerShare(t *testing.T) {
	v := func(x float64) *float64 { return &x }
	make := func() []Event {
		return []Event{
			{Kind: Earnings, Date: "2020-04-30", EPS: v(2.55), filed: "2020-05-01"},
			{Kind: Dividend, Date: "2020-05-08", Amount: 0.82},
			{Kind: Earnings, Date: "2020-07-30", EPS: v(0.65), filed: "2021-07-28"}, // restated a year later
			{Kind: Dividend, Date: "2020-08-07", Amount: 0.205},                     // restated by the source
			{Kind: Split, Date: "2020-08-31", Ratio: "4:1"},
			{Kind: Earnings, Date: "2020-10-29", EPS: v(0.73)}, // Nasdaq's own
			{Kind: Dividend, Date: "2020-11-06", Amount: 0.205},
			{Kind: Split, Date: "2023-04-03", Ratio: "1281:1000"}, // a spin-off
		}
	}
	yahoo := []Event{{Kind: Dividend, Date: "2020-05-08", Amount: 0.16003}, {Kind: Dividend, Date: "2020-08-07", Amount: 0.16003}} // divided by the spin-off too
	for _, restated := range [][]Event{yahoo, nil} {
		list := make()
		perShare(list, restated, nil)
		for i, want := range map[int]float64{0: 0.6375, 2: 0.65, 5: 0.73} {
			if *list[i].EPS != want {
				t.Errorf("%s: %v, not %v", list[i].Date, *list[i].EPS, want)
			}
		}
		for _, i := range []int{1, 3, 6} {
			if list[i].Amount != 0.205 {
				t.Errorf("%s: %v with %d to compare", list[i].Date, list[i].Amount, len(restated))
			}
		}
	}
}

func TestKeptEventsAfterASplit(t *testing.T) {
	v := func(x float64) *float64 { return &x }
	old := Reply{AsOf: time.Date(2025, 11, 1, 0, 0, 0, 0, time.UTC).Unix(), Events: []Event{
		{Kind: Earnings, Date: "2024-10-17", Period: "Sep 2024", EPS: v(5.4), Forecast: v(5.1)}, {Kind: Split, Date: "2015-07-15", Ratio: "7:1"},
		{Kind: Earnings, Date: "2025-10-21", Period: "Sep 2025", EPS: v(5.87)},
	}}
	got := []Event{{Kind: Earnings, Date: "2025-10-21", Period: "Sep 2025", EPS: v(0.587)}, {Kind: Split, Date: "2015-07-15", Ratio: "7:1"}, {Kind: Split, Date: "2025-11-17", Ratio: "10:1"}}
	now := time.Date(2025, 12, 1, 0, 0, 0, 0, time.UTC)
	list := merge(old.divided(got, nil), got, now)
	if len(list) != 4 || *list[1].EPS != 0.54 || *list[1].Forecast != 0.51 || *list[2].EPS != 0.587 {
		t.Errorf("%+v", list)
	}
	again := Reply{AsOf: now.Unix(), Events: list}
	if list = merge(again.divided(got, nil), got, now); *list[1].EPS != 0.54 {
		t.Errorf("divided twice: %v", *list[1].EPS)
	}
	if *old.Events[0].EPS != 5.4 {
		t.Error("what was answered before has changed")
	}
}

func TestASpinOffIsNoDividend(t *testing.T) {
	day := func(kind, date string, amount float64, ratio string) Event {
		return Event{Kind: kind, Date: date, Amount: amount, Ratio: ratio}
	}
	list := merge([]Event{day(Dividend, "2026-06-29", 110.505, "")}, []Event{
		day(Dividend, "2026-05-15", 1.19, ""), day(Split, "2026-06-29", 0, "1907:2000"), day(Dividend, "2026-08-14", 0.7, ""),
		day(Split, "2026-09-01", 0, "2:1"), day(Dividend, "2026-09-01", 0.35, ""),
	}, time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC))
	var left []float64
	for _, e := range list {
		if e.Kind == Dividend {
			left = append(left, e.Amount)
		}
	}
	if len(left) != 3 || left[0] != 1.19 || left[1] != 0.7 || left[2] != 0.35 {
		t.Errorf("%v", left)
	}
}

// Honeywell handed out a company and put two shares into one on one day.
func TestDividendsOverAReverseSplitWithASpinOff(t *testing.T) {
	events := func(first float64) []Event {
		return []Event{
			{Kind: Dividend, Date: "2025-05-16", Amount: first}, {Kind: Split, Date: "2025-10-30", Ratio: "1061:1000"},
			{Kind: Dividend, Date: "2026-05-15", Amount: 1.19}, {Kind: Split, Date: "2026-06-29", Ratio: "1907:2000"}, {Kind: Dividend, Date: "2026-08-14", Amount: 0.7},
		}
	}
	yahoo := []Event{{Kind: Dividend, Date: "2025-05-16", Amount: 1.13 / 0.9535 / 1.061}, {Kind: Dividend, Date: "2026-05-15", Amount: 1.19 / 0.9535}, {Kind: Dividend, Date: "2026-08-14", Amount: 0.7}}
	told := Counted{"2025-10-30": 1, "2026-06-29": 0.5}
	for name, c := range map[string]struct {
		first float64
		told  Counted
		want  [3]float64
	}{
		"as paid":                 {1.13, told, [3]float64{2.26, 2.38, 0.7}},
		"one is restated":         {2.26, told, [3]float64{2.26, 2.38, 0.7}},
		"one is Yahoo's":          {yahoo[0].Amount, told, [3]float64{2.26, 2.38, 0.7}},
		"nobody knows the shares": {1.13, nil, [3]float64{0, 0, 0.7}},
	} {
		list := events(c.first)
		perShare(list, yahoo, c.told)
		for i, at := range []int{0, 2, 4} {
			if got := list[at].Amount; got < c.want[i]-0.001 || got > c.want[i]+0.001 {
				t.Errorf("%s: %s %v, not %v", name, list[at].Date, got, c.want[i])
			}
		}
	}
}

func TestLastYearOfEvents(t *testing.T) {
	v := func(x float64) *float64 { return &x }
	now := time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)
	r := Reply{Status: "ok", Events: []Event{
		{Kind: Earnings, Period: "Sep 2025", EPS: v(9)}, {Kind: Earnings, Period: "Dec 2025", EPS: v(3.14)}, {Kind: Earnings, Period: "Mar 2026", EPS: v(3.49)},
		{Kind: Earnings, Period: "Jun 2026", EPS: v(4.31)}, {Kind: Earnings, Period: "Sep 2026", EPS: v(4.6)}, {Kind: Earnings, Expected: true, Date: "2027-01-21"},
	}}
	check := func(name string, r Reply, now time.Time, sum float64, quarters int, ok bool) {
		t.Helper()
		if s, n, known := r.LastYear(now); known != ok || n != quarters || s < sum-0.001 || s > sum+0.001 {
			t.Errorf("%s: %v %d %v", name, s, n, known)
		}
	}
	check("four quarters", r, now, 15.54, 4, true)
	check("old ones", r, now.AddDate(0, 6, 0), 0, 0, true)
	check("two since the listing", Reply{Status: "ok", Events: r.Events[3:]}, now, 0, 2, true)
	check("none", Reply{Status: "ok"}, now, 0, 0, true)
	check("not answered", Reply{Status: "ok", Lacks: []string{"earnings"}}, now, 0, 0, false)
	check("nothing answered", Reply{Status: "unavailable"}, now, 0, 0, false)
	r.Events[2].EPS = nil
	check("one is missing between", r, now, 0, 2, true)
}
