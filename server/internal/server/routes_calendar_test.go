package server_test

import (
	"context"
	"fmt"
	"net/http"
	"testing"
	"time"

	"chartwick/internal/calendar"
	"chartwick/internal/events"
	"chartwick/internal/yields"
)

// oneCalendar has one of everything.
type oneCalendar struct{}

func (oneCalendar) Economic(_ context.Context, from, _ time.Time) ([]calendar.Event, error) {
	return []calendar.Event{
		{ID: "1", At: from.Unix() + 60, Country: "US", Key: "CPI1", Name: "CPI", Level: 3, Actual: "3"},
		{ID: "2", At: from.Unix() + 90, Country: "DE", Key: "PPI1", Name: "PPI", Level: 1},
	}, nil
}
func (oneCalendar) ThisWeek(context.Context) ([]calendar.Event, error) { return nil, nil }
func (oneCalendar) Dividends(context.Context, string) ([]calendar.Dividend, error) {
	return []calendar.Dividend{{Symbol: "US:XOM", Ex: "2026-12-24", Amount: 1}, {Symbol: "US:XOM", Ex: "2027-03-24", Amount: 1}}, nil
}
func (oneCalendar) Covers(string) bool { return true }
func (oneCalendar) Events(context.Context, string) (events.Found, error) {
	return events.Found{Events: []events.Event{{Kind: events.Split, Date: "2020-08-31", Ratio: "4:1"}}}, nil
}
func (oneCalendar) Year(_ context.Context, y int) ([]yields.Day, error) {
	v := make([]*float64, len(yields.Terms))
	for i := range v {
		v[i] = new(4.0)
	}
	return []yields.Day{{Date: fmt.Sprintf("%d-01-04", y), Values: v}}, nil
}

func TestCalendarRoutes(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	month := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC).Unix()
	var figures struct {
		State  string
		Events []calendar.Event
	}
	path := fmt.Sprintf("/api/calendar/economic?from=%d&to=%d", month, month+86_400)
	if s := env.call(t, cookie, "GET", path, "", &figures); s != 200 || figures.State != "ok" || len(figures.Events) != 2 {
		t.Errorf("%d %+v", s, figures)
	}
	if s := env.call(t, cookie, "GET", path+"&level=2&country=US,EU", "", &figures); s != 200 || len(figures.Events) != 1 {
		t.Errorf("%d %+v", s, figures)
	}
	var dividends struct {
		List []struct {
			Symbol, Ex string
		}
	}
	if s := env.call(t, cookie, "GET", "/api/calendar/dividends?from=2026-12-01&to=2026-12-31", "", &dividends); s != 200 || len(dividends.List) != 1 {
		t.Errorf("%d %+v", s, dividends)
	}
	var companies struct {
		Total int
	}
	if s := env.call(t, cookie, "GET", "/api/calendar/companies", "", &companies); s != 200 {
		t.Errorf("%d %+v", s, companies)
	}
	var curves struct {
		Terms  []string
		Curves []struct{ Asked, Date string }
	}
	if s := env.call(t, cookie, "GET", "/api/yields?date=2020-01-05", "", &curves); s != 200 || len(curves.Terms) != 14 || len(curves.Curves) == 0 {
		t.Errorf("%d %+v", s, curves)
	}
	var spread struct {
		Of    []string
		Dates []string
	}
	if s := env.call(t, cookie, "GET", "/api/yields/spread?a=10Y&b=2Y", "", &spread); s != 200 || len(spread.Of) != 2 {
		t.Errorf("%d %+v", s, spread)
	}
	for path, want := range map[string]int{
		"calendar/economic":                                       400,
		"calendar/economic?from=1&to=2":                           400,
		"calendar/economic?from=1797811200&to=1":                  400,
		"calendar/economic?from=1797811200&to=1897811200":         400,
		"calendar/economic?from=1797811200&to=1797811300&level=9": 400,
		"calendar/economic/history?key=CPI1":                      200,
		"calendar/economic/history?key=../x":                      400,
		"calendar/dividends?from=2026-12-31&to=2026-12-01":        400,
		"calendar/dividends":                                      400,
		"calendar/companies?list=nosuch":                          400,
		"yields?date=soon":                                        400,
		"yields?date=2026-01-01&date=2026-01-01&date=2026-01-01&date=2026-01-01&date=2026-01-01&date=2026-01-01": 400,
		"yields/spread?a=10Y&b=9Y": 400,
	} {
		if s := env.call(t, cookie, "GET", "/api/"+path, "", nil); s != want {
			t.Errorf("%s = %d, want %d", path, s, want)
		}
	}
	if s := env.call(t, &http.Cookie{Name: "none"}, "GET", "/api/yields", "", nil); s != 401 {
		t.Errorf("without a session: %d", s)
	}
}
