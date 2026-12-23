package company

import (
	"context"
	"errors"
	"maps"
	"testing"
	"time"

	"chartwick/internal/events"
)

func TestLatestIsTheLastColumnOfThePage(t *testing.T) {
	for _, name := range []string{"filed-aapl", "filed-nvda", "facts-tsm"} {
		s, _ := filedOf(t, name)
		got := s.Latest()
		for period, c := range got.Periods {
			p, _ := s.page(period)
			last, n := len(p.Ends)-1, 0
			if c.End != p.Ends[last] || c.Filed != p.Filed[last] || got.Currency != p.Currency || got.Quarterly != p.Quarterly {
				t.Errorf("%s %s: %+v", name, period, c)
			}
			for id, row := range p.Rows {
				if row[last] == nil {
					continue
				}
				if n++; c.Values[id] != *row[last] {
					t.Errorf("%s %s %s: %v, not %v", name, period, id, c.Values[id], *row[last])
				}
			}
			if n != len(c.Values) || n < 8 {
				t.Errorf("%s %s: %d of %d figures", name, period, len(c.Values), n)
			}
		}
		if _, ok := got.Periods["FQ"]; ok != got.Quarterly || len(got.Periods) < 2 {
			t.Errorf("%s: %d periods", name, len(got.Periods))
		}
	}
}

// A page without a period says why.
func TestWhyAPageIsEmpty(t *testing.T) {
	q := func(ends ...string) Statements {
		s := Statements{Currency: "USD", Quarters: map[string][]Dated{}, Years: map[string][]Dated{}}
		for _, end := range ends {
			s.Quarters["revenue"] = append(s.Quarters["revenue"], Dated{End: end, Filed: "2026-11-01", V: 1})
		}
		return s
	}
	year := Statements{Currency: "TWD", Years: map[string][]Dated{"revenue": {{End: "2025-12-31", Filed: "2026-04-01", V: 1}}}}
	for _, x := range []struct {
		s           Statements
		period, why string
	}{
		{q("2026-03-31", "2026-06-30", "2026-09-30"), "TTM", "few"},
		{q("2026-03-31", "2026-06-30", "2026-09-30"), "FY", "few"},
		{q("2026-03-31", "2026-06-30", "2026-09-30"), "FQ", ""},
		{q("2025-03-31", "2025-09-30", "2026-03-31", "2026-09-30"), "TTM", "gap"},
		{year, "FQ", "yearly"},
		{year, "TTM", ""},
	} {
		if p, _ := x.s.page(x.period); p.Why != x.why || (len(p.Ends) == 0) != (x.why != "") {
			t.Errorf("%s: %q, %d periods", x.period, p.Why, len(p.Ends))
		}
	}
}

const (
	newNumber = `{"cik":2115436,"entityName":"ExxonMobil Holdings Corporation","facts":{"us-gaap":{"NetIncomeLoss":{"units":{"USD":[
 {"start":"2025-04-01","end":"2025-06-30","val":7082,"filed":"2026-08-03","form":"10-Q"},
 {"start":"2026-04-01","end":"2026-06-30","val":14525,"filed":"2026-08-03","form":"10-Q"},
 {"start":"2026-07-01","end":"2026-09-30","val":15413,"filed":"2026-11-02","form":"10-Q"}]}}}}}`
	oldNumber = `{"cik":34088,"entityName":"EXXON MOBIL CORP","facts":{"us-gaap":{"NetIncomeLoss":{"units":{"USD":[
 {"start":"2025-04-01","end":"2025-06-30","val":7082,"filed":"2025-08-04","form":"10-Q"},
 {"start":"2025-07-01","end":"2025-09-30","val":7548,"filed":"2025-11-03","form":"10-Q"},
 {"start":"2025-01-01","end":"2025-09-30","val":22343,"filed":"2025-11-03","form":"10-Q"},
 {"start":"2025-01-01","end":"2025-12-31","val":28844,"filed":"2026-02-18","form":"10-K"},
 {"start":"2026-01-01","end":"2026-03-31","val":4183,"filed":"2026-05-04","form":"10-Q"},
 {"start":"2026-04-01","end":"2026-06-30","val":99999,"filed":"2026-08-03","form":"10-Q"}]}}}}}`
)

func TestABusinessGoesOnUnderAnotherNumber(t *testing.T) {
	answers := map[string]string{
		"/submissions/CIK0002115436":  `text {"name":"ExxonMobil Holdings Corp","tickers":["XOM"],"filings":{}}`,
		"/companyfacts/CIK0002115436": "text " + newNumber, "/companyfacts/CIK0000034088": "text " + oldNumber,
	}
	w, _ := web(t, answers)
	s, err := w.Statements(context.Background(), "XOM")
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]float64{}
	for _, d := range s.Quarters["income"] {
		got[d.End] = d.V
	}
	// The last quarter of 2025 is the year without the nine months; what the old one filed after the change is not the company's.
	if want := map[string]float64{"2025-06-30": 7082, "2025-09-30": 7548, "2025-12-31": 6501, "2026-03-31": 4183, "2026-06-30": 14525, "2026-09-30": 15413}; !maps.Equal(got, want) {
		t.Errorf("%v", got)
	}
	if x := s.Latest().Periods["TTM"]; x.End != "2026-09-30" || x.Values["NET_INCOME"] != 40622 {
		t.Errorf("%+v", x)
	}
	if first := s.Quarters["income"][0]; first.Filed != "2025-08-04" {
		t.Errorf("known since %s", first.Filed)
	}
	// Half a history would look like a whole one.
	answers["/companyfacts/CIK0000034088"] = "status 500"
	w, _ = web(t, answers)
	if _, err = w.Statements(context.Background(), "XOM"); err == nil {
		t.Error("without the years before")
	}
}

func TestLatestAsksTheSourceAndKeepsNothing(t *testing.T) {
	w, asked := web(t, map[string]string{"/submissions/": "submissions-aapl.json", "/companyfacts/": "facts-aapl.json"})
	s, err := New(w, t.TempDir(), func() time.Time { return time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC) })
	if err != nil {
		t.Fatal(err)
	}
	for n := range 2 {
		x, err := s.Latest(context.Background(), "US:AAPL", nil, true)
		if err != nil || x.Periods["TTM"].Values["TOTAL_REVENUE"] == 0 || x.SplitsUnknown {
			t.Fatalf("%v %+v", err, x)
		}
		if asked.Load() != int32(n+2) { // the symbols of the number are asked for once
			t.Errorf("%d requests", asked.Load())
		}
	}
	if _, err := s.Latest(context.Background(), "BINANCE:BTCUSDT", nil, true); !errors.Is(err, ErrNone) {
		t.Errorf("%v", err)
	}
	var told int64
	s.Splits = func(context.Context, string) ([]events.Division, bool) { return nil, true }
	s.Filed = func(symbol string, asOf int64, x Statements) {
		if told = asOf; symbol != "US:AAPL" || x.SplitsUnknown {
			t.Error(symbol)
		}
	}
	if r := s.Page(context.Background(), "US:AAPL", "TTM"); r.AsOf != told || told == 0 {
		t.Errorf("told of %d", told)
	}
	w, _ = web(t, map[string]string{"/submissions/": "status 403"})
	s, _ = New(w, t.TempDir(), nil)
	for range 2 { // and while it rests
		if _, err := s.Latest(context.Background(), "US:AAPL", nil, true); !errors.Is(err, ErrRefused) {
			t.Errorf("%v", err)
		}
	}
}
