package events

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"candle/market"
)

// refusedAddress is the web as seen from where Nasdaq and Yahoo do not answer;
// the filings are Apple's, recorded there on 22 December 2026.
func refusedAddress(t *testing.T, filings string) (*Web, *atomic.Int32) {
	t.Helper()
	var refused atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		file := ""
		switch {
		case strings.HasSuffix(r.URL.Path, "/submissions/CIK0000320193.json"):
			file = filings
		case strings.HasSuffix(r.URL.Path, "/CIK0000320193/us-gaap/EarningsPerShareDiluted.json"):
			file = "sec_eps"
		case strings.HasPrefix(r.URL.Path, "/submissions/"), strings.HasPrefix(r.URL.Path, "/api/xbrl/"):
			w.WriteHeader(http.StatusNotFound)
			return
		default:
			refused.Add(1)
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		data, err := os.ReadFile("testdata/" + file + ".json")
		if err != nil {
			t.Error(err)
		}
		_, _ = w.Write(data)
	}))
	t.Cleanup(srv.Close)
	w := NewWeb()
	w.SEC, w.pause = srv.URL, 0
	w.Nasdaq = strings.Replace(srv.URL, "127.0.0.1", "localhost", 1)
	w.Yahoo = w.Nasdaq
	w.Actions = func(context.Context, string) ([]market.Action, error) {
		return []market.Action{{Date: "2020-08-31", New: 4, Old: 1}, {Date: "2026-11-12", Dividend: 0.27}}, nil
	}
	return w, &refused
}

func TestEventsWhereNasdaqAndYahooRefuse(t *testing.T) {
	w, refused := refusedAddress(t, "sec_filings")
	f, err := w.Events(context.Background(), "US:AAPL")
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(f.Sources, []string{"SEC", "Sina"}) || !slices.Equal(f.Lacks, []string{"estimates"}) {
		t.Fatalf("from %v, lacks %v", f.Sources, f.Lacks)
	}
	by := map[string]Event{}
	for _, e := range f.Events {
		by[e.Date] = e
	}
	if e := by["2026-07-30"]; e.Kind != Earnings || e.Period != "Jun 2026" || e.EPS == nil || *e.EPS != 2.02 || e.YearEPS != nil {
		t.Errorf("a quarter: %+v", e)
	}
	// The last quarter has no number of its own in the filings: the year's is not taken for it.
	if e := by["2026-11-02"]; e.Period != "Sep 2026" || e.EPS != nil || e.YearEPS == nil || *e.YearEPS != 8.98 {
		t.Errorf("the year: %+v", e)
	}
	if e := by["2026-01-29"]; e.Period != "Dec 2025" || *e.EPS != 2.84 {
		t.Errorf("the first quarter: %+v", e)
	}
	if by["2020-08-31"].Ratio != "4:1" || by["2026-11-12"].Amount != 0.27 || by["2026-11-12"].Kind != Dividend {
		t.Errorf("Sina's: %+v", f.Events[len(f.Events)-2:])
	}
	for _, e := range f.Events {
		if e.Expected || e.Forecast != nil || e.Source == "" {
			t.Errorf("made up: %+v", e)
		}
	}
	// A host that refused is not asked for the next symbol.
	n := refused.Load()
	if n != 1 {
		t.Errorf("asked %d times", n)
	}
	f, err = w.Events(context.Background(), "US:SPY") // a fund: no reports, and that is no failure
	if refused.Load() != n || err != nil || !slices.Contains(f.Lacks, "earnings") {
		t.Errorf("SPY: %d requests, %v, %+v", refused.Load(), err, f)
	}
}

func TestReportsOfFilings(t *testing.T) {
	var s submissions
	add := func(form, filed, end, items string) {
		r := &s.Filings.Recent
		r.Form, r.Filed, r.Report, r.Items = append(r.Form, form), append(r.Filed, filed), append(r.Report, end), append(r.Items, items)
	}
	add("8-K", "2026-12-17", "2026-12-16", "2.02,9.01") // released, the 10-Q is still to come
	add("8-K", "2026-12-01", "2026-12-01", "5.02")
	add("10-Q", "2026-10-02", "2026-08-28", "")
	add("8-K", "2026-09-25", "2026-09-25", "2.02")
	add("8-K", "2026-09-02", "2026-09-02", "2.02,7.01") // a warning some weeks before
	add("10-Q", "2026-06-30", "2026-05-29", "")         // no release
	add("10-Q", "bad", "", "")
	got := s.reports()
	want := []report{{"2026-12-16", "2026-11-27"}, {"2026-09-25", "2026-08-28"}, {"2026-06-30", "2026-05-29"}}
	if !slices.Equal(got, want) {
		t.Fatalf("%+v", got)
	}
	if m := monthOf("2026-10-03"); m != "Sep 2026" {
		t.Error(m)
	}
}

// A number that belongs to another company is not taken.
func TestFilingsMustNameTheSymbol(t *testing.T) {
	w, _ := refusedAddress(t, "sec_filings")
	defer func(old func() map[string]string) { cikOf = old }(cikOf)
	cikOf = func() map[string]string { return map[string]string{"MSFT": "320193"} }
	if got, err := w.secEarnings(context.Background(), "MSFT"); err == nil {
		t.Fatalf("Apple's for Microsoft: %+v", got)
	}
}

func TestFallbackKeepsWhatWasKnown(t *testing.T) {
	v := func(f float64) *float64 { return &f }
	old := []Event{{Kind: Earnings, Date: "2026-11-02", Period: "Sep 2026", EPS: v(2.05), Forecast: v(1.98), Surprise: v(3.54)},
		{Kind: Dividend, Date: "2026-11-12", Amount: 0.27, Currency: "USD", Paid: "2026-11-16"}, {Kind: Earnings, Date: "2027-02-04", Expected: true}}
	got := merge(old, []Event{{Kind: Earnings, Date: "2026-11-02", Period: "Sep 2026", YearEPS: v(8.98), Source: "SEC"},
		{Kind: Dividend, Date: "2026-11-12", Amount: 0.27, Currency: "USD", Source: "Sina"}}, time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC))
	if len(got) != 3 || got[0].EPS == nil || *got[0].EPS != 2.05 || *got[0].Forecast != 1.98 || got[0].Source != "" || got[1].Paid != "2026-11-16" || !got[2].Expected {
		t.Fatalf("%+v", got)
	}
}
