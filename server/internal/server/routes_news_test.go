package server_test

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"chartwick/internal/company"
	"chartwick/internal/news"
)

// onePaper has a story of each market.
type onePaper struct{}

func (onePaper) For(market string, _ bool) []news.Origin {
	return []news.Origin{{Name: "Paper", Of: market}}
}
func (onePaper) Market(_ context.Context, _, of string, _ bool) ([]company.Headline, error) {
	return []company.Headline{{Title: "About " + of, URL: "https://example.com/" + of, Paper: "One, Two & Co", Time: time.Now().Add(-time.Hour).Unix(), Source: "Paper"}}, nil
}
func (onePaper) Filings(context.Context, string) ([]company.Filing, error) {
	return nil, errors.New("silent")
}

func TestNewsRoute(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	var got news.Reply
	// A slow machine gets the first papers before the others have answered, as the reply says; the page asks again.
	for range 100 {
		if env.call(t, cookie, "GET", "/api/news/stories?limit=2", "", &got); got.Waiting == 0 {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if s := env.call(t, cookie, "GET", "/api/news/stories?limit=2", "", &got); s != 200 || len(got.Stories) != 2 || got.Total != 5 {
		t.Errorf("%d %+v", s, got)
	}
	// A paper with a comma in its name.
	if s := env.call(t, cookie, "GET", "/api/news/stories?market=crypto,economy&paper=One%2C%20Two%20%26%20Co", "", &got); s != 200 || got.Total != 2 {
		t.Errorf("%d %+v", s, got)
	}
	for path, want := range map[string]int{
		"?symbol=US:AAPL&watchlist=x": 400, "?market=moon": 400, "?what=all": 400, "?lang=fr": 400, "?limit=0": 400, "?limit=401": 400,
		"?symbol=%00": 400, "?watchlist=nobody": 404,
	} {
		if s := env.call(t, cookie, "GET", "/api/news/stories"+path, "", nil); s != want {
			t.Errorf("%s: %d, want %d", path, s, want)
		}
	}
	if s := env.call(t, &http.Cookie{Name: "x", Value: "y"}, "GET", "/api/news/stories", "", nil); s != 401 {
		t.Errorf("without a session: %d", s)
	}
}
