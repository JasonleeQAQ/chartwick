//go:build network

package calendar

import (
	"context"
	"testing"
	"time"
)

// go test -tags network -run Live -v ./internal/calendar
func TestLive(t *testing.T) {
	w := NewWeb()
	ctx := context.Background()
	now := time.Now().UTC()
	first := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	list, err := w.Economic(ctx, first, first.AddDate(0, 1, 0))
	t.Logf("%d figures, err %v", len(list), err)
	topics, noCountry := map[string]int{}, 0
	for _, e := range list {
		topics[e.Topic]++
		if e.Country == "" {
			noCountry++
			t.Logf("   no country: %+v", e)
		}
		if e.Topic == "other" || e.Topic == "rates" || e.Country == "US" && e.Level == 3 {
			t.Logf("   %s %s %d %-8s %s | %s f %s p %s %s", time.Unix(e.At, 0).UTC().Format("01-02 15:04"), e.Country, e.Level, e.Topic, e.Title, e.Actual, e.Forecast, e.Previous, e.Unit)
		}
	}
	t.Logf("topics %v, %d without a country", topics, noCountry)
	week, err := w.ThisWeek(ctx)
	t.Logf("second source: %d figures, err %v", len(week), err)
	dividends, err := w.Dividends(ctx, now.AddDate(0, 0, -askedBack).Format(time.DateOnly), func([]Dividend) {})
	unread := 0
	for _, d := range dividends {
		if d.Amount == 0 {
			unread++
			if unread < 20 {
				t.Logf("   no amount: %+v", d)
			}
		}
	}
	t.Logf("%d dividends, %d without an amount, err %v", len(dividends), unread, err)
	if len(dividends) > 0 {
		t.Logf("   from %s to %s", dividends[0].Ex, dividends[len(dividends)-1].Ex)
	}
}
