package company

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"testing"

	"chartwick/internal/events"
)

func TestStepsOf(t *testing.T) {
	d := func(day string, n, o float64) events.Division { return events.Division{Date: day, New: n, Old: o} }
	type told = []Restated
	for name, c := range map[string]struct {
		list []events.Division
		told told
		want []step
	}{
		"no two filings tell": {[]events.Division{d("2020-08-31", 4, 1)}, nil, []step{{"2020-08-31", 4, Split{"2020-08-31", "4:1"}}}},
		"a spin-off":          {[]events.Division{d("2025-02-24", 1323, 1000)}, nil, nil},
		"a spin-off by a plain ratio": {
			[]events.Division{d("2025-02-24", 6, 5)}, told{{"2024-10-20", "2025-10-20", 1.01}, {"2024-08-20", "2025-08-20", 0.99}}, nil,
		},
		"a spin-off with a reverse split": {
			[]events.Division{d("2025-10-30", 1061, 1000), d("2026-06-29", 1907, 2000)},
			told{{"2025-02-14", "2026-02-13", 1}, {"2025-10-23", "2026-10-22", 0.498}, {"2025-07-24", "2026-07-23", 0.501}},
			[]step{{"2026-06-29", 0.5, Split{"2026-06-29", "1:2"}}},
		},
		"restated before the day": {
			[]events.Division{d("2024-06-10", 10, 1)}, told{{"2024-05-29", "2025-05-28", 1.002}, {"2023-11-21", "2024-11-20", 9.98}},
			[]step{{"2024-05-29", 10, Split{"2024-06-10", "10:1"}}},
		},
		"two in one pair of filings": {
			[]events.Division{d("2020-08-31", 5, 1), d("2022-08-25", 3, 1)}, told{{"2020-07-28", "2022-10-24", 15.2}},
			[]step{{"2020-08-31", 5, Split{"2020-08-31", "5:1"}}, {"2022-08-25", 3, Split{"2022-08-25", "3:1"}}},
		},
	} {
		got := stepsOf(c.list, c.told)
		if len(got) != len(c.want) {
			t.Errorf("%s: %+v", name, got)
			continue
		}
		for i := range got {
			if got[i] != c.want[i] {
				t.Errorf("%s: %+v, not %+v", name, got[i], c.want[i])
			}
		}
	}
}

// Apple's figures of 2017 were last filed in 2019, those of 2018 in 2020.
func TestTodaysShares(t *testing.T) {
	v := func(x float64) *float64 { return &x }
	filed := Financials{
		Years: []Period{{End: "2017-09-30", EPS: v(9.21), EPSFiled: "2019-10-31"}, {End: "2018-09-29", EPS: v(2.98), EPSFiled: "2020-10-30"}, {End: "2019-09-28"}},
		EPS12: &Amount{Value: 12.4, Date: "2020-06-27", Filed: "2019-10-31", Parts: []Part{{11.89, "2019-10-31"}, {2.6, "2020-10-30"}, {-8.4, "2020-07-31"}}},
	}
	src := splitSource{filed}
	s, err := New(src, t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	s.Splits = func(context.Context, string) ([]events.Division, bool) {
		return []events.Division{{Date: "2014-06-09", New: 7, Old: 1}, {Date: "2020-08-31", New: 4, Old: 1}}, true
	}
	for range 2 { // the second time from memory
		f := s.Financials(context.Background(), "US:AAPL").Data
		if *f.Years[0].EPS != 2.3025 || *f.Years[1].EPS != 2.98 || f.Years[2].EPS != nil {
			t.Errorf("%v %v", *f.Years[0].EPS, *f.Years[1].EPS)
		}
		if want := 11.89/4 + 2.6 - 8.4/4; math.Abs(f.EPS12.Value-want) > 1e-4 || f.EPS12.Parts != nil {
			t.Errorf("%+v, not %v", f.EPS12, want)
		}
		if len(f.Splits) != 1 || f.Splits[0] != (Split{"2020-08-31", "4:1"}) || f.SplitsUnknown || f.Restated != nil {
			t.Errorf("%+v", f)
		}
	}
	s.Splits = func(context.Context, string) ([]events.Division, bool) { return nil, false }
	if f := s.Financials(context.Background(), "US:AAPL").Data; !f.SplitsUnknown || *f.Years[0].EPS != 9.21 {
		t.Errorf("without a source of splits: %+v", f)
	}
}

type splitSource struct{ f Financials }

func (s splitSource) Profile(context.Context, string) (Profile, error)       { return Profile{}, ErrNone }
func (s splitSource) Financials(context.Context, string) (Financials, error) { return s.f, nil }
func (s splitSource) Coins(context.Context) ([]Coin, error)                  { return nil, ErrNone }
func (s splitSource) Chain(context.Context, string) (Chain, error)           { return Chain{}, ErrNone }
func (s splitSource) News(context.Context, Query) ([]Headline, error)        { return nil, ErrNone }
func (s splitSource) Filings(context.Context, string) ([]Filing, error)      { return nil, ErrNone }
func (s splitSource) Statements(context.Context, string) (Statements, error) {
	return Statements{}, ErrNone
}

func TestLastYearOfTheFilings(t *testing.T) {
	v := func(x float64) *float64 { return &x }
	quarters := []Period{{End: "2025-12-31", Income: v(1)}, {End: "2026-03-31", Income: v(2)}, {End: "2026-06-30", Income: v(3)}, {End: "2026-09-30", Income: v(4)}}
	f := Financials{Years: []Period{{End: "2025-12-31", Income: v(9)}}, Quarters: quarters, EPS12: &Amount{Value: 0.5, Date: "2026-09-30"}}
	if y, ok := f.LastYear(); !ok || y != (Year{EPS: 0.5, Income: 10, End: "2026-09-30"}) {
		t.Errorf("%+v %v", y, ok)
	}
	f.EPS12.Date = "2025-12-31"
	if y, _ := f.LastYear(); y.Income != 9 {
		t.Errorf("a whole year: %+v", y)
	}
	f.EPS12.Date, f.Quarters[1].Income = "2026-09-30", nil
	if y, ok := f.LastYear(); !ok || y.Income != 0 {
		t.Errorf("a quarter is missing: %+v", y)
	}
	f.SplitsUnknown = true
	if _, ok := f.LastYear(); ok {
		t.Error("of shares nobody knows")
	}
}

// JSON has no infinity: figures a source made up must not cost the answer.
func TestAbsurdFiguresAndSplits(t *testing.T) {
	v := 5.0
	f := Financials{Years: []Period{{End: "2017-09-30", EPS: &v, EPSFiled: "2000-01-01"}}, EPS12: &Amount{Parts: []Part{{5, "2000-01-01"}}}}
	for _, ratio := range [][2]float64{{1, 1e5}, {1e5, 1}} {
		var list []events.Division
		for i := range 100 {
			list = append(list, events.Division{Date: fmt.Sprintf("2020-%02d-%02d", i/28+1, i%28+1), New: ratio[0], Old: ratio[1]})
		}
		if _, err := json.Marshal(f.inShares(list, true)); err != nil {
			t.Error(err)
		}
	}
	x := func(v float64, filed string) fact {
		return fact{Start: "2025-01-01", End: "2025-12-31", Value: &v, Filed: filed}
	}
	all := facts{
		"us-gaap:EarningsPerShareDiluted":                         {"USD/shares": {x(1.7e308, "2026-02-01")}},
		"us-gaap:NetIncomeLoss":                                   {"USD": {x(1.7e308, "2026-02-01"), x(5, "2026-03-01")}},
		"us-gaap:WeightedAverageNumberOfDilutedSharesOutstanding": {"shares": {x(1e-200, "2026-02-01"), x(1e200, "2026-03-01")}},
	}
	if _, err := json.Marshal(all.report()); err != nil {
		t.Error(err)
	}
	// The last twelve months are the year and the half since, without that of the year before.
	eps := all["us-gaap:EarningsPerShareDiluted"]
	for _, half := range [][2]string{{"2026-01-01", "2026-06-30"}, {"2025-01-01", "2025-06-30"}} {
		x := x(1.7e308, "2026-08-01")
		x.Start, x.End = half[0], half[1]
		eps["USD/shares"] = append(eps["USD/shares"], x)
	}
	quarter := x(5, "2026-08-01")
	quarter.Start, quarter.End = "2026-04-01", "2026-06-30"
	all["us-gaap:NetIncomeLoss"]["USD"] = append(all["us-gaap:NetIncomeLoss"]["USD"], quarter)
	if _, err := json.Marshal(all.report()); err != nil {
		t.Error(err)
	}
}
