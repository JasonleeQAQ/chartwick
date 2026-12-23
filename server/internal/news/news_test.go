package news

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"chartwick/internal/calendar"
	"chartwick/internal/company"
	"chartwick/internal/events"
	"chartwick/internal/happening"
)

func TestTitles(t *testing.T) {
	for _, c := range []struct {
		title, words, not string
		want              bool
	}{
		{"Apple said it would", "ai", "", false},
		{"Apple AI: what next", "ai", "", true},
		{"said ai", "ai", "", true},
		{"Chip orders rise", "gold, Chip  Orders", "", true},
		{"Chip orders rise", "", "orders", false},
		{"Chip orders rise", " , ", "", true},
		{"苹果发布新手机", "三星，苹果", "", true},
		{"苹果发布新手机", "", "手机", false},
		{"AI芯片大涨", "ai", "", true},
		{"S&P 500 up", "s&p 500", "", true},
	} {
		if got := titles(c.words, c.not).has(c.title); got != c.want {
			t.Errorf("%+v", c)
		}
	}
}

func st(title, paper string, at int64) Story {
	return Story{ID: idOf(paper, title), Kind: "news", Lang: "en", Title: title, Paper: paper, Time: at, URL: "https://example.com/" + idOf(paper, title)}
}

func TestMerge(t *testing.T) {
	list := merge([]Story{
		st("Fed holds rates steady as inflation cools", "B", 200),
		st("Fed Holds Rates Steady as Inflation Cools!", "A", 100),
		st("The Fed holds rates steady as inflation cools", "C", 300),
		st("Shares of chip makers fall 2% on Monday", "A", 400),
		st("Shares of chip makers fall 3% on Monday", "B", 500),
		st("Morning brief", "A", 600), st("Morning brief", "B", 700),
		st("Fed holds rates steady as inflation cools", "D", 200+3*86400),
	})
	var got []string
	for _, s := range list {
		got = append(got, fmt.Sprintf("%s%d", s.Paper, len(s.More)))
	}
	if strings.Join(got, " ") != "D0 B0 A0 B0 A0 A2" || list[5].More[0].Paper != "B" {
		t.Errorf("%v", got)
	}
	zh := func(title, paper string, at int64) Story { s := st(title, paper, at); s.Lang = "zh"; return s }
	if list := merge([]Story{
		st("Apple shares fall after its report disappoints many investors", "A", 1), st("Nvidia shares fall after its report disappoints many investors", "B", 2),
		zh("港股在数据公布前小幅回落，市场成交十分清淡", "甲", 3), zh("原油在数据公布前小幅回落，市场成交十分清淡", "乙", 4),
	}); len(list) != 4 {
		t.Errorf("about different things: %+v", list)
	}
	if list := merge([]Story{zh("美联储宣布维持利率不变，通胀降温", "甲", 1), zh("美联储宣布维持利率不变 通胀降温了", "乙", 2), zh("美联储宣布加息，通胀升温", "丙", 3)}); len(list) != 2 {
		t.Errorf("%+v", list)
	}
}

func TestCheck(t *testing.T) {
	for _, f := range []Flow{{Symbol: "US:A", Watchlist: "w"}, {Markets: []string{"x"}}, {What: "x"}, {Langs: []string{"fr"}}, {Papers: []string{""}}, {Words: strings.Repeat("a", 301)}, {Watchlist: "a b"}} {
		if f.Check() == nil {
			t.Errorf("%+v", f)
		}
	}
	name, f, err := ReadFlow([]byte(`{"name":"Mine","order":1,"flow":{"watchlist":"flag:red","langs":["zh","en"]}}`))
	if err != nil || name != "Mine" || f.What != OnlyNews || f.Watchlist != "flag:red" || f.Langs[0] != "en" {
		t.Errorf("%v %+v", err, f)
	}
	if _, _, err := ReadFlow([]byte(`{"name":"x"}`)); err == nil {
		t.Error("no flow")
	}
}

type world struct {
	mu      sync.Mutex
	now     time.Time
	asked   map[string]int
	stories map[string][]company.Headline // by market or symbol
	filings map[string][]company.Filing
	fail    bool
	next    []calendar.Company
	flows   map[string]string
}

func (w *world) ask(what string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.asked[what]++
}

func (w *world) count(what string) int {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.asked[what]
}

func (w *world) For(market string, zh bool) []Origin {
	if market == "currencies" || market == "commodities" {
		return []Origin{{googleNews, market}, {"FX", "currencies,commodities"}}
	}
	return []Origin{{googleNews, market}}
}

func (w *world) Market(_ context.Context, source, of string, zh bool) ([]company.Headline, error) {
	w.ask(source + " " + of)
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.fail {
		return nil, errors.New("refused")
	}
	return w.stories[of], nil
}

func (w *world) Filings(_ context.Context, code string) ([]company.Filing, error) {
	w.ask("filings " + code)
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.filings[code], nil
}

func open(t *testing.T) (*Service, *world) {
	w := &world{now: time.Date(2026, 12, 16, 15, 0, 0, 0, time.UTC), asked: map[string]int{}, stories: map[string][]company.Headline{}, filings: map[string][]company.Filing{}, flows: map[string]string{}}
	s := Open(Config{
		Source: w,
		Symbol: func(_ context.Context, sub company.Subject, zh bool) (r company.Reply[[]company.Headline]) {
			w.ask(sub.Symbol)
			w.mu.Lock()
			defer w.mu.Unlock()
			list := w.stories[sub.Symbol]
			r.Status, r.Data = "ok", &list
			return r
		},
		About: func(_ context.Context, symbol string) (company.Subject, bool) {
			return company.Subject{Symbol: symbol, Kind: "stock"}, true
		},
		Watchlist: func(id string) ([]string, bool) {
			var list []string
			for i := range 40 {
				list = append(list, fmt.Sprintf("US:A%c%c", 'A'+i/26, 'A'+i%26))
			}
			return append(list, "BITSTAMP:BTCUSD"), id == "w"
		},
		Mine:    func() []string { return []string{"US:AAPL", "BITSTAMP:BTCUSD"} },
		Flow:    func(id string) ([]byte, bool) { f, ok := w.flows[id]; return []byte(f), ok },
		Reports: func([]string) calendar.CompaniesReply { return calendar.CompaniesReply{Companies: w.next} },
		Now:     func() time.Time { w.mu.Lock(); defer w.mu.Unlock(); return w.now },
	})
	t.Cleanup(s.Close)
	return s, w
}

func (w *world) wait(d time.Duration) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.now = w.now.Add(d)
}

func (w *world) head(title, paper string, ago time.Duration) company.Headline {
	return company.Headline{Title: title, Paper: paper, URL: "https://example.com/" + idOf(paper, title), Time: w.now.Add(-ago).Unix(), Source: googleNews}
}

// until asks again until ok.
func until(t *testing.T, s *Service, f Flow, ok func(Reply) bool) Reply {
	t.Helper()
	if err := f.Check(); err != nil {
		t.Fatal(err)
	}
	for range 200 {
		r, err := s.Stories(context.Background(), f, 10)
		if err != nil {
			t.Fatal(err)
		}
		if ok(r) {
			return r
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("never")
	return Reply{}
}

func whole(r Reply) bool { return r.Waiting == 0 }

func TestMarkets(t *testing.T) {
	s, w := open(t)
	w.stories["crypto"] = []company.Headline{w.head("Bitcoin rises again today", "P1", time.Hour), w.head("Old", "P1", 8*24*time.Hour), w.head("Coins fall", "P2", 2*time.Hour)}
	w.stories["currencies,commodities"] = []company.Headline{w.head("Gold", "P3", time.Minute)}
	r := until(t, s, Flow{}, whole)
	if len(r.Stories) != 3 || r.Stories[0].Title != "Gold" || strings.Join(r.Stories[0].Markets, " ") != "currencies commodities" || w.count("FX currencies,commodities") != 1 {
		t.Errorf("%+v", r)
	}
	r = until(t, s, Flow{Markets: []string{"crypto"}, Without: []string{"P1"}}, whole)
	if len(r.Stories) != 1 || len(r.Papers) != 2 || w.count(googleNews+" crypto") != 1 {
		t.Errorf("%+v", r)
	}
	if r = until(t, s, Flow{Papers: []string{"P1"}, Words: "bitcoin"}, whole); len(r.Stories) != 1 || r.Total != 1 {
		t.Errorf("%+v", r)
	}
	// It is not asked again before it is old, and what a source has dropped
	// stays known.
	w.wait(9 * time.Minute)
	until(t, s, Flow{Markets: []string{"crypto"}}, whole)
	if w.count(googleNews+" crypto") != 1 {
		t.Error("asked too early")
	}
	w.wait(2 * time.Minute)
	w.mu.Lock()
	w.stories["crypto"] = []company.Headline{w.head("Fresh", "P1", 0)}
	w.mu.Unlock()
	// While it is asked again the reply says so: a page comes back at once.
	if r = until(t, s, Flow{Markets: []string{"crypto"}}, whole); r.Total != 3 {
		t.Errorf("%+v", r)
	}
	w.wait(11 * time.Minute)
	w.mu.Lock()
	w.fail = true
	w.mu.Unlock()
	r = until(t, s, Flow{Markets: []string{"crypto"}}, func(r Reply) bool { return len(r.Silent) > 0 })
	if r.Total != 3 || r.Silent[0] != googleNews {
		t.Errorf("%+v", r)
	}
}

func TestListsAndFilings(t *testing.T) {
	s, w := open(t)
	w.filings["AAPL"] = []company.Filing{{Form: "8-K", Items: []string{"2.02"}, Filed: "2026-12-10", At: w.now.Unix() - 6*86400, URL: "https://www.sec.gov/a"}, {Form: "10-K", Filed: "2026-12-09", URL: "https://www.sec.gov/b"}}
	r := until(t, s, Flow{Watchlist: "w"}, whole)
	if r.Symbols != 41 || r.Asked != MostSymbols {
		t.Errorf("%d of %d", r.Asked, r.Symbols)
	}
	if r = until(t, s, Flow{Watchlist: "w", Markets: []string{"crypto"}}, whole); r.Symbols != 1 || r.Asked != 1 {
		t.Errorf("%d of %d", r.Asked, r.Symbols)
	}
	w.wait(20 * time.Minute)
	until(t, s, Flow{Watchlist: "w"}, whole)
	if w.count("US:AAA") != 1 {
		t.Error("a list is asked about too often")
	}
	if _, err := s.Stories(context.Background(), Flow{Watchlist: "x"}, 1); !errors.Is(err, ErrList) {
		t.Error(err)
	}
	r = until(t, s, Flow{What: OnlyFilings}, whole)
	if len(r.Stories) != 2 || r.Asked != 1 || r.Stories[0].Form != "8-K" || !r.Stories[1].DayOnly {
		t.Errorf("%+v", r)
	}
	if r = until(t, s, Flow{Symbol: "US:AAPL", What: Both, Words: "10-k"}, whole); len(r.Stories) != 1 {
		t.Errorf("%+v", r)
	}
}

func TestHappened(t *testing.T) {
	s, w := open(t)
	eventually := func(q happening.Watch, ok func(happening.Found) bool) happening.Found {
		t.Helper()
		for range 200 {
			if f := s.Happened(context.Background(), q); ok(f) {
				return f
			}
			time.Sleep(5 * time.Millisecond)
		}
		t.Fatalf("never: %+v", s.Happened(context.Background(), q))
		return happening.Found{}
	}
	n := func(want int) func(happening.Found) bool {
		return func(f happening.Found) bool { return len(f.List) == want }
	}
	aapl := []string{"US:AAPL"}
	w.stories["US:AAPL"] = []company.Headline{w.head("Apple wins a large order", "A", time.Hour), w.head("Apple wins a large order", "B", time.Minute), w.head("Apple loses", "B", time.Minute), w.head("Apple wins", "B", 49*time.Hour)}
	f := eventually(happening.Watch{Event: happening.Event{Kind: happening.Story, Words: "wins", Lang: "en"}, Symbols: aapl}, n(1))
	if h := f.List[0]; len(h.Keys) != 2 || h.Paper != "A" || h.Symbol != "US:AAPL" || h.Text != "News: Apple wins a large order (A)" || !h.Fresh {
		t.Errorf("%+v", h)
	}

	w.mu.Lock()
	w.filings["AAPL"] = []company.Filing{{Form: "8-K", Items: []string{"2.02", "9.01"}, Filed: "2026-12-15", Of: "2026-12-15", At: w.now.Unix() - 3600, URL: "https://www.sec.gov/a"}, {Form: "4", Filed: "2026-12-14", URL: "https://www.sec.gov/b"}, {Form: "8-K/A", Filed: "2026-12-01", URL: "https://www.sec.gov/c"}}
	eps := 1.5
	w.next = []calendar.Company{{Symbol: "US:AAPL", Reports: []events.Event{{Date: "2026-12-16", EPS: &eps, Period: "Sep 2026"}, {Date: "2026-09-15"}}, Next: &calendar.Next{Date: "2026-12-18", Guessed: true}}}
	w.mu.Unlock()
	f = eventually(happening.Watch{Event: happening.Event{Kind: happening.Filing, Forms: []string{"8-K"}}, Symbols: aapl}, n(2))
	if h := f.List[0]; h.Text != "AAPL filed 8-K: results" || !h.Fresh || f.List[1].Fresh || !slices.Equal(f.Known, aapl) {
		t.Errorf("%+v", f)
	}
	f = eventually(happening.Watch{Event: happening.Event{Kind: happening.Results}, Symbols: aapl}, n(3))
	same := func(a, b happening.Happening) bool {
		return slices.ContainsFunc(a.Keys, func(k string) bool { return slices.Contains(b.Keys, k) })
	}
	if !same(f.List[0], f.List[1]) || same(f.List[1], f.List[2]) || f.List[1].Text != "AAPL has published its results for Sep 2026: EPS 1.50" {
		t.Errorf("%+v", f)
	}
	for want, days := range []int{1, 2} { // the report is in two
		f = s.Happened(context.Background(), happening.Watch{Event: happening.Event{Kind: happening.Earnings, Days: days}, Symbols: aapl})
		if len(f.List) != want {
			t.Errorf("%d days: %+v", days, f)
		}
	}
	if !strings.Contains(f.List[0].Text+f.List[0].Date, "2026-12-18") {
		t.Errorf("%+v", f.List[0])
	}

	w.flows["ok"], w.flows["chart"], w.flows["list"] = `{"flow":{"markets":["crypto"]}}`, `{"flow":{"symbol":"chart"}}`, `{"flow":{"watchlist":"gone"}}`
	for id, code := range map[string]string{"none": happening.NoFlow, "chart": happening.ChartFlow, "list": happening.NoList, "ok": ""} {
		f = s.Happened(context.Background(), happening.Watch{Event: happening.Event{Kind: happening.Story, Flow: id}})
		if got := f.Problem; (got == nil) != (code == "") || got != nil && got.Code != code {
			t.Errorf("%s: %+v", id, got)
		}
	}
}
