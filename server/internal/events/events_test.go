package events

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"candle/market"

	"chartwick/internal/fetch"
)

func site(t *testing.T, refuse *atomic.Bool) (*Web, *atomic.Int32) {
	t.Helper()
	var asked atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		if ua := r.UserAgent(); ua != "chartwick/1.0" {
			t.Errorf("user agent %q", ua)
		}
		if refuse != nil && refuse.Load() {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		file := ""
		switch {
		case strings.HasSuffix(r.URL.Path, "/earnings-surprise"):
			file = "es"
		case strings.HasSuffix(r.URL.Path, "/earnings-date"):
			file = "ed"
		case strings.HasSuffix(r.URL.Path, "/dividends"):
			file = "div"
		case strings.HasPrefix(r.URL.Path, "/v8/finance/chart/"):
			file = "yahoo"
			if r.URL.Query().Get("interval") != "1d" {
				t.Errorf("%s: with longer bars Yahoo leaves dividends out", r.URL)
			}
		}
		data, err := os.ReadFile("testdata/" + file + ".json")
		if err != nil {
			t.Errorf("asked for %s", r.URL)
		}
		_, _ = w.Write(data)
	}))
	t.Cleanup(srv.Close)
	w := NewWeb()
	w.Nasdaq, w.Yahoo, w.SEC, w.pause, w.rest = srv.URL, srv.URL, srv.URL, 0, 0
	w.Actions = func(context.Context, string) ([]market.Action, error) { return nil, errors.New("refused") }
	return w, &asked
}

func TestWebEvents(t *testing.T) {
	w, _ := site(t, nil)
	found, err := w.Events(context.Background(), "US:AAPL")
	list, from := found.Events, found.Sources
	if err != nil {
		t.Fatal(err)
	}
	n := map[string]int{}
	for _, e := range list {
		n[e.Kind]++
		if len(e.Date) != 10 {
			t.Errorf("date of %+v", e)
		}
	}
	if n[Earnings] != 5 || n[Dividend] != 7 || n[Split] != 1 || strings.Join(from, ",") != "Nasdaq,Yahoo Finance" {
		t.Fatalf("%v from %v", n, from)
	}
	first, next, div := list[0], list[4], list[5]
	if first.Date != "2026-11-02" || *first.EPS != 2.5 || *first.Forecast != 2.4 || first.Period != "Sep 2026" {
		t.Errorf("%+v", first)
	}
	if next.Date != "2027-02-04" || !next.Expected || next.EPS != nil || *next.Forecast != 3.2 {
		t.Errorf("%+v", next)
	}
	if div.Date != "2026-11-12" || div.Amount != 0.3 || div.Paid != "2026-11-16" {
		t.Errorf("%+v", div)
	}
	if s := list[slices.IndexFunc(list, func(e Event) bool { return e.Kind == Split })]; s.Ratio != "4:1" || s.Date != "2020-08-31" {
		t.Errorf("%+v", s)
	}
}

func TestStoreKeepsWhatItKnows(t *testing.T) {
	var refuse atomic.Bool
	w, asked := site(t, &refuse)
	now := time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC)
	dir := t.TempDir()
	open := func() *Store {
		s, err := NewStore(w, dir, func() time.Time { return now })
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	ctx := context.Background()
	s := open()
	got := s.Get(ctx, "US:AAPL")
	if got.Status != "ok" || len(got.Events) != 13 {
		t.Fatalf("%+v", got)
	}
	for i := 1; i < len(got.Events); i++ {
		if got.Events[i].Date < got.Events[i-1].Date {
			t.Fatal("not in order")
		}
	}
	before := asked.Load()
	s = open() // from disk
	if s.Get(ctx, "US:AAPL"); asked.Load() != before {
		t.Error("asked again")
	}
	refuse.Store(true)
	now = now.Add(7 * time.Hour * 24)
	s.Get(ctx, "US:AAPL")
	for range 100 {
		if time.Sleep(10 * time.Millisecond); asked.Load() > before+2 {
			break
		}
	}
	if got = s.Get(ctx, "US:AAPL"); got.Status != "ok" || len(got.Events) != 13 {
		t.Errorf("after a refusal: %+v", got)
	}
	if got = s.Get(ctx, "US:MSFT"); got.Status != "unavailable" || got.Events == nil {
		t.Errorf("nothing known: %+v", got)
	}
	before = asked.Load()
	if s.Get(ctx, "US:MSFT"); asked.Load() != before {
		t.Error("asked again right after a refusal")
	}
	if got = s.Get(ctx, "BITSTAMP:BTCUSD"); got.Status != "none" {
		t.Errorf("%+v", got)
	}
}

type fixed struct {
	list []Event
	err  error
}

func (fixed) Covers(string) bool { return true }
func (f fixed) Events(context.Context, string) (Found, error) {
	return Found{Events: f.list, Sources: []string{"x"}}, f.err
}

func TestMergeDropsOldGuesses(t *testing.T) {
	now := time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC)
	old := []Event{{Kind: Earnings, Date: "2026-12-20", Expected: true}, {Kind: Earnings, Date: "2025-01-05", Period: "Dec 2024"}, {Kind: Split, Date: "2020-01-01"}}
	got := merge(old, []Event{{Kind: Earnings, Date: "2026-12-21", Period: "Nov 2026"}, {Kind: Earnings, Date: "2025-01-06", Period: "Dec 2024"}}, now)
	if len(got) != 3 || got[0].Kind != Split || got[1].Date != "2025-01-06" || got[2].Date != "2026-12-21" {
		t.Errorf("%+v", got)
	}
}

func TestHostsAreAskedOneAtATime(t *testing.T) {
	w := NewWeb()
	w.pause = 30 * time.Millisecond
	at := time.Now()
	for range 4 {
		if err := w.wait(context.Background(), "h"); err != nil {
			t.Fatal(err)
		}
	}
	if d := time.Since(at); d < 90*time.Millisecond {
		t.Errorf("4 requests in %v", d)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := w.wait(ctx, "h"); !errors.Is(err, context.Canceled) {
		t.Error(err)
	}
}

func TestPartIsAskedForAgainSooner(t *testing.T) {
	now := time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC)
	s, _ := NewStore(fixed{[]Event{{Kind: Split, Date: "2020-01-01"}}, errors.New("half")}, t.TempDir(), func() time.Time { return now })
	s.Get(context.Background(), "US:A")
	if u := s.m["US:A"].Until; u != now.Add(partAge).Unix() {
		t.Errorf("until %d", u)
	}
	s, _ = NewStore(fixed{nil, fmt.Errorf("x: %w", fetch.ErrBusy)}, t.TempDir(), func() time.Time { return now })
	s.Get(context.Background(), "US:A")
	if u := s.m["US:A"].Until; u != now.Add(time.Minute).Unix() {
		t.Errorf("one that was not asked: until %d", u)
	}
}

// Rolls found by other bars are on other days: the old ones do not stay beside them.
func TestRolls(t *testing.T) {
	day := time.Date(2026, 12, 14, 0, 0, 0, 0, newYork)
	list := []market.Roll{{Day: day.UnixMilli(), From: market.Contract{Root: "NQ", Year: 2026, Month: 12}, To: market.Contract{Root: "NQ", Year: 2027, Month: 3}, Gap: 272.5}}
	var fail error
	src := WithRolls{Source: NewWeb(), Rolls: func(context.Context, string) ([]market.Roll, error) { return list, fail }}
	now := time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)
	s, err := NewStore(src, t.TempDir(), func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	want := Event{Kind: Roll, Date: "2026-12-14", From: "NQZ2026", To: "NQH2027", Gap: 272.5}
	if got := s.Get(context.Background(), "CME:NQ"); got.Status != "ok" || len(got.Events) != 1 || !reflect.DeepEqual(got.Events[0], want) {
		t.Fatalf("%+v", got)
	}
	again := func(date string) {
		t.Helper()
		now = now.Add(24 * time.Hour)
		s.Get(context.Background(), "CME:NQ")
		for range 100 {
			time.Sleep(10 * time.Millisecond)
			if got := s.Get(context.Background(), "CME:NQ"); len(got.Events) == 1 && got.Events[0].Date == date {
				return
			}
		}
		t.Fatalf("%+v", s.Get(context.Background(), "CME:NQ"))
	}
	list[0].Day = day.AddDate(0, 0, 7).UnixMilli()
	again("2026-12-21")
	list, fail = nil, errors.New("refused")
	again("2026-12-21")
	if src.Covers("CME:MNQ") || src.Covers("CME:RTY2!") || !src.Covers("CME:CL2!") || !src.Covers("US:AAPL") {
		t.Error("covers other symbols")
	}
}
