package calendar

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"chartwick/internal/events"
)

// scripted has the figures it is given and notes what it was asked for.
type scripted struct {
	mu        sync.Mutex
	list      []Event
	week      []Event
	dividends []Dividend
	pages     chan []Dividend // of the dividends, until it is closed
	breaks    bool            // after the pages
	fails     bool
	asked     []string
}

func (s *scripted) Economic(_ context.Context, from, to time.Time) ([]Event, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.asked = append(s.asked, from.UTC().Format("01-02 15:04")+" "+to.UTC().Format("01-02 15:04"))
	if s.fails {
		return nil, errors.New("refused")
	}
	var out []Event
	for _, e := range s.list {
		if e.At >= from.Unix() && e.At <= to.Unix() { // the end is in, as at the real one
			out = append(out, e)
		}
	}
	return out, nil
}

func (s *scripted) ThisWeek(context.Context) ([]Event, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.asked = append(s.asked, "week")
	return s.week, nil
}

func (s *scripted) Dividends(ctx context.Context, from string, part func([]Dividend)) ([]Dividend, error) {
	if s.pages != nil {
		var all []Dividend
		for p := range s.pages {
			all = append(all, p...)
			part(all)
		}
		if s.breaks {
			return nil, errors.New("page 3: no answer")
		}
		return all, ctx.Err()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.asked = append(s.asked, "dividends "+from)
	if s.fails {
		return nil, errors.New("refused")
	}
	return s.dividends, nil
}

func (s *scripted) took() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.asked
	s.asked = nil
	return out
}

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time      { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) { c.mu.Lock(); defer c.mu.Unlock(); c.t = c.t.Add(d) }

func at(day, clockTime string) int64 {
	t, err := time.Parse("2006-01-02 15:04", day+" "+clockTime)
	if err != nil {
		panic(err)
	}
	return t.Unix()
}

func open(t *testing.T, src Source, c *clock, dir string) *Service {
	t.Helper()
	s, err := Open(Config{Source: src, Dir: dir, Now: c.now})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

func settle(s *Service) { s.wg.Wait() }

func days(from, to string) Query {
	a, _ := time.Parse(time.DateOnly, from)
	b, _ := time.Parse(time.DateOnly, to)
	return Query{From: a, To: b}
}

func TestAMonthIsReadOnceAndLateFiguresAlone(t *testing.T) {
	c := &clock{t: time.Unix(at("2026-12-16", "12:00"), 0)}
	src := &scripted{list: []Event{
		{ID: "1", At: at("2026-12-15", "13:30"), Country: "US", Level: 3, Actual: "1"},
		{ID: "2", At: at("2026-12-16", "13:30"), Country: "US", Level: 3, Key: "CPI"},
		{ID: "3", At: at("2026-12-16", "15:00"), Country: "DE", Level: 1},
		{ID: "4", At: at("2027-01-01", "00:00"), Country: "US", Level: 3},
	}}
	dir := t.TempDir()
	s := open(t, src, c, dir)
	ctx := context.Background()
	got := s.Economic(ctx, days("2026-12-14", "2026-12-21"))
	if len(got.Events) != 3 || got.State.State != "ok" || got.More || got.AsOf != c.now().Unix() {
		t.Fatalf("%+v", got)
	}
	if asked := src.took(); !slices.Equal(asked, []string{"12-01 00:00 01-01 00:00"}) {
		t.Fatalf("asked %q", asked)
	}
	if one := s.Economic(ctx, Query{From: time.Unix(at("2026-12-14", "00:00"), 0), To: time.Unix(at("2026-12-21", "00:00"), 0), Countries: []string{"US"}, Level: 2}); len(one.Events) != 2 {
		t.Errorf("filtered %+v", one.Events)
	}
	c.add(time.Hour)
	s.Economic(ctx, days("2026-12-14", "2026-12-21"))
	if settle(s); len(src.took()) != 0 {
		t.Error("asked again without a reason")
	}

	// It came out: only from its time on is asked for. The old is shown with a
	// word that more is coming, or the new if that was as quick.
	src.list[1].Actual = "3.1"
	c.add(32 * time.Minute)
	if got := s.Economic(ctx, days("2026-12-16", "2026-12-17")); !got.More && got.Events[0].Actual != "3.1" {
		t.Errorf("not begun: %+v", got)
	}
	settle(s)
	if asked := src.took(); !slices.Equal(asked, []string{"12-16 13:30 12-16 13:33"}) {
		t.Fatalf("asked %q", asked)
	}
	got = s.Economic(ctx, days("2026-12-14", "2026-12-21"))
	if len(got.Events) != 3 || got.Events[1].Actual != "3.1" {
		t.Errorf("%+v", got.Events)
	}

	// A figure that does not come is asked for more and more rarely.
	c.add(90 * time.Minute)
	for range 60 {
		c.add(time.Minute)
		s.Economic(ctx, days("2026-12-14", "2026-12-21"))
		settle(s)
	}
	if n := len(src.took()); n < 2 || n > 12 {
		t.Errorf("asked %d times in an hour for a late figure", n)
	}

	// After a start it is read from the disk.
	s2 := open(t, src, c, dir)
	if got := s2.Economic(ctx, days("2026-12-14", "2026-12-21")); len(got.Events) != 3 || got.Events[1].Actual != "3.1" {
		t.Errorf("from the disk: %+v", got)
	}
	settle(s2)
	src.took()

	// Months that are long over stay as they are.
	s2.Economic(ctx, days("2026-10-01", "2026-10-31"))
	c.add(400 * time.Hour)
	s2.Economic(ctx, days("2026-10-01", "2026-10-31"))
	settle(s2)
	if asked := src.took(); len(asked) != 1 {
		t.Errorf("an old month: %q", asked)
	}
}

func TestTheSecondSourceAndWhatWasKept(t *testing.T) {
	c := &clock{t: time.Unix(at("2026-12-16", "12:00"), 0)}
	src := &scripted{fails: true, week: []Event{{ID: "ff1", At: at("2026-12-16", "13:30"), Country: "US", Level: 3}}}
	s := open(t, src, c, t.TempDir())
	ctx := context.Background()
	got := s.Economic(ctx, days("2026-12-14", "2026-12-21"))
	if got.State.State != "unavailable" || got.Next != c.now().Add(again).Unix() || got.Source != "ForexFactory" || len(got.Events) != 1 {
		t.Fatalf("%+v", got)
	}
	s.Economic(ctx, days("2026-12-14", "2026-12-21"))
	if asked := src.took(); len(asked) != 2 {
		t.Errorf("asked %q", asked)
	}
	src.mu.Lock()
	src.fails, src.list = false, []Event{{ID: "1", At: at("2026-12-16", "13:30"), Country: "US", Level: 3}}
	src.mu.Unlock()
	c.add(again + time.Second)
	if got = s.Economic(ctx, days("2026-12-14", "2026-12-21")); got.State.State != "ok" || got.Source != "wallstreetcn" || got.Events[0].ID != "1" {
		t.Fatalf("%+v", got)
	}
	// What is there is shown while the source refuses; an empty answer does not wipe it.
	src.mu.Lock()
	src.list = nil
	src.mu.Unlock()
	c.add(7 * time.Hour)
	s.Economic(ctx, days("2026-12-14", "2026-12-21"))
	settle(s)
	if got = s.Economic(ctx, days("2026-12-14", "2026-12-21")); got.State.State != "unavailable" || len(got.Events) != 1 || got.Source != "wallstreetcn" {
		t.Errorf("%+v", got)
	}
}

func TestHistoryReadsMonthByMonth(t *testing.T) {
	c := &clock{t: time.Unix(at("2026-12-16", "12:00"), 0)}
	src := &scripted{}
	for i := range 14 {
		day := time.Date(2025, time.Month(11+i), 10, 13, 30, 0, 0, time.UTC)
		src.list = append(src.list, Event{ID: fmt.Sprint(i), At: day.Unix(), Key: "US111017", Actual: fmt.Sprint(i)}, Event{ID: "x" + fmt.Sprint(i), At: day.Unix(), Key: "OTHER", Actual: "9"})
	}
	s := open(t, src, c, t.TempDir())
	got := s.History("US111017")
	if got.Missing != 13 || !got.More || len(got.Values) != 0 {
		t.Fatalf("%+v", got)
	}
	for range 20 {
		settle(s)
		got = s.History("US111017")
	}
	if got.Missing != 0 || got.More || len(got.Values) != 13 || got.Values[0].Actual != "1" || got.Values[12].Actual != "13" {
		t.Errorf("%+v", got)
	}
	if asked := src.took(); len(asked) != 13 {
		t.Errorf("%d requests: %q", len(asked), asked)
	}
	for _, bad := range []string{"", "a", "../../x", "US 1", strings.Repeat("a", 30)} {
		if IsSeries(bad) {
			t.Errorf("%q is taken for a series", bad)
		}
	}
}

func TestDividendsAreKept(t *testing.T) {
	c := &clock{t: time.Unix(at("2026-12-16", "12:00"), 0)}
	src := &scripted{dividends: []Dividend{{Symbol: "US:KO", Ex: "2026-12-20", Amount: 0.5}}}
	dir := t.TempDir()
	s := open(t, src, c, dir)
	ctx := context.Background()
	if got := s.Dividends(ctx, "2026-12-14"); len(got.List) != 1 || got.AsOf != c.now().Unix() {
		t.Fatalf("%+v", got)
	}
	if asked := src.took(); !slices.Equal(asked, []string{"dividends 2026-12-09"}) {
		t.Errorf("asked %q", asked)
	}
	src.dividends = []Dividend{{Symbol: "US:PEP", Ex: "2026-12-30"}}
	c.add(12 * 24 * time.Hour)
	s.Dividends(ctx, "2026-12-14")
	settle(s)
	if got := s.Dividends(ctx, "2026-12-14"); len(got.List) != 2 || got.List[0].Symbol != "US:KO" {
		t.Errorf("an older one is gone: %+v", got)
	}
	src.fails = true
	c.add(13 * time.Hour)
	s = open(t, src, c, dir)
	s.Dividends(ctx, "2026-12-14")
	settle(s)
	if got := s.Dividends(ctx, "2026-12-14"); len(got.List) != 2 || got.State.State != "unavailable" {
		t.Errorf("%+v", got)
	}
}

func TestDividendsComeByAndBy(t *testing.T) {
	c := &clock{t: time.Unix(at("2026-12-16", "12:00"), 0)}
	src := &scripted{pages: make(chan []Dividend)}
	s := open(t, src, c, t.TempDir())
	ctx := context.Background()
	replies := make(chan DividendsReply)
	go func() { replies <- s.Dividends(ctx, "2026-12-14") }()
	src.pages <- []Dividend{{Symbol: "US:KO", Ex: "2026-12-10"}}
	select {
	case got := <-replies:
		t.Fatalf("answered before there was one of the day: %+v", got)
	case <-time.After(20 * time.Millisecond):
	}
	src.pages <- []Dividend{{Symbol: "US:PEP", Ex: "2026-12-15"}}
	if got := <-replies; len(got.List) != 2 || !got.More || got.AsOf == 0 {
		t.Errorf("so far %+v", got)
	}
	if got := s.Dividends(ctx, "2026-12-10"); len(got.List) != 2 || !got.More {
		t.Errorf("a day that is there already waits: %+v", got)
	}
	close(src.pages)
	settle(s)
	if got := s.Dividends(ctx, "2026-12-14"); len(got.List) != 2 || got.More {
		t.Errorf("in the end %+v", got)
	}
}

// reporting is a source of single companies.
type reporting struct {
	mu    sync.Mutex
	asked []string
	fails bool
}

func (r *reporting) Covers(symbol string) bool { return strings.HasPrefix(symbol, "US:") }
func (r *reporting) Events(_ context.Context, symbol string) (events.Found, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.asked = append(r.asked, symbol)
	if r.fails {
		return events.Found{}, errors.New("refused")
	}
	if symbol == "US:FUND" {
		return events.Found{Sources: []string{"SEC"}}, nil
	}
	var out []events.Event
	for _, d := range []string{"2025-10-30", "2026-01-29", "2026-04-30", "2026-07-30", "2026-10-29"} {
		out = append(out, events.Event{Kind: events.Earnings, Date: d, Period: d})
	}
	out = append(out, events.Event{Kind: events.Split, Date: "2024-06-10", Ratio: "10:1"})
	if symbol == "US:TOLD" {
		out = append(out, events.Event{Kind: events.Earnings, Date: "2027-02-02", Expected: true})
	}
	return events.Found{Events: out}, nil
}

func TestCompaniesOfTheWatchlist(t *testing.T) {
	c := &clock{t: time.Unix(at("2026-12-16", "12:00"), 0)}
	src := &reporting{}
	store, err := events.NewStore(src, t.TempDir(), c.now)
	if err != nil {
		t.Fatal(err)
	}
	s, err := Open(Config{Source: &scripted{}, Dir: t.TempDir(), Now: c.now, Reports: store})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	list := []string{"US:KO", "TVC:VIX", "US:TOLD", "US:FUND"}
	got := s.Companies(list)
	if got.Total != 3 || got.Left != 3 || !got.More || len(got.Companies) != 0 {
		t.Fatalf("%+v", got)
	}
	settle(s)
	got = s.Companies(list)
	if got.Left != 0 || got.More || len(got.Companies) != 2 || len(src.asked) != 3 {
		t.Fatalf("asked %q, %+v", src.asked, got)
	}
	ko, told := got.Companies[0], got.Companies[1]
	if ko.Next == nil || *ko.Next != (Next{Date: "2027-01-28", Guessed: true}) || ko.Reports[0].Date != "2026-10-29" || len(ko.Splits) != 1 {
		t.Errorf("%+v next %+v", ko, ko.Next)
	}
	if told.Next == nil || told.Next.Guessed || told.Next.Date != "2027-02-02" {
		t.Errorf("%+v", told.Next)
	}
	c.add(2 * 24 * time.Hour)
	s.Companies(list)
	if settle(s); len(src.asked) != 3 {
		t.Errorf("asked after two days: %q", src.asked)
	}

	// When it is refused, a few are tried and the others are not.
	src.fails = true
	c.add(2 * 24 * time.Hour)
	many := list
	for i := range 20 {
		many = append(many, fmt.Sprintf("US:X%d", i))
	}
	s.Companies(many)
	settle(s)
	if n := len(src.asked) - 3; n != inARow {
		t.Errorf("%d requests while it refuses", n)
	}
	if got = s.Companies(many); got.State.State != "unavailable" || got.More || len(got.Companies) != 2 {
		t.Errorf("%+v", got)
	}
}

func TestGuess(t *testing.T) {
	on := func(dates ...string) (out []events.Event) {
		for _, d := range dates {
			out = append(out, events.Event{Date: d})
		}
		return out
	}
	for _, x := range []struct {
		past []events.Event
		want string
	}{
		{on("2026-10-29", "2026-07-30", "2026-04-30", "2026-01-29", "2025-10-30"), "2027-01-28"},
		{on("2026-10-29", "2026-07-30"), ""},           // that quarter of last year is not known
		{on("2026-02-20", "2025-02-21"), "2027-02-19"}, // once a year
		{on("2026-10-29"), ""},
		{nil, ""},
	} {
		if got := guess(x.past); got != x.want {
			t.Errorf("%v: %s, want %s", x.past, got, x.want)
		}
	}
}

// What came before the source broke off is not all there is.
func TestDividendsThatBreakOff(t *testing.T) {
	c := &clock{t: time.Unix(at("2026-12-16", "12:00"), 0)}
	src := &scripted{pages: make(chan []Dividend), breaks: true}
	s := open(t, src, c, t.TempDir())
	ctx := context.Background()
	replies := make(chan DividendsReply)
	go func() { replies <- s.Dividends(ctx, "2026-12-14") }()
	src.pages <- []Dividend{{Symbol: "US:PEP", Ex: "2026-12-15"}}
	if got := <-replies; len(got.List) != 1 || !got.More {
		t.Errorf("so far %+v", got)
	}
	close(src.pages)
	settle(s)
	if got := s.Dividends(ctx, "2026-12-14"); len(got.List) != 0 || got.AsOf != 0 || got.State.State != "unavailable" {
		t.Errorf("after it broke off %+v", got)
	}
}
