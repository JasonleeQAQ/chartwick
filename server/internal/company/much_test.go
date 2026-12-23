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
