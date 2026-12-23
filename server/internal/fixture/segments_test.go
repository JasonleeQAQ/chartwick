package fixture

import (
	"slices"
	"testing"
	"time"

	"chartwick/internal/company"
	"chartwick/internal/segments"
)

// The made-up reports are read like real ones: the page's tests rest on it.
func TestSegments(t *testing.T) {
	src := CompanySource{P: New(time.Date(2026, 12, 23, 15, 0, 0, 0, time.UTC), time.Second)}
	s, err := company.New(src, t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	all := func(symbol string) *company.Segments {
		t.Helper()
		for range 4000 {
			r := s.Segments(t.Context(), symbol, true)
			if r.Data == nil || r.Data.Left == 0 {
				return r.Data
			}
			time.Sleep(5 * time.Millisecond)
		}
		t.Fatalf("%s is never read", symbol)
		return nil
	}
	view := func(d *company.Segments, axis, measure, period string) segments.View {
		t.Helper()
		i := slices.IndexFunc(d.Views, func(v segments.View) bool { return v.Axis == axis && v.Measure == measure && v.Period == period })
		if i < 0 {
			t.Fatalf("no %s %s %s", axis, measure, period)
		}
		return d.Views[i]
	}
	ms := all("US:MSFT")
	v := view(ms, "segment", "revenue", "FQ")
	if len(v.Breaks) != 1 || v.Rest != nil || !slices.Contains(v.Derived, true) || len(v.Rows) != 5 {
		t.Errorf("breaks %v, rest %v, derived %v, %d rows", v.Breaks, v.Rest, v.Derived, len(v.Rows))
	}
	for i := range v.Ends {
		if v.From[i] < 0 { // the last quarter before they were regrouped: nobody knows which way it goes
			if v.Ends[i] != "2025-12-31" {
				t.Errorf("nothing of %s", v.Ends[i])
			}
			continue
		}
		sum := 0.0
		for _, r := range v.Rows {
			if r.Values[i] != nil {
				sum += *r.Values[i]
			}
		}
		if d := sum - *v.Total[i]; d > 1 || d < -1 {
			t.Errorf("%s: %f of %f", v.Ends[i], sum, *v.Total[i])
		}
	}
	if o := view(ms, "segment", "operating", "FQ"); o.Rows[len(o.Rows)-1].Kind != "other" || o.Rows[len(o.Rows)-1].Name != "Corporate" {
		t.Errorf("%+v", o.Rows[len(o.Rows)-1])
	}
	if a := view(all("US:AAPL"), "product", "revenue", "FY"); a.Rest == nil || len(a.Rows) != len(products) {
		t.Errorf("rest %v, %d products", a.Rest, len(a.Rows))
	}
	quarters := view(all("US:AAPL"), "segment", "revenue", "FQ")
	for i, d := range quarters.Rest { // its years are not the sum of their quarters
		if d != nil && (*d > 1 || *d < -1) {
			t.Errorf("%s: %f in no part", quarters.Ends[i], *d)
		}
	}
	if d := all("US:TEST"); !d.Single {
		t.Error("TEST has more than one segment")
	}
	if d := all("US:META"); !d.Refused && d.Left == 0 {
		t.Error("META is read")
	}
	if d := all("US:SPY"); d != nil {
		t.Error("a fund has segments")
	}
}
