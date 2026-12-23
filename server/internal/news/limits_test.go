package news

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"chartwick/internal/company"
	"chartwick/internal/happening"
)

// Ten alerts on lists of thirty, and a page beside them.
func TestRoomForThePage(t *testing.T) {
	s, w := open(t)
	s.c.Watchlist = func(id string) ([]string, bool) {
		var list []string
		for i := range 30 {
			list = append(list, fmt.Sprintf("US:%s%c%c", id, 'A'+i/26, 'A'+i%26))
		}
		return list, true
	}
	var watches []happening.Watch
	for i := range 10 {
		symbols, _ := s.c.Watchlist(string(rune('A' + i)))
		watches = append(watches, happening.Watch{Event: happening.Event{Kind: happening.Story}, Symbols: symbols})
	}
	fits := s.Room(watches, true)
	if want := []bool{true, true, false, false, false, false, false, false, false, false}; !slices.Equal(fits, want) {
		t.Errorf("%v", fits)
	}
	// A small one still fits, and one on the same symbols needs nothing more.
	more := s.Room(append(slices.Clone(watches), happening.Watch{Event: happening.Event{Kind: happening.Story}, Symbols: []string{"US:ZZ"}}, watches[0]), true)
	if !more[10] || !more[11] {
		t.Errorf("%v", more)
	}
	if s.pace != 61*time.Minute {
		t.Errorf("122 feeds of Google's: each every %v", s.pace)
	}
	// A question, as for an alert that is only being tried, changes nothing.
	if held := len(s.held); !s.Room(watches[:1], false)[0] || s.pace != 61*time.Minute || len(s.held) != held {
		t.Errorf("%d held, each every %v", len(s.held), s.pace)
	}
	look := func() {
		for i, fit := range s.Room(watches, true) {
			if fit {
				s.Happened(context.Background(), watches[i])
			}
		}
	}
	look()
	for i := range 8 { // lists that are looked at one after the other
		w.wait(time.Second)
		r := until(t, s, Flow{Watchlist: string(rune('K' + i)), Langs: []string{"en", "zh"}}, whole)
		if r.Left > 0 {
			t.Errorf("list %d: %d left", i, r.Left)
		}
		look()
	}
	w.wait(time.Second)
	w.mu.Lock()
	w.stories["crypto"] = []company.Headline{w.head("Bitcoin rises again today", "P1", time.Hour)}
	w.mu.Unlock()
	if r := until(t, s, Flow{Markets: []string{"crypto"}}, whole); len(r.Stories) != 1 {
		t.Errorf("the page: %+v", r)
	}
	if len(s.feeds) > mostFeeds {
		t.Errorf("%d feeds", len(s.feeds))
	}
	// What alerts need was kept, and is asked no more than the limit says.
	for range 4 * 60 {
		w.wait(time.Minute)
		look()
		until(t, s, Flow{Markets: []string{"crypto"}}, whole)
	}
	n := 0
	for i := range 2 {
		for _, sym := range watches[i].Symbols {
			n += w.count(sym)
		}
	}
	if n < 4*MostGoogle || n > 5*MostGoogle {
		t.Errorf("asked %d times in four hours", n)
	}
}

func TestLeftIsSaid(t *testing.T) {
	s, _ := open(t)
	s.mu.Lock()
	s.held = map[key]bool{}
	for i := range mostFeeds {
		k := key{"symbol", fmt.Sprint(i), "", false}
		s.feeds[k], s.held[k] = &feed{}, true
	}
	s.mu.Unlock()
	if r, err := s.Stories(context.Background(), Flow{Markets: []string{"crypto"}, Langs: []string{"en"}, What: OnlyNews}, 10); err != nil || r.Left != 1 {
		t.Errorf("%v %+v", err, r)
	}
}

// A look while the answer is on its way does not have it asked for again.
func TestAskedOnceWhileItIsSlow(t *testing.T) {
	s, w := open(t)
	slow, begun := make(chan struct{}), make(chan struct{}, 10)
	s.c.Source = slowly{w, slow, begun}
	f := Flow{Markets: []string{"crypto"}}
	_ = f.Check()
	wants, _, _ := s.wants(f)
	s.ask(wants)
	<-begun
	s.ask(wants)
	s.ask(wants)
	close(slow)
	until(t, s, f, whole)
	time.Sleep(20 * time.Millisecond)
	if n := w.count(googleNews + " crypto"); n != 1 {
		t.Errorf("asked %d times", n)
	}
}

type slowly struct {
	*world
	wait  chan struct{}
	begun chan struct{}
}

func (s slowly) Market(ctx context.Context, source, of string, zh bool) ([]company.Headline, error) {
	s.begun <- struct{}{}
	<-s.wait
	return s.world.Market(ctx, source, of, zh)
}

func TestAlertsSayWhyNothingComes(t *testing.T) {
	s, w := open(t)
	s.c.Normalize = func(sym string) (string, bool) { return strings.ToUpper(sym), !strings.Contains(sym, " ") }
	w.flows["odd"], w.flows["low"] = `{"flow":{"symbol":"what is this"}}`, `{"flow":{"symbol":"us:aapl"}}`
	ask := func(q happening.Watch) string {
		if p := s.Happened(context.Background(), q).Problem; p != nil {
			if p.Zh == "" || p.Message == "" {
				t.Errorf("%+v", p)
			}
			return p.Code
		}
		return ""
	}
	coin, aapl := []string{"BITSTAMP:BTCUSD"}, []string{"US:AAPL"}
	for _, kind := range []string{happening.Earnings, happening.Results, happening.Filing} {
		if got := ask(happening.Watch{Event: happening.Event{Kind: kind}, Symbols: coin}); got != happening.NoCompany {
			t.Errorf("%s of a coin: %q", kind, got)
		}
		if got := ask(happening.Watch{Event: happening.Event{Kind: kind}, Symbols: aapl}); got != "" {
			t.Errorf("%s: %q", kind, got)
		}
	}
	if got := ask(happening.Watch{Event: happening.Event{Kind: happening.Story, Flow: "odd"}}); got != happening.NoFlow {
		t.Errorf("a flow of anything: %q", got)
	}
	if _, wants, p := s.needs(happening.Watch{Event: happening.Event{Kind: happening.Story, Flow: "low"}}); p != nil || wants[0].of != "US:AAPL" {
		t.Errorf("%v %+v", p, wants)
	}
	// Sources that are silent for hours.
	w.flows["ok"] = `{"flow":{"markets":["stocks"]}}`
	q := happening.Watch{Event: happening.Event{Kind: happening.Story, Flow: "ok"}}
	f := Flow{Markets: []string{"stocks"}}
	until(t, s, f, whole)
	w.mu.Lock()
	w.fail = true
	w.mu.Unlock()
	w.wait(time.Hour)
	until(t, s, f, whole)
	if got := ask(q); got != "" {
		t.Errorf("after an hour: %q", got)
	}
	w.wait(90 * time.Minute)
	until(t, s, f, whole)
	if got := ask(q); got != happening.NoAnswer {
		t.Errorf("after hours: %q", got)
	}
	w.mu.Lock()
	w.fail = false
	w.mu.Unlock()
	w.wait(time.Hour)
	until(t, s, f, whole)
	if got := ask(q); got != "" {
		t.Errorf("when it answers again: %q", got)
	}
}

// A column that comes every day is a new story each time, on the page too.
func TestColumnsOfEveryDay(t *testing.T) {
	const day = 86_400
	a, b, c := st("Five things to know before the stock market opens", "A", 10*day), st("Five things to know before the stock market opens", "A", 11*day-600), st("Five things to know before the stock market opens", "B", 11*day)
	b.URL += "?2"
	b.ID = idOf(b.URL)
	list := merge([]Story{a, b, c})
	if len(list) != 2 || list[0].URL != b.URL || len(list[0].More) != 1 || len(list[1].More) != 0 {
		t.Errorf("%+v", list)
	}
}

func BenchmarkMerge(b *testing.B) {
	var list []Story
	for i := range 1500 {
		s := st(strings.Repeat("比特币价格今天上涨到新的高点", 20)+fmt.Sprint(i), "P", int64(i))
		s.Lang = "zh"
		list = append(list, s)
	}
	for b.Loop() {
		merge(slices.Clone(list))
	}
}
