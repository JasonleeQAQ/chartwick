package events

import (
	"strings"
	"testing"
	"time"
)

func TestReleasesHaveTheirTime(t *testing.T) {
	in := `{"filings":{"recent":{"form":["8-K","8-K","8-K","8-K","10-Q","8-K"],"filingDate":["2026-11-03","2026-11-02","2026-07-14","2026-05-04","2026-05-01","2026-01-29"],
"reportDate":["2026-11-02","2026-11-02","2026-07-14","2026-05-01","2026-03-31","2026-01-29"],"items":["2.02","2.02,9.01","2.02","2.02","","5.02"],
"acceptanceDateTime":["2026-11-02T23:10:00.000Z","2026-11-02T21:30:23.000Z","2026-07-14T10:30:38.000Z","2026-05-04T20:01:00.000Z","2026-05-01T20:00:00.000Z","2026-01-29T21:30:00.000Z"]}}}`
	var s submissions
	if err := s.read(strings.NewReader(in)); err != nil {
		t.Fatal(err)
	}
	got := s.releasedAt()
	at := func(day string) string {
		if got[day] == 0 {
			return ""
		}
		return time.Unix(got[day], 0).In(newYork).Format("15:04")
	}
	// The first of a day, in winter and in summer; one filed three days after the results is not of their day.
	if at("2026-11-02") != "16:30" || at("2026-07-14") != "06:30" || at("2026-05-01") != "" || at("2026-01-29") != "" {
		t.Errorf("%v", got)
	}
	// Those of the number before go on beside their filings, also where one list has no times.
	var old, bare submissions
	_ = old.read(strings.NewReader(`{"filings":{"recent":{"form":["8-K"],"filingDate":["2025-10-30"],"reportDate":["2025-10-30"],"items":["2.02"],"acceptanceDateTime":["2025-10-30T20:30:35.000Z"]}}}`))
	_ = bare.read(strings.NewReader(`{"filings":{"recent":{"form":["8-K"],"filingDate":["2026-01-29"],"reportDate":["2026-01-29"],"items":["2.02"]}}}`))
	bare.goOn(old, "2026-01-01")
	if got = bare.releasedAt(); at("2025-10-30") != "16:30" || len(got) != 1 {
		t.Errorf("%v", got)
	}
	e := Event{Kind: Earnings, Date: "2026-11-02"}
	if e.fill(Event{Kind: Earnings, Date: "2026-11-02", FiledAt: 7, Source: "SEC"}, nil).FiledAt != 7 || e.fill(Event{Date: "2026-11-03", FiledAt: 7}, nil).FiledAt != 0 {
		t.Error("the time is lost, or of another day")
	}
}
