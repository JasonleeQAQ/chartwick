package events

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"
)

// Short objects take fifty times their length in memory: only the list of
// filings, which needs it, may be longer than maxReply.
func TestLongAnswersAreRefused(t *testing.T) {
	body := `{"units":{"USD/shares":[` + strings.Repeat("{},", maxReply/3) + `{}]}}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, body) }))
	defer srv.Close()
	w := NewWeb()
	w.pause = 0
	var c concept
	if err := w.get(context.Background(), srv.URL, &c); err == nil || len(c.Units) > 0 {
		t.Errorf("%v, %d", err, len(c.Units))
	}
	var s submissions
	if err := w.get(context.Background(), srv.URL, &s); err != nil {
		t.Error(err)
	}
	body = strings.Repeat(" ", maxFiled) + "{}"
	if err := w.get(context.Background(), srv.URL, &s); err == nil {
		t.Error("no limit for filings")
	}
}

func TestTooManyFilings(t *testing.T) {
	many := strings.Repeat(`"",`, mostFilings) + `""`
	for _, in := range []string{`{"tickers":[` + many + `]}`, `{"filings":{"recent":{"form":[` + many + `]}}}`} {
		var s submissions
		if err := s.read(strings.NewReader(in)); err == nil || !strings.Contains(err.Error(), "more than") {
			t.Errorf("%.30s: %v", in, err)
		}
	}
}

// As many releases and reports as fit into an answer, none of which belong
// together, take a moment, not minutes.
func TestReportsOfManyFilings(t *testing.T) {
	day := func(i int) string { return time.Date(1000, 1, 1+i, 0, 0, 0, 0, time.UTC).Format(time.DateOnly) }
	var s submissions
	r := &s.Filings.Recent
	for i := range mostFilings / 2 {
		r.Form = append(r.Form, "8-K", "10-Q")
		r.Filed = append(r.Filed, day(1_000_000+i), day(i+1))
		r.Report = append(r.Report, "", day(i))
		r.Items = append(r.Items, "2.02", "")
	}
	began := time.Now()
	list := s.reports()
	if took := time.Since(began); took > 3*time.Second {
		t.Errorf("%v", took)
	}
	if len(list) != mostEvents || list[0].end != day(mostFilings/2-1) {
		t.Errorf("%d reports, the first %+v", len(list), list[0])
	}
}

func TestReleaseOfAReport(t *testing.T) {
	var s submissions
	r := &s.Filings.Recent
	for _, x := range [][4]string{
		{"10-Q", "2026-11-05", "2026-09-30", ""},
		{"8-K", "2026-11-20", "", "2.02"}, // after the report
		{"8-K", "2026-11-01", "", "2.02"},
		{"8-K", "2026-10-28", "", "2.02,9.01"},
		{"10-Q", "2026-08-05", "2026-06-30", ""},
		{"8-K", "2026-08-05", "", "2.02"}, // on the day of the report
		{"10-Q", "2026-05-05", "2026-03-31", ""},
		{"8-K", "2026-03-31", "", "2.02"}, // of the quarter before
	} {
		r.Form, r.Filed, r.Report, r.Items = append(r.Form, x[0]), append(r.Filed, x[1]), append(r.Report, x[2]), append(r.Items, x[3])
	}
	want := []report{{"2026-11-01", "2026-09-30"}, {"2026-08-05", "2026-06-30"}, {"2026-05-05", "2026-03-31"}}
	if got := s.reports(); !slices.Equal(got, want) {
		t.Errorf("%v", got)
	}
}

func TestTooManyPayments(t *testing.T) {
	now := time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)
	list := []Event{{Kind: Dividend, Date: "2026-12-22", Amount: 2}}
	for range mostEvents {
		list = append(list, Event{Kind: Dividend, Date: "2026-12-01", Amount: 1})
	}
	if got := payments(list, now); len(got) != mostPaid || got[mostPaid-1].Amount != 2 {
		t.Errorf("%d", len(got))
	}
}
