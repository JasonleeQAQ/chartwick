package company

import (
	"context"
	"math"
	"strings"
	"testing"
)

func TestPageOfStatements(t *testing.T) {
	s, _ := filedOf(t, "filed-aapl")
	p, ok := s.page("FY")
	if !ok || !p.Quarterly || p.Currency != "USD" || len(p.Ends) != 3 || len(p.Ends) != len(p.Filed) {
		t.Fatalf("%v %v %v", ok, p.Ends, p.Filed)
	}
	last := len(p.Ends) - 1
	if p.Ends[last] != "2026-09-26" || p.Filed[last] != "2026-11-03" {
		t.Errorf("%s filed %s", p.Ends[last], p.Filed[last])
	}
	for id, want := range map[string]float64{"TOTAL_REVENUE": 478834e6, "GROSS_PROFIT": 233602e6, "CAPITAL_EXPENDITURES": -9041e6} {
		if v := p.Rows[id][last]; v == nil || *v != want {
			t.Errorf("%s %v", id, v)
		}
	}
	at := func(id string) float64 {
		if row := p.Rows[id]; row != nil && row[last] != nil {
			return *row[last]
		}
		t.Errorf("no %s", id)
		return math.NaN()
	}
	near := func(what string, got, want float64) {
		t.Helper()
		if math.Abs(got-want) > 1e-4*max(1, math.Abs(want)) {
			t.Errorf("%s %v, not %v", what, got, want)
		}
	}
	near("operating expenses", at("OPERATING_EXPENSES"), at("GROSS_PROFIT")-at("OPER_INCOME"))
	mean := func(id string) float64 { return (at(id) + *p.Rows[id][last-1]) / 2 }
	near("return on equity", at("RETURN_ON_EQUITY"), at("NET_INCOME")/mean("TOTAL_EQUITY")*100)
	near("as others have it", math.Round(at("RETURN_ON_EQUITY")*100)/100, 142.26)
	near("return on assets", math.Round(at("RETURN_ON_ASSETS")*100)/100, 34.61)
	near("return on invested capital", at("RETURN_ON_INVESTED_CAPITAL"), at("NET_INCOME")/(mean("TOTAL_EQUITY")+mean("TOTAL_DEBT"))*100)
	near("current ratio", at("CURRENT_RATIO"), at("TOTAL_CURRENT_ASSETS")/at("TOTAL_CURRENT_LIABILITIES"))
	near("net debt", at("NET_DEBT"), at("TOTAL_DEBT")-at("CASH_N_SHORT_TERM_INVEST"))
	near("growth", at("REVENUE_ONE_YEAR_GROWTH"), (at("TOTAL_REVENUE") / *p.Rows["TOTAL_REVENUE"][last-1] - 1)*100)

	q, _ := s.page("FQ")
	i := len(q.Ends) - 1
	near("return of a quarter is of twelve months", *q.Rows["RETURN_ON_EQUITY"][i], at("RETURN_ON_EQUITY"))
	near("growth of a quarter", *q.Rows["REVENUE_ONE_YEAR_GROWTH"][i], (*q.Rows["TOTAL_REVENUE"][i] / *q.Rows["TOTAL_REVENUE"][i-4] - 1)*100)
	for id, row := range q.Rows {
		if len(row) != len(q.Ends) {
			t.Errorf("%s has %d of %d", id, len(row), len(q.Ends))
		}
	}
	if _, ok := s.page("FH"); ok {
		t.Error("half a year")
	}
	s, _ = filedOf(t, "facts-tsm")
	if p, _ := s.page("TTM"); p.Quarterly || p.Currency != "TWD" || len(p.Ends) == 0 {
		t.Errorf("a yearly report %+v", p)
	}
}

func TestGrowthOfALossIsNone(t *testing.T) {
	got := grown([]Dated{{End: "2024-12-31", V: -5}, {End: "2025-12-31", V: 4, Filed: "2026-02-01"}, {End: "2026-12-31", V: 6, Filed: "2027-02-01"}, {End: "2029-12-31", V: 9}})
	if len(got) != 1 || got[0] != (Dated{End: "2026-12-31", Filed: "2027-02-01", V: 50}) {
		t.Errorf("%+v", got)
	}
}

const papers = `{"cik":"1","tickers":["BRK.B"],"filings":{"recent":{
 "accessionNumber":["0000320193-26-000010","0000320193-26-000011","0000320193-26-000012","../../evil","0000320193-26-000014"],
 "filingDate":["2026-10-30","2026-11-03","2026-11-04","2026-11-05","2026-11-06"],
 "reportDate":["2026-10-30","2026-09-26","","",""],"acceptanceDateTime":[1,2],
 "form":["8-K","10-K","4","10-Q","10-K/A"],"items":["2.02,9.01,<b>","","","",""],
 "primaryDocument":["a8-k.htm","x/aapl.htm","form4.xml","b.htm","../../evil.htm"],"primaryDocDescription":["8-K","Annual  report","","",""]},"files":[{}]}}`

func TestFilings(t *testing.T) {
	list, err := readFilings(strings.NewReader(papers), "0000320193", "BRK-B")
	if err != nil || len(list) != 3 {
		t.Fatalf("%v %+v", err, list)
	}
	const base = "https://www.sec.gov/Archives/edgar/data/320193/"
	if f := list[0]; f.Form != "10-K/A" || f.URL != base+"000032019326000014/0000320193-26-000014-index.htm" {
		t.Errorf("a path of its own %+v", f)
	}
	if f := list[1]; f.Title != "Annual report" || f.Of != "2026-09-26" || f.URL != base+"000032019326000011/x/aapl.htm" {
		t.Errorf("%+v", f)
	}
	if f := list[2]; f.Title != "" || strings.Join(f.Items, " ") != "2.02 9.01" {
		t.Errorf("%+v", f)
	}
	timed := strings.Replace(papers, `[1,2]`, `["2026-10-30T20:30:28.000Z"]`, 1)
	if list, err := readFilings(strings.NewReader(timed), "0000320193", "BRK-B"); err != nil || list[2].At != 1793392228 || list[1].At != 0 {
		t.Errorf("when it was filed: %v %+v", err, list)
	}
	if _, err := readFilings(strings.NewReader(papers), "0000320193", "AAPL"); err != ErrNone {
		t.Errorf("of another company: %v", err)
	}
	if _, err := readFilings(strings.NewReader(papers[:300]), "1", "BRK-B"); err == nil {
		t.Error("a part was taken for the whole")
	}
	w, asked := web(t, map[string]string{"/submissions/": "submissions-aapl.json"})
	if _, err := w.Filings(context.Background(), "NOSUCH"); err != ErrNone || asked.Load() != 0 {
		t.Errorf("%v after %d", err, asked.Load())
	}
}

// Figures a source made up must not cost the answer: JSON has no infinity.
func TestAbsurdStatements(t *testing.T) {
	s := Statements{Currency: "USD", Quarters: map[string][]Dated{}, Years: map[string][]Dated{
		"revenue": {{End: "2024-12-31", Filed: "2025-02-01", V: 1e-300}, {End: "2025-12-31", Filed: "2026-02-01", V: 1.7e308}},
		"income":  {{End: "2024-12-31", Filed: "2025-02-01", V: 1.7e308}, {End: "2025-12-31", Filed: "2026-02-01", V: -1.7e308}},
	}}
	for id := range formulas {
		for _, list := range [][]Dated{first(s.Newest(id, "FY")), first(s.AsFiled(id, "FY"))} {
			for _, d := range list {
				if math.IsInf(d.V, 0) || math.IsNaN(d.V) {
					t.Errorf("%s: %+v", id, d)
				}
			}
		}
	}
}

func first(list []Dated, _ bool) []Dated { return list }
