package server_test

import (
	"context"
	"fmt"
	"net/http"
	"testing"
	"time"

	"chartwick/internal/calendar"
	"chartwick/internal/economy"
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
func (oneCalendar) Listings(context.Context, bool) ([]calendar.Listing, error) {
	return []calendar.Listing{{Symbol: "US:NEW", Date: "2026-12-16", Price: 18}, {Symbol: "US:MU", Date: "2009-12-30", Exchange: "NASDAQ"}, {Symbol: "US:AAPL", Date: "1980-12-12"}}, nil
}
func (oneCalendar) Notices(context.Context) ([]calendar.Notice, error) {
	return []calendar.Notice{{ID: "ECA2026-1"}}, nil
}
func (oneCalendar) Announced(context.Context, calendar.Notice) ([]calendar.Announced, error) {
	return []calendar.Announced{{Symbol: "US:PULM", Date: "2026-12-28", Ratio: "1:8"}}, nil
}
func (oneCalendar) Outlook(context.Context, string) (*calendar.Outlook, error) {
	return &calendar.Outlook{Date: "2026-12-17", Low: 1, Mean: 2, High: 3}, nil
}
func (oneCalendar) Dividends(context.Context, string, func([]calendar.Dividend)) ([]calendar.Dividend, error) {
	return []calendar.Dividend{{Symbol: "US:XOM", Ex: "2026-12-24", Amount: 1}, {Symbol: "US:XOM", Ex: "2027-03-24", Amount: 1}}, nil
}
func (oneCalendar) Covers(string) bool { return true }
func (oneCalendar) Events(context.Context, string) (events.Found, error) {
	return events.Found{Events: []events.Event{{Kind: events.Split, Date: "2020-08-31", Ratio: "4:1"}}}, nil
}
func (oneCalendar) Read(context.Context, economy.Indicator) (economy.Table, error) {
	return economy.Table{First: 2024, Areas: map[string]economy.Series{"DE": {V: economy.Values{1, 2}}}}, nil
}

// curveOf is the source of a country's yields.
type curveOf yields.Market

func (m curveOf) Year(_ context.Context, y int, _ string) ([]yields.Day, error) {
	v := make([]*float64, len(m.Terms))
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
	var lists struct {
		State string
		Total int
		List  []struct{ Symbol, Date, Ratio string }
	}
	if s := env.call(t, cookie, "GET", "/api/calendar/splits", "", &lists); s != 200 || lists.State != "ok" || len(lists.List) != 1 || lists.List[0].Ratio != "1:8" {
		t.Errorf("%d %+v", s, lists)
	}
	lists.List = nil
	if s := env.call(t, cookie, "GET", "/api/calendar/listings?from=2026-01-01&to=2026-12-31", "", &lists); s != 200 || len(lists.List) != 1 || lists.List[0].Symbol != "US:NEW" {
		t.Errorf("%d %+v", s, lists)
	}
	// The list has been read by now, so the profile has the day too.
	var profile struct {
		Data struct {
			Name    string
			Listing struct{ Date, Exchange string }
		}
	}
	if s := env.call(t, cookie, "GET", "/api/company/profile?symbol=US:MU", "", &profile); s != 200 || profile.Data.Name != "MU" || profile.Data.Listing.Date != "2009-12-30" {
		t.Errorf("%d %+v", s, profile)
	}
	if s := env.call(t, cookie, "GET", "/api/calendar/forecasts", "", &lists); s != 200 || lists.State != "ok" {
		t.Errorf("%d %+v", s, lists)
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
		"yields?country=XX":                                       400,
		"yields?country=JP":                                       200,
		"yields/spread?country=EA&a=10Y&b=2Y":                     200,
		"yields/spread?country=JP&a=10Y&b=3M":                     400,
		"yields/countries":                                        200,
		"economy":                                                 200,
		"economy/indicator":                                       400,
		"economy/indicator?id=../gdp":                             400,
		"economy/indicator?id=gdp":                                200,
		"economy/country?code=DE":                                 200,
		"economy/country?code=DEU":                                400,
		"economy/country?code=":                                   400,
		"calendar/economic/history?key=CPI1":                      200,
		"calendar/economic/history?key=../x":                      400,
		"calendar/dividends?from=2026-12-31&to=2026-12-01":        400,
		"calendar/dividends":                                      400,
		"calendar/companies?list=nosuch":                          400,
		"calendar/forecasts?list=nosuch":                          400,
		"calendar/listings":                                       400,
		"calendar/listings?from=2026-12-31&to=2026-12-01":         400,
		"calendar/listings?from=1980-01-01&to=2026-12-01":         400,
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
