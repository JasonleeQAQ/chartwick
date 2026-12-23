package company

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func dayNo(i int) string {
	return time.Date(1900, 1, 1+i, 0, 0, 0, 0, time.UTC).Format(time.DateOnly)
}

// An answer with thousands of years takes a moment, not minutes, and a page
// has no more periods than there can be.
func TestTooManyYears(t *testing.T) {
	var list []string
	for i := range 6000 {
		for _, from := range []int{0, 280} {
			list = append(list, fmt.Sprintf(`{"start":%q,"end":%q,"val":1,"filed":%q}`, dayNo(i+from), dayNo(i+364), dayNo(i+400)))
		}
	}
	_, all, err := readFacts(strings.NewReader(`{"facts":{"us-gaap":{"Revenues":{"units":{"USD":[`+strings.Join(list, ",")+`]}}}}}`), tags, moreTags)
	if err != nil {
		t.Fatal(err)
	}
	began := time.Now()
	s := all.statements()
	if took := time.Since(began); took > 5*time.Second {
		t.Errorf("%v", took)
	}
	if p, _ := s.page("FQ"); len(p.Ends) != mostEnds || p.Ends[mostEnds-1] != dayNo(5999+364) || len(p.Rows["TOTAL_REVENUE"]) != mostEnds || len(p.Filed) != mostEnds {
		t.Errorf("%d periods to %s", len(p.Ends), p.Ends[len(p.Ends)-1])
	}
}

func TestTooManyFilings(t *testing.T) {
	many := strings.Repeat(`"",`, mostFilings) + `""`
	for _, in := range []string{
		`{"tickers":[` + many + `],"filings":{"recent":{"form":[]}}}`,
		`{"tickers":["AAPL"],"filings":{"recent":{"form":[` + many + `]}}}`,
	} {
		if _, err := readFilings(strings.NewReader(in), "1", "AAPL"); err == nil || !strings.Contains(err.Error(), "more than") {
			t.Errorf("%.30s: %v", in, err)
		}
	}
}

// A page looks for the period a year before each: not among thousands.
func TestPageOfTooManyQuarters(t *testing.T) {
	v := 1.0
	var list []fact
	for i := range 12_000 {
		list = append(list, fact{Start: dayNo(i), End: dayNo(i + 90), Filed: dayNo(i + 120), Value: &v})
	}
	s := facts{"us-gaap:Revenues": {"USD": list}, "us-gaap:NetIncomeLoss": {"USD": list}}.statements()
	began := time.Now()
	p, _ := s.page("FQ")
	if took := time.Since(began); took > 3*time.Second {
		t.Errorf("%v", took)
	}
	if len(p.Ends) != mostEnds || p.Ends[mostEnds-1] != dayNo(12_000-1+90) {
		t.Errorf("%d periods", len(p.Ends))
	}
}

func TestSameFigureOfManyNumbers(t *testing.T) {
	many := func(from int) (out []fact) {
		for i := range 60_000 {
			v := float64(from + i)
			out = append(out, fact{Start: "2025-01-01", End: "2025-12-31", Filed: "2026-02-01", Value: &v})
		}
		return out
	}
	began := time.Now()
	if a := many(1); sameFigure(a, many(100_000)) || !sameFigure(a, many(60_000)) {
		t.Error("told wrongly")
	}
	if took := time.Since(began); took > time.Second {
		t.Errorf("%v", took)
	}
}
