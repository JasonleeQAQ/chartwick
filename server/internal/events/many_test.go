package events

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"
)

// A source that tells of a split a day must not keep the server busy.
func TestManySplits(t *testing.T) {
	var list []Event
	at := time.Date(1900, 1, 1, 0, 0, 0, 0, time.UTC)
	eps := 1.0
	for i := range 40_000 {
		day := at.AddDate(0, 0, i).Format(time.DateOnly)
		list = append(list, Event{Kind: Split, Date: day, Ratio: "1:1000"}, Event{Kind: Dividend, Date: day, Amount: 1}, Event{Kind: Earnings, Date: day, EPS: &eps, filed: day})
	}
	began := time.Now()
	perShare(list, nil, nil)
	took := time.Since(began)
	r := Reply{Status: "ok", Events: list}
	got, ok := r.Divisions()
	t.Logf("%v, %d splits", took, len(got))
	if took > 10*time.Second || // a minute without the limit
		!ok || len(got) > 200 {
		t.Errorf("%v for %d splits", took, len(got))
	}
	// The same ratio within a few days counts once, for the first of them.
	if last := at.AddDate(0, 0, 39_999).Format(time.DateOnly); daysBetween(got[len(got)-1].Date, last) > sameDay {
		t.Errorf("the newest are not there: %s", got[len(got)-1].Date)
	}
	if _, err := json.Marshal(list); err != nil {
		t.Error(err)
	}
}

func TestAbsurdRatios(t *testing.T) {
	for _, ratio := range []string{"1e300:1", "1:1e300", "1e-300:1", fmt.Sprintf("%g:%g", 1e200, 1e-200)} {
		if d, ok := divisionOf(Event{Kind: Split, Date: "2026-01-02", Ratio: ratio}); ok {
			t.Errorf("%s is taken: %+v", ratio, d)
		}
	}
	for _, ratio := range []string{"4:1", "1:1000", "1323:1000", "1.5:1"} {
		if _, ok := divisionOf(Event{Kind: Split, Date: "2026-01-02", Ratio: ratio}); !ok {
			t.Errorf("%s is not taken", ratio)
		}
	}
}
