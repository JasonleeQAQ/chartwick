package server_test

import (
	"context"
	"errors"
	"net/http"
	"testing"

	"chartwick/internal/options"
)

type oneChain struct{}

func (oneChain) Chain(_ context.Context, coin string) (options.Chain, error) {
	if coin == "ETH" {
		return options.Chain{}, errors.New("refused")
	}
	q := &options.Quote{Mark: 0.1, IV: 50}
	return options.Chain{Index: 1, Expiries: []options.Expiry{{Code: "8JAN27", At: 1, Forward: 1, Rows: []options.Row{{Strike: 1000, Call: q}}}}}, nil
}

func (oneChain) Greeks(context.Context, string) (options.Greeks, error) {
	return options.Greeks{Delta: 0.5}, nil
}

func TestOptionRoutes(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	var a options.Answer
	if s := env.call(t, cookie, "GET", "/api/options?coin=BTC", "", &a); s != 200 || a.State != "ok" || len(a.Expiries) != 1 {
		t.Errorf("%d %+v", s, a)
	}
	if s := env.call(t, cookie, "GET", "/api/options?coin=ETH", "", &a); s != 200 || a.State != "unavailable" || a.Next == 0 {
		t.Errorf("%d %+v", s, a)
	}
	var g options.Greeks
	if s := env.call(t, cookie, "GET", "/api/options/greeks?name=BTC-8JAN27-1000-C", "", &g); s != 200 || g.Delta != 0.5 {
		t.Errorf("%d %+v", s, g)
	}
	for path, want := range map[string]int{
		"options":                               400,
		"options?coin=btc":                      400,
		"options?coin=SPX":                      400,
		"options/greeks":                        404,
		"options/greeks?name=BTC-8JAN27-1000-P": 404,
		"options/greeks?name=../ticker":         404,
	} {
		if s := env.call(t, cookie, "GET", "/api/"+path, "", nil); s != want {
			t.Errorf("%s = %d, want %d", path, s, want)
		}
	}
	for _, path := range []string{"/api/options?coin=BTC", "/api/options/greeks?name=BTC-8JAN27-1000-C"} {
		if s := env.call(t, &http.Cookie{Name: "none", Value: "x"}, "GET", path, "", nil); s != 401 {
			t.Errorf("%s without a session = %d", path, s)
		}
	}
}
