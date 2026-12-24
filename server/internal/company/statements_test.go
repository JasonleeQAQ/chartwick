package company

import (
	"math"
	"os"
	"strings"
	"testing"

	"chartwick/internal/events"
)

func filedOf(t *testing.T, name string, splits ...events.Division) (Statements, facts) {
	t.Helper()
	file, err := os.Open("testdata/" + name + ".json")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	_, all, err := readFacts(file, tags, moreTags)
	if err != nil {
		t.Fatal(err)
	}
	s := all.statements()
	s.splits = stepsOf(splits, s.Restated)
	return s, all
}

func valueAt(t *testing.T, s Statements, id, period, end string) Dated {
	t.Helper()
	list, ok := s.AsFiled(id, period)
	if !ok {
		t.Fatalf("no %s of %s", id, period)
	}
	for _, d := range list {
		if d.End == end {
			return d
		}
	}
	t.Fatalf("no %s %s of %s", id, period, end)
	return Dated{}
}

// The figures are those of Apple's own reports.
func TestFiguresWithTheirDays(t *testing.T) {
	s, _ := filedOf(t, "filed-aapl")
	for _, c := range []struct {
		id, period, end, filed string
		want                   float64
	}{
		{"TOTAL_REVENUE", "FY", "2026-09-26", "2026-11-03", 478834e6},
		{"TOTAL_REVENUE", "FQ", "2026-09-26", "2026-11-03", 114477e6}, // the year less nine months
		{"TOTAL_REVENUE", "TTM", "2026-09-26", "2026-11-03", 478834e6},
		{"NET_INCOME", "FQ", "2026-09-26", "2026-11-03", 30711e6},
		{"EARNINGS_PER_SHARE_DILUTED", "TTM", "2026-09-26", "2026-11-03", 8.98},
		{"GROSS_PROFIT", "FY", "2026-09-26", "2026-11-03", 233602e6},
		{"GROSS_MARGIN", "FY", "2026-09-26", "2026-11-03", 233602.0 / 478834 * 100},
		{"FREE_CASH_FLOW", "FY", "2026-09-26", "2026-11-03", valueAt(t, s, "CASH_F_OPERATING_ACTIVITIES", "FY", "2026-09-26").V - 9041e6},
		{"TOTAL_DEBT", "FY", "2026-09-26", "2026-11-03", (68208 + 9906 + 1997) * 1e6},
		{"CASH_N_SHORT_TERM_INVEST", "FQ", "2026-09-26", "2026-11-03", (36305 + 20417) * 1e6},
		{"TOTAL_SHARES_OUTSTANDING", "FQ", "2026-09-26", "2026-11-03", 14532259e3},
	} {
		if d := valueAt(t, s, c.id, c.period, c.end); math.Abs(d.V-c.want) > 1e-9*math.Abs(c.want) || d.Filed != c.filed {
			t.Errorf("%s %s %+v, want %v filed %s", c.id, c.period, d, c.want, c.filed)
		}
	}
	for id := range formulas {
		if id == "GOODWILL" || id == "TANGIBLE_EQUITY" || strings.HasPrefix(id, "INTER") { // Apple tells neither
			continue
		}
		for _, period := range []string{"FQ", "FY", "TTM"} {
			list, ok := s.AsFiled(id, period)
			if !ok || len(list) < 2 {
				t.Errorf("%d values of %s %s", len(list), id, period)
			}
			for i, d := range list {
				if d.Filed <= d.End || i > 0 && (d.End <= list[i-1].End || d.Filed < list[i-1].Filed) {
					t.Errorf("%s %s: %+v after %+v", id, period, d, list[max(i-1, 0)])
				}
			}
		}
	}
	if _, ok := s.AsFiled("TOTAL_REVENUE", "FH"); ok {
		t.Error("half a year")
	}
	if _, ok := s.AsFiled("NONSENSE", "FQ"); ok {
		t.Error("an id nobody knows")
	}

	// It reports once a year, so the last twelve months are its year.
	s, _ = filedOf(t, "facts-tsm")
	if d := valueAt(t, s, "TOTAL_REVENUE", "TTM", "2024-12-31"); s.Currency != "TWD" || d.V != 2894307700000 {
		t.Errorf("%s %+v", s.Currency, d)
	}
}

// Twelve months are what the panel of the stock has, whichever way they add up.
func TestTwelveMonthsAgree(t *testing.T) {
	for _, name := range []string{"aapl", "jpm"} {
		f := reportOf(t, name)
		s, _ := filedOf(t, "facts-"+name)
		list, _ := s.Newest("EARNINGS_PER_SHARE_DILUTED", "TTM")
		if len(list) == 0 || f.EPS12 == nil || list[len(list)-1].V != f.EPS12.Value || list[len(list)-1].End != f.EPS12.Date {
			t.Errorf("%s: %+v, the panel has %+v", name, list, f.EPS12)
		}
	}
}

// Nvidia split 4 for 1 in 2021 and 10 for 1 in 2024. What it filed before,
// taken into the shares of today, is what it later wrote of the same periods.
func TestFiguresAfterSplits(t *testing.T) {
	s, _ := filedOf(t, "filed-nvda", events.Division{Date: "2021-07-20", New: 4, Old: 1}, events.Division{Date: "2024-06-10", New: 10, Old: 1})
	compared := 0
	for _, period := range []string{"FQ", "FY"} {
		by := map[string]Dated{}
		newest, _ := s.Newest("EARNINGS_PER_SHARE_DILUTED", period)
		for _, d := range newest {
			by[d.End] = d
		}
		list, _ := s.AsFiled("EARNINGS_PER_SHARE_DILUTED", period)
		for _, d := range list {
			f := by[d.End]
			if d.V < 0 || d.V > 10 {
				t.Errorf("%s %+v", period, d)
			}
			if f.Filed == d.Filed {
				continue
			}
			if compared++; math.Abs(d.V-f.V) > 0.0151 { // rounded to cents, the last quarter four times
				t.Errorf("%s %+v, later %+v", period, d, f)
			}
		}
	}
	if compared < 10 {
		t.Errorf("%d compared", compared)
	}
	// 2.94 of the year less 0.60, 0.67 and 0.78: the first was filed as 5.98.
	if d := valueAt(t, s, "EARNINGS_PER_SHARE_DILUTED", "FQ", "2025-01-26"); math.Abs(d.V-0.89) > 0.011 {
		t.Errorf("the last quarter %+v", d)
	}
	for end, want := range map[string]float64{"2024-01-28": 24.64e9, "2021-01-31": 24.8e9} {
		if d := valueAt(t, s, "TOTAL_SHARES_OUTSTANDING", "FY", end); math.Abs(d.V-want) > 0.05e9 {
			t.Errorf("shares %+v, want %v", d, want)
		}
	}
}

// Some companies report the last twelve months with each quarter: those are
// of no year, neither in a script nor in the panel of the stock.
func TestTwelveMonthsAreNoYear(t *testing.T) {
	v := func(start, end, filed string, x float64) fact { return fact{start, end, &x, filed} }
	list := []fact{
		v("2024-01-01", "2024-12-31", "2025-02-01", 100), v("2025-01-01", "2025-03-31", "2025-05-01", 30), v("2024-04-01", "2025-03-31", "2025-05-01", 105),
		v("2025-04-01", "2025-06-30", "2025-08-01", 31), v("2025-01-01", "2025-06-30", "2025-08-01", 61), v("2024-07-01", "2025-06-30", "2025-08-01", 110),
		v("2025-07-01", "2025-09-30", "2025-11-01", 32), v("2025-01-01", "2025-09-30", "2025-11-01", 93), v("2024-10-01", "2025-09-30", "2025-11-01", 115),
		v("2025-01-01", "2025-12-31", "2026-02-01", 130),
	}
	all := facts{"us-gaap:NetIncomeLoss": {"USD": list}}
	years, _ := all.statements().AsFiled("NET_INCOME", "FY")
	if len(years) != 2 || years[1] != (Dated{End: "2025-12-31", Filed: "2026-02-01", V: 130}) {
		t.Errorf("%+v", years)
	}
	if f := all.report(); len(f.Years) != 2 || f.Years[0].End != "2024-12-31" || len(f.Quarters) != 4 || *f.Quarters[3].Income != 37 {
		t.Errorf("%+v", f)
	}
}

// Of two tags with the same figures one fills the gaps of the other, and what
// a later filing tells by itself was known before as a difference.
func TestFiguresAreKnownFromTheFirstDay(t *testing.T) {
	v := func(start, end, filed string, x float64) fact { return fact{start, end, &x, filed} }
	all := facts{
		"us-gaap:Revenues": {"USD": {v("2023-01-01", "2023-12-31", "2026-02-01", 90), v("2025-01-01", "2025-12-31", "2026-02-01", 130)}},
		"us-gaap:SalesRevenueNet": {"USD": {
			v("2023-01-01", "2023-12-31", "2024-02-01", 90), v("2024-01-01", "2024-12-31", "2025-02-01", 100),
			v("2024-01-01", "2024-03-31", "2024-05-01", 20), v("2024-01-01", "2024-06-30", "2024-08-01", 45), v("2024-04-01", "2024-06-30", "2025-08-01", 26),
		}},
		"dei:EntityCommonStockSharesOutstanding": {"shares": {v("", "2025-01-20", "2025-02-01", 7), v("", "2024-07-15", "2024-08-01", 8), v("", "2023-01-10", "2023-02-01", 9)}},
	}
	s := all.statements()
	years, _ := s.AsFiled("TOTAL_REVENUE", "FY")
	if len(years) != 3 || years[0].Filed != "2024-02-01" || years[1].V != 100 {
		t.Errorf("%+v", years)
	}
	if d := valueAt(t, s, "TOTAL_REVENUE", "FQ", "2024-06-30"); d.V != 25 || d.Filed != "2024-08-01" {
		t.Errorf("%+v", d)
	}
	shares, _ := s.AsFiled("TOTAL_SHARES_OUTSTANDING", "FQ")
	if len(shares) != 2 || shares[0] != (Dated{End: "2024-06-30", Filed: "2024-08-01", V: 8}) || shares[1].End != "2024-12-31" {
		t.Errorf("%+v", shares)
	}
}

// Alphabet's dividends came under another tag from the middle of 2026 on.
func TestAFigureThatChangedItsTag(t *testing.T) {
	at := func(start, end string, v float64, filed string) fact {
		return fact{Start: start, End: end, Value: &v, Filed: filed}
	}
	old, now := "us-gaap:PaymentsOfDividends", "us-gaap:PaymentsOfOrdinaryDividends"
	all := facts{
		old: {"USD": {at("2025-01-01", "2025-06-30", 4977, "2025-07-24"), at("2026-01-01", "2026-03-31", 2542, "2026-04-30")}},
		now: {"USD": {at("2025-01-01", "2025-06-30", 4977, "2026-07-23"), at("2026-01-01", "2026-06-30", 5231, "2026-07-23")}},
	}
	if q := all.series(moreTags["paidOut"], "USD", true, false).quarters["2026-06-30"]; q.v != 5231-2542 || !q.derived {
		t.Errorf("%+v", q)
	}
	all[now]["USD"][0] = at("2025-01-01", "2025-06-30", 5000, "2026-07-23") // it is another figure
	if q, ok := all.series(moreTags["paidOut"], "USD", true, false).quarters["2026-06-30"]; ok {
		t.Errorf("%+v", q)
	}
}
