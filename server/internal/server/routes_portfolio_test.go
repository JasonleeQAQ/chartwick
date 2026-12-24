package server_test

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"

	"chartwick/internal/docs"
	"chartwick/internal/portfolio"
	"chartwick/internal/provider"
)

// onePrice knows US:SPY for two days of March 2025, and nothing else.
func onePrice(store *docs.Store, mapper *provider.Mapper) *portfolio.Service {
	return portfolio.New(portfolio.Config{
		Normalize: mapper.Normalize,
		Doc: func(id string) ([]byte, int64, error) {
			d, err := store.Get(portfolio.Kind, id)
			return d.Data, d.Rev, err
		},
		Source: portfolio.Source{
			Facts: func(string) portfolio.Facts { return portfolio.Facts{Currency: "USD"} },
			Closes: func(_ context.Context, symbol string, _ bool) (portfolio.Closes, error) {
				if symbol != "US:SPY" {
					return portfolio.Closes{}, errors.New("http://secret.example refused")
				}
				return portfolio.Closes{Days: []int{20161, 20162}, Price: []float64{500, 550}}, nil
			},
			Events: func(context.Context, string) portfolio.Events { return portfolio.Events{} },
		},
	})
}

func TestPortfolioRoutes(t *testing.T) {
	env := newTestEnv(t)
	for path, method := range map[string]string{"/api/portfolios/p-1/report": "GET", "/api/portfolios/check": "POST", "/api/portfolios/close?symbol=US:SPY&date=2025-03-14": "GET"} {
		req, _ := http.NewRequest(method, env.ts.URL+path, strings.NewReader("{}"))
		req.Header.Set("Origin", env.ts.URL)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusUnauthorized {
			t.Errorf("%s %s without a session: %d", method, path, resp.StatusCode)
		}
	}
	cookie := env.setupAndCookie(t)
	data := `{"name":"Main","currency":"USD","benchmark":"US:NOPE","txs":[{"id":"a","type":"buy","date":"2025-03-14","symbol":"us:spy","qty":"0.1","price":"500"},{"id":"b","type":"sell","date":"2025-03-14","symbol":"us:spy","qty":"1","price":"500","seq":1}]}`

	var checked struct{ Problems []portfolio.Problem }
	if code := env.call(t, cookie, "POST", "/api/portfolios/check", `{"data":`+data+`}`, &checked); code != 200 || len(checked.Problems) != 1 || checked.Problems[0].Tx != "b" {
		t.Errorf("check: %d %+v", code, checked)
	}
	for body, want := range map[string]int{`{"data":[]}`: 400, `{`: 400, `{}`: 400, `{"data":{"txs":"` + strings.Repeat("x", 2_100_000) + `"}}`: 413} {
		if code := env.call(t, cookie, "POST", "/api/portfolios/check", body, nil); code != want {
			t.Errorf("check of %.30s: %d, want %d", body, code, want)
		}
	}

	if code := env.call(t, cookie, "GET", "/api/portfolios/p-1/report", "", nil); code != 404 {
		t.Errorf("one that is not there: %d", code)
	}
	if code := env.call(t, cookie, "GET", "/api/portfolios/..%2Fx/report", "", nil); code != 400 {
		t.Errorf("a wrong id: %d", code)
	}
	data = strings.Replace(data, `"qty":"1"`, `"qty":"0.05"`, 1)
	if code := env.call(t, cookie, "PUT", "/api/docs/portfolio/p-1", `{"rev":0,"data":`+data+`}`, nil); code != 200 {
		t.Fatalf("put: %d", code)
	}
	var r portfolio.Report
	if code := env.call(t, cookie, "GET", "/api/portfolios/p-1/report", "", &r); code != 200 || r.Rev != 1 || r.Value != 27.5 || len(r.Holdings) != 1 || r.Holdings[0].Symbol != "US:SPY" || len(r.Failed) != 1 {
		t.Errorf("report: %d %+v", code, r)
	}

	var c portfolio.DayClose
	if code := env.call(t, cookie, "GET", "/api/portfolios/close?symbol=us:spy&date=2025-03-16", "", &c); code != 200 || c != (portfolio.DayClose{Symbol: "US:SPY", Price: "550", On: "2025-03-15"}) {
		t.Errorf("close: %d %+v", code, c)
	}
	for _, q := range []string{"", "symbol=US:SPY", "symbol=US:SPY&date=2025-02-30", "symbol=US:SPY&date=2999-01-01", "symbol=&date=2025-03-14", "symbol=" + strings.Repeat("A", 200) + "&date=2025-03-14"} {
		if code := env.call(t, cookie, "GET", "/api/portfolios/close?"+q, "", nil); code != 400 {
			t.Errorf("close of %.40q: %d", q, code)
		}
	}
}
