package server_test

import (
	"errors"
	"testing"
)

func TestStatsRoutes(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	var sum struct {
		Symbol string
		Day    *struct{ Close, Before float64 }
		Spans  []struct{ ID string }
		Beta   []any
	}
	if s := env.call(t, cookie, "GET", "/api/stats?symbol=US:SPY", "", &sum); s != 200 || sum.Symbol != "US:SPY" ||
		sum.Day == nil || sum.Day.Close != 549.75 || sum.Day.Before != 549.25 || len(sum.Spans) < 3 || sum.Beta == nil {
		t.Fatalf("%d %+v", s, sum)
	}
	var seasons struct {
		Years  []struct{ Year int }
		Months []struct{ Years int }
	}
	if s := env.call(t, cookie, "GET", "/api/stats/seasons?symbol=US:SPY", "", &seasons); s != 200 || len(seasons.Years) != 1 || len(seasons.Months) != 12 {
		t.Fatalf("%d %+v", s, seasons)
	}
	var rating struct {
		TF     string
		Bars   int
		Rating float64
		Votes  struct{ Averages, Oscillators []any }
	}
	if s := env.call(t, cookie, "GET", "/api/stats/rating?symbol=US:SPY&tf=1D", "", &rating); s != 200 || rating.TF != "1D" || rating.Bars != 100 ||
		rating.Rating <= 0 || len(rating.Votes.Averages) != 15 || len(rating.Votes.Oscillators) != 11 {
		t.Fatalf("%d %+v", s, rating)
	}
	// A symbol without any bars is not an error.
	sum.Day = nil
	if s := env.call(t, cookie, "GET", "/api/stats?symbol=US:EMPTY", "", &sum); s != 200 || sum.Day != nil {
		t.Errorf("%d %+v", s, sum)
	}
	for _, q := range []string{"", "?symbol=../x", "?symbol=US:SPY&tf=7x"} {
		for _, p := range []string{"", "/seasons", "/rating"} {
			if s := env.call(t, cookie, "GET", "/api/stats"+p+q, "", nil); s != 400 {
				t.Errorf("%s%s = %d", p, q, s)
			}
		}
	}
	env.prov.mu.Lock()
	env.prov.klinesErr = errors.New("refused")
	env.prov.mu.Unlock()
	if s := env.call(t, cookie, "GET", "/api/stats?symbol=US:QQQ", "", nil); s != 502 {
		t.Errorf("refused = %d", s)
	}
}
