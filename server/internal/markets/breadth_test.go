package markets

import (
	"context"
	"math"
	"math/rand/v2"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"candle/market"

	"chartwick/internal/macro"
	"chartwick/internal/stats"
)

// walk are the days of a stock that wanders, n of them up to last; some
// closes stay as they were.
func walk(seed uint64, last int32, n int) []DayBar {
	r := rand.New(rand.NewPCG(seed, 7))
	out := make([]DayBar, n)
	for i, day := n-1, last; i >= 0; i, day = i-1, sessionBefore(day).day {
		out[i].Day = day
	}
	c := 100.0
	for i := range out {
		if r.IntN(4) > 0 {
			c = math.Round(c*(1+0.03*(r.Float64()-0.497))*100) / 100
		}
		out[i].O, out[i].C, out[i].V = float32(c), float32(c), float32(1e6+r.IntN(1e6))
		out[i].H, out[i].L = float32(math.Round(c*(1+0.01*r.Float64())*100)/100), float32(math.Round(c*(1-0.01*r.Float64())*100)/100)
	}
	return out
}

// Each day of the course is what the figures of the screener said on it: they
// are worked out in another way.
func TestTheCourseIsThatOfTheFigures(t *testing.T) {
	f := newDaySource(1)
	s := openDaily(t, f, t.TempDir())
	over := lastOver(f.c.now())
	days := map[string][]DayBar{"US:AAPL": walk(1, over.day, 640), "US:JPM": walk(2, over.day, 640), "US:XOM": walk(3, over.day, 400), "US:MSFT": walk(4, over.day, 120)}
	days["US:XOM"] = slices.Delete(days["US:XOM"], 300, 303) // it was not traded for three days
	var symbols []string
	for sym, bars := range days {
		if err := writeDays(s.days.dir, sym, &stockDays{bars: bars, upTo: over.day}); err != nil {
			t.Fatal(err)
		}
		symbols = append(symbols, sym)
	}
	c := s.courseOf(symbols, over)
	if c.day() != over.day || !c.whole(over.day) {
		t.Fatalf("%d days up to %s", len(c.Days), dateText(c.day()))
	}
	for i, day := range c.Days {
		want := map[string]*tally{"all": {}, "500": {}, "ndx": {}, "tech": {}, "financials": {}, "energy": {}}
		for sym, bars := range days {
			k := slices.IndexFunc(bars, func(b DayBar) bool { return b.Day == day })
			if k < 1 {
				continue
			}
			is := stats.FiguresOf(ofDay(bars[:k+1]), true)
			var one tally
			one[tCount] = 1
			switch d := bars[k].C - bars[k-1].C; {
			case d > 0:
				one[tUp], one[tUpVolume] = 1, float64(bars[k].V)
			case d < 0:
				one[tDown], one[tDownVolume] = 1, float64(bars[k].V)
			default:
				one[tSame] = 1
			}
			for j, v := range []float64{is.SMA20, is.SMA50, is.SMA200} {
				one[tHave+j], one[tOver+j] = float64(b2i(!math.IsNaN(v))), float64(b2i(v > 1e-9))
			}
			if k >= 251 {
				one[tYear], one[tHigh], one[tLow] = 1, float64(b2i(is.NewHigh >= 252)), float64(b2i(is.NewLow >= 252))
			}
			for _, id := range map[string][]string{"US:AAPL": {"all", "500", "ndx", "tech"}, "US:MSFT": {"all", "500", "ndx", "tech"}, "US:JPM": {"all", "500", "financials"}, "US:XOM": {"all", "500", "energy"}}[sym] {
				for n, v := range one {
					want[id][n] += v
				}
			}
		}
		for id, w := range want {
			if c.Of[id][i] != *w {
				t.Fatalf("%s %s: %v, the figures say %v", dateText(day), id, c.Of[id][i], *w)
			}
		}
		if c.Of["600"][i] != (tally{}) {
			t.Fatal("somebody is in the 600")
		}
	}
	// Something has to have happened for this to say much.
	var sum tally
	for _, v := range c.Of["all"] {
		for k := range v {
			sum[k] += v[k]
		}
	}
	for k, v := range sum {
		if v == 0 {
			t.Errorf("nothing in place %d", k)
		}
	}
}

func TestBreadthOverADay(t *testing.T) {
	f, dir := newDaySource(20), t.TempDir()
	s := openDaily(t, f, dir)
	f.c.to(nyTime(22, 12, 0))
	ask := func() Breadths { s.lookAndWait(); return s.Breadth(context.Background(), "all") }
	if b := s.Breadth(context.Background(), "all"); len(b.Groups) != 0 || b.Course != nil || b.Left != 20 {
		t.Fatalf("before any history: %+v", b)
	}
	s.steps(t, 21)
	b := ask()
	if b.Day != "2026-12-22" || !b.Live || len(b.Groups) != 1 || b.Groups[0].Count != 20 || b.Course == nil {
		t.Fatalf("%+v", b)
	}
	g, n := b.Groups[0], len(b.Course.Days)
	if n != courseSeen+1 || b.Course.Days[n-1] != b.Day || b.Course.Days[n-2] != "2026-12-21" || b.Course.Up[n-1] != g.Up || *b.Course.Above50[n-1] != *g.Above50 {
		t.Errorf("%d days, %v", n, b.Course.Days[n-2:])
	}
	if g.Up+g.Down+g.Same != 20 || g.Above200 == nil {
		t.Errorf("%+v", g)
	}
	// It is not worked out again on the same day.
	had := s.days.course
	s.steps(t, 3)
	if s.days.course != had {
		t.Error("worked out twice")
	}
	// Over night the running day becomes one of the course, with the same numbers.
	f.c.to(nyTime(22, 18, 30))
	evening := ask()
	s.steps(t, 2)
	if s.days.course == had {
		t.Fatal("not worked out for the next day")
	}
	next := ask()
	if next.Live || next.Day != "2026-12-22" || len(next.Course.Days) != courseSeen || next.Groups[0].Up != evening.Groups[0].Up || *next.Groups[0].Above20 != *evening.Groups[0].Above20 {
		t.Errorf("%+v, in the evening %+v", next.Groups, evening.Groups)
	}
	// Before the first trade of the next day it is still that of the last one;
	// then only those count that have been traded.
	f.c.to(nyTime(23, 9, 30))
	f.quote = func(q *market.StockQuote) {
		if q.Symbol != code(3) {
			*q = market.StockQuote{Symbol: q.Symbol, Price: q.Prev, Prev: q.Prev, Cap: q.Cap, At: nyTime(23, 9, 10).UnixMilli()}
		}
	}
	if b := ask(); b.Day != "2026-12-23" || !b.Live || b.Groups[0].Count != 1 {
		t.Errorf("%+v", b.Groups)
	}
	f.quote = nil
	s.Close()

	// A new start has it from the disk, and a damaged file is worked out again.
	s = openDaily(t, f, dir)
	if s.days.course.day() != newYorkDay(nyTime(22, 12, 0).UnixMilli()) {
		t.Error("lost by a start")
	}
	s.Close()
	path := filepath.Join(dir, "days", courseFile)
	for _, bad := range []string{"", "{}", `{"form":1,"files":3,"days":[1,2],"of":{}}`, "x"} {
		if err := os.WriteFile(path, []byte(bad), 0o600); err != nil {
			t.Fatal(err)
		}
		if readCourse(path, newYorkDay(f.c.now().UnixMilli())) != nil {
			t.Errorf("%q is taken", bad)
		}
	}
	s = openDaily(t, f, dir)
	s.steps(t, 1)
	if s.days.course == nil {
		t.Error("not worked out again")
	}
}

// While a new day's histories are missing, the course of the day before stays.
func TestTheCourseWaitsForMostStocks(t *testing.T) {
	f := newDaySource(20)
	s := openDaily(t, f, t.TempDir())
	s.steps(t, 21)
	had := s.days.course
	f.c.add(4 * 24 * time.Hour) // the server was off: all are to be read again
	s.lookAndWait()
	s.steps(t, 10)
	if s.days.course != had {
		t.Fatal("made of half of the stocks")
	}
	s.steps(t, 11)
	if c := s.days.course; c == had || c.Files != 20 {
		t.Errorf("%d files", c.Files)
	}
}

// A few stocks, the largest, say nothing of the market.
func TestNoCourseOfAFewStocks(t *testing.T) {
	f := newDaySource(courseLeast + 20)
	s := openDaily(t, f, t.TempDir())
	s.steps(t, courseLeast)
	if s.days.course != nil {
		t.Fatalf("made of %d", s.days.course.Files)
	}
	s.steps(t, 1)
	if c := s.days.course; c == nil || c.Files != courseLeast {
		t.Fatal("not made of enough")
	}
	s.steps(t, 20)
	if s.days.course.Files != courseLeast+20 {
		t.Errorf("%d in the end", s.days.course.Files)
	}
}

func TestTheBreadthForScripts(t *testing.T) {
	f := newDaySource(1)
	s := openDaily(t, f, t.TempDir())
	ctx := context.Background()
	if _, err := s.Figure(ctx, "US", "breadth-all-line"); err != errNoCourse {
		t.Errorf("before the days: %v", err)
	}
	for _, not := range [][2]string{{"DE", "breadth-all-line"}, {"US", "breadth-all"}, {"US", "breadth-x-line"}, {"US", "breadth-all-x"}, {"US", "GDP"}, {"US", ""}} {
		if _, err := s.Figure(ctx, not[0], not[1]); err != macro.ErrNone {
			t.Errorf("%v: %v", not, err)
		}
	}
	over := lastOver(f.c.now())
	c := &course{Form: courseForm, Files: 3, Days: make([]int32, courseDays), Of: map[string][]tally{}}
	for i, day := courseDays-1, over.day; i >= 0; i, day = i-1, sessionBefore(day).day {
		c.Days[i] = day
	}
	c.Of["500"] = make([]tally, courseDays)
	last := c.Of["500"][courseDays-3:] // nobody was there before
	last[0] = tally{tCount: 3, tUp: 2, tDown: 1, tUpVolume: 500, tDownVolume: 200, tHave: 3, tOver: 1, tHave + 2: 1, tOver + 2: 1, tYear: 1, tHigh: 1}
	last[1] = tally{tCount: 3, tUp: 3, tUpVolume: 100, tHave: 3, tOver: 3, tHave + 2: 2, tOver + 2: 1, tYear: 2, tHigh: 1, tLow: 1}
	last[2] = tally{tCount: 3, tUp: 1, tDown: 2, tUpVolume: 10, tDownVolume: 900}
	s.days.mu.Lock()
	s.days.course = c
	s.days.mu.Unlock()
	no := math.NaN()
	for id, want := range map[string][3]float64{
		"line": {1, 4, 3}, "net": {1, 3, -1}, "ratio": {2, no, 0.5}, "volume": {300, 400, -490},
		"above20": {33.3, 100, no}, "above50": {no, no, no}, "above200": {no, 50, no}, "highs": {no, 1, no}, "lows": {no, 1, no},
	} {
		got, err := s.Figure(ctx, "us", "breadth-500-"+id)
		if err != nil || len(got) != 3 {
			t.Fatalf("%s: %v, %v", id, got, err)
		}
		for i, p := range got {
			if p.V != want[i] && !(math.IsNaN(p.V) && math.IsNaN(want[i])) {
				t.Errorf("%s: %v, not %v", id, got, want)
			}
		}
		if got[2].T != over.closes-1 { // before the end of the day's bar, or it had the value of the day before
			t.Errorf("%s counts from %v, not from the end", id, time.UnixMilli(got[2].T).In(newYork))
		}
	}
}
