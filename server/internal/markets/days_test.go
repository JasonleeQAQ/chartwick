package markets

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sync"
	"testing"
	"time"

	"candle/market"

	"chartwick/internal/provider"
	"chartwick/internal/stats"
)

// daySource has the days of a few stocks. Each closes at 100 plus a wave, and
// its quote is of the session at the clock.
type daySource struct {
	*fakeSource
	c *clock

	mu      sync.Mutex
	asked   []string
	err     map[string]error // of a stock, "" for any
	use     provider.HostUse
	quote   func(q *market.StockQuote)
	missing int32 // a day the source does not give
	// elsewhere is what the other source says of a stock.
	elsewhere func(symbol string) ([]DayBar, error)
	others    []string // asked for there
}

func (f *daySource) price(symbol string, day int32) float64 {
	return math.Round((100+10*math.Sin(float64(day)/9+float64(len(symbol)))+float64(day%7))*100) / 100
}

func (f *daySource) bar(symbol string, day int32) DayBar {
	c := f.price(symbol, day)
	return DayBar{Day: day, O: float32(c - 1), H: float32(c + 2), L: float32(c - 2), C: float32(c), V: 1e6}
}

func (f *daySource) Days(_ context.Context, l Listed) ([]DayBar, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, l.Symbol)
	for _, key := range []string{l.Symbol, ""} {
		if err := f.err[key]; err != nil {
			return nil, err
		}
	}
	return f.days(l.Symbol), nil
}

func (f *daySource) Elsewhere(_ context.Context, l Listed) ([]DayBar, error) {
	f.others = append(f.others, l.Symbol)
	if f.elsewhere == nil {
		return nil, ErrNoDays
	}
	return f.elsewhere(l.Symbol)
}

func (f *daySource) days(symbol string) (out []DayBar) {
	today := newYorkDay(f.c.now().UnixMilli())
	for day := today - 500; day <= today; day++ {
		if s, ok := sessionOn(day); ok && f.c.now().UnixMilli() >= s.opens && day != f.missing {
			out = append(out, f.bar(symbol, day))
		}
	}
	return out
}

func (f *daySource) Others() provider.HostUse { return f.use }

func (f *daySource) Quotes(ctx context.Context, symbols []string) ([]market.StockQuote, error) {
	out, err := f.fakeSource.Quotes(ctx, symbols)
	now := f.c.now().UnixMilli()
	day := newYorkDay(now)
	s, ok := sessionOn(day)
	if !ok || now < s.opens {
		s = sessionBefore(day)
	}
	for i := range out {
		q := &out[i]
		b := f.bar(q.Symbol, s.day)
		q.Open, q.High, q.Low, q.Price, q.Volume = float64(b.O), float64(b.H), float64(b.L), f.price(q.Symbol, s.day), float64(b.V)
		q.Prev, q.At = f.price(q.Symbol, sessionBefore(s.day).day), min(now, s.closes)
		if f.quote != nil {
			f.quote(q)
		}
	}
	return out, err
}

func (f *daySource) histories() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.asked)
}

// openDaily is a filled table whose days are read only by calls of daysStep.
func openDaily(t *testing.T, f *daySource, dir string, watch ...string) *Store {
	t.Helper()
	// As if nobody had looked for long: a table that is in use goes on by itself.
	state := filepath.Join(dir, "days", daysStateFile)
	if data, err := os.ReadFile(state); err == nil {
		if err := os.WriteFile(state, regexp.MustCompile(`"asked":\d+`).ReplaceAll(data, []byte(`"asked":0`)), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	s := open(t, f, dir, f.c, watch...)
	s.days.mu.Lock()
	s.days.running, s.days.state.Asked = true, f.c.now().UnixMilli()
	s.days.mu.Unlock()
	s.lookAndWait()
	return s
}

func newDaySource(n int) *daySource {
	return &daySource{fakeSource: &fakeSource{n: n}, c: noon(), err: map[string]error{}}
}

func (s *Store) steps(t *testing.T, n int) {
	t.Helper()
	for range n {
		if _, more := s.daysStep(); !more {
			t.Fatal("the work has ended")
		}
		s.wg.Wait() // for the quotes it may have asked for
	}
}

func (s *Store) kept1(t *testing.T, symbol string) *stockDays {
	t.Helper()
	got, err := readDays(s.days.dir, symbol)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func TestHistoriesAreReadOneByOneTheLargestFirst(t *testing.T) {
	f, dir := newDaySource(6), t.TempDir()
	s := openDaily(t, f, dir, code(4))
	s.steps(t, 3)
	want := []string{code(0), code(1), code(2)}
	if got := f.histories(); !slices.Equal(got, want) {
		t.Fatalf("asked for %v", got)
	}
	kept := s.kept1(t, code(0))
	today := newYorkDay(f.c.now().UnixMilli())
	if kept.last().Day != sessionBefore(today).day || kept.upTo != kept.last().Day {
		t.Errorf("the day that still runs is kept: %v", kept.last())
	}
	s.Close()

	// A new start goes on where the last one was.
	s = openDaily(t, f, dir, code(4))
	s.steps(t, 5)
	if got := f.histories(); len(got) != 6 || !slices.Equal(got[3:], []string{code(3), code(4), code(5)}) {
		t.Errorf("after a restart: %v", got)
	}
	if left := s.toRead(f.c.now(), lastOver(f.c.now())); left != 0 {
		t.Errorf("%d left", left)
	}
}

// The server before this one may have asked just before it ended.
func TestAStartWaitsAsBetweenTwo(t *testing.T) {
	f := newDaySource(2)
	s := openDaily(t, f, t.TempDir())
	s.pause = time.Second // as outside of tests
	s.steps(t, 1)
	if got := f.histories(); len(got) != 0 {
		t.Errorf("asked at once: %v", got)
	}
	f.c.add(daysPause)
	s.steps(t, 1)
	if got := f.histories(); len(got) != 1 {
		t.Errorf("after the pause: %v", got)
	}
}

func TestARefusalEndsTheReadingForADay(t *testing.T) {
	f, dir := newDaySource(4), t.TempDir()
	s := openDaily(t, f, dir)
	f.err[code(1)] = errRefused
	s.steps(t, 6)
	if got := f.histories(); len(got) != 2 {
		t.Fatalf("asked on after a refusal: %v", got)
	}
	s.Close()
	s = openDaily(t, f, dir) // a restart does not forget it
	f.c.add(23 * time.Hour)
	s.steps(t, 3)
	if got := f.histories(); len(got) != 2 {
		t.Fatalf("asked again within a day: %v", got)
	}
	f.c.add(2 * time.Hour)
	s.lookAndWait()
	s.steps(t, 4)
	// The first has missed a day by now, the one that was refused comes last.
	if got := f.histories(); len(got) != 6 || !slices.Equal(got[2:], []string{code(0), code(2), code(3), code(1)}) {
		t.Errorf("after the rest: %v", got)
	}
}

// Somebody looks at the table for the first time in days while the source
// refuses: both write the state.
func TestAPauseIsNotLostToALook(t *testing.T) {
	f, dir := newDaySource(1), t.TempDir()
	s := openDaily(t, f, dir)
	f.err[""] = errRefused
	for i := range 200 {
		s.days.mu.Lock()
		s.days.state = daysState{Asked: 1}
		s.days.mu.Unlock()
		var both sync.WaitGroup
		both.Go(s.wantDays)
		both.Go(func() { s.leaveSource(f.c.now().Add(daysRest), code(0), "refused") })
		both.Wait()
		var on daysState
		data, err := os.ReadFile(filepath.Join(s.days.dir, daysStateFile))
		if err != nil || json.Unmarshal(data, &on) != nil {
			t.Fatalf("%v %s", err, data)
		}
		if on.Until != f.c.now().Add(daysRest).UnixMilli() || on.Asked != f.c.now().UnixMilli() {
			t.Fatalf("time %d: %s", i, data)
		}
	}
	s.Close()
	s = openDaily(t, f, dir)
	s.steps(t, 3)
	if got := f.histories(); len(got) != 0 {
		t.Errorf("asked during the pause after a restart: %v", got)
	}
}

func TestTheChartsComeFirst(t *testing.T) {
	f := newDaySource(3)
	s := openDaily(t, f, t.TempDir())
	f.use.Asked = f.c.now().Add(-3 * time.Second)
	s.steps(t, 3)
	if got := f.histories(); len(got) != 0 {
		t.Fatalf("asked beside a chart: %v", got)
	}
	f.c.add(20 * time.Second)
	s.steps(t, 1)
	if got := f.histories(); len(got) != 1 {
		t.Fatalf("%v", got)
	}
	f.use.Refused = f.c.now()
	s.steps(t, 3)
	f.c.add(3 * time.Hour)
	s.steps(t, 3)
	if got := f.histories(); len(got) != 1 {
		t.Errorf("asked where a chart was refused: %v", got)
	}
}

func TestAStockTheSourceDoesNotHave(t *testing.T) {
	f := newDaySource(12)
	s := openDaily(t, f, t.TempDir())
	f.err[code(0)] = ErrNoDays
	s.steps(t, 3)
	if got := f.histories(); len(got) != 3 {
		t.Fatalf("%v", got)
	}
	if n := s.days.notes[code(0)]; n.n != 0 || s.toRead(f.c.now(), lastOver(f.c.now())) != 9 {
		t.Errorf("%+v, %d left", n, s.toRead(f.c.now(), lastOver(f.c.now())))
	}
	// Five in a row are no accident.
	f.err[""] = ErrNoDays
	s.steps(t, 9)
	if got := f.histories(); len(got) != 3+mostUnknown {
		t.Errorf("%d asked for", len(got))
	}
}

// One that went to another exchange has its days where the charts get them.
func TestDaysFromElsewhere(t *testing.T) {
	f, dir := newDaySource(12), t.TempDir()
	s := openDaily(t, f, dir)
	f.err[code(0)], f.err[code(1)], f.err[code(2)] = ErrNoDays, ErrNoDays, ErrNoDays
	f.elsewhere = func(symbol string) ([]DayBar, error) {
		switch symbol {
		case code(0):
			return f.days(symbol), nil
		case code(1):
			return nil, errors.New("no answer")
		}
		return nil, ErrNoDays
	}
	s.steps(t, 4)
	if got := s.kept1(t, code(0)); len(got.bars) < 300 || got.upTo != lastOver(f.c.now()).day {
		t.Errorf("%d days up to %d", len(got.bars), got.upTo) // without the one that runs
	}
	if !slices.Equal(f.others, []string{code(0), code(1), code(2)}) {
		t.Errorf("asked elsewhere for %v", f.others)
	}
	// Whoever did not answer is asked again the next day, who has none in a week.
	again := func(days int) (out []string) {
		f.c.add(time.Duration(days) * 24 * time.Hour)
		f.others = nil
		s.lookAndWait()
		s.steps(t, 14)
		return f.others
	}
	if got := again(1); slices.Contains(got, code(2)) || !slices.Contains(got, code(1)) {
		t.Errorf("the next day: %v", got)
	}
	if got := again(6); !slices.Contains(got, code(2)) {
		t.Errorf("a week later: %v", got)
	}

	// When the first has nothing for anyone, the other is not asked for all.
	f.err[""], f.others = ErrNoDays, nil
	f.c.add(20 * 24 * time.Hour)
	s.lookAndWait()
	if s.steps(t, 12); len(f.others) >= mostUnknown {
		t.Errorf("%d asked for elsewhere", len(f.others))
	}
}

// evening is after the close with the prices settled and the volumes whole.
func (f *daySource) evening() { f.c.add(6*time.Hour + 5*time.Minute) }

func TestTheDayComesFromTheQuotes(t *testing.T) {
	f := newDaySource(5)
	s := openDaily(t, f, t.TempDir())
	s.steps(t, 6)
	histories, requests := len(f.histories()), f.requests()
	day := newYorkDay(f.c.now().UnixMilli())
	old := s.kept1(t, code(1))

	f.c.add(4*time.Hour + 30*time.Minute) // the prices are the last ones, the volumes are not
	s.steps(t, 3)
	s.lookAndWait()
	if s.kept1(t, code(0)).upTo == day {
		t.Fatal("added before the volumes were whole")
	}
	if r := s.Stocks(context.Background(), Query{Limit: 9, Cols: []string{"rsi"}}); r.Technical.Live || r.Technical.Stocks != 5 {
		t.Errorf("half an hour after the close: %+v", r.Technical)
	}
	requests = f.requests()
	// The second pays a dividend of 1, the third's shares were split, the
	// fourth's quote is of the day before, the fifth's low is above its close.
	f.quote = func(q *market.StockQuote) {
		switch q.Symbol {
		case code(1):
			q.Prev--
		case code(2):
			q.Prev /= 2
		case code(3):
			q.At -= dayMs
		case code(4):
			q.Low = q.Price + 1
		}
	}
	f.c.add(95 * time.Minute)
	s.steps(t, 3)
	if n := f.requests() - requests; n != 1 {
		t.Errorf("%d requests for the day of 5 stocks", n)
	}
	got := s.kept1(t, code(0))
	if want := f.bar(code(0), day); got.last() != want || got.upTo != day {
		t.Errorf("%+v, want %+v", got.last(), want)
	}
	got = s.kept1(t, code(1))
	scale := float64(got.bars[10].C / old.bars[10].C)
	if want := 1 - 1/float64(old.last().C); math.Abs(scale-want) > 1e-6 || got.last() != f.bar(code(1), day) || got.bars[10].V != old.bars[10].V {
		t.Errorf("the days before a dividend are multiplied by %v, want %v", scale, want)
	}
	if got := s.kept1(t, code(2)); !got.gap || got.upTo == day {
		t.Errorf("a split is taken for a dividend: %+v", got.last())
	}
	if got := s.kept1(t, code(3)); got.gap || got.upTo != day || got.last().Day == day {
		t.Errorf("not traded: %+v, up to %d", got.last(), got.upTo)
	}
	if got := s.kept1(t, code(4)); !got.gap {
		t.Error("prices that do not fit together are taken")
	}
	if r := s.Stocks(context.Background(), Query{Limit: 9, Cols: []string{"rsi"}}); r.Technical.Stocks != 3 || r.Technical.Left != 2 {
		t.Errorf("%+v", r.Technical)
	}

	// Both are read again, on the next day.
	f.quote = nil
	f.c.add(10 * time.Hour)
	s.lookAndWait()
	s.steps(t, 4)
	if got := f.histories()[histories:]; !slices.Equal(got, []string{code(2), code(4)}) {
		t.Errorf("read again: %v", got)
	}
}

func TestAMissedDayIsNoticed(t *testing.T) {
	f := newDaySource(3)
	s := openDaily(t, f, t.TempDir())
	s.steps(t, 4)
	r := s.Stocks(context.Background(), Query{Limit: 9, Cols: []string{"rsi"}})
	if r.Technical.Stocks != 3 || r.Rows[0].Tech["rsi"] == 0 || !r.Technical.Live {
		t.Fatalf("%+v %+v", r.Technical, r.Rows[0])
	}
	f.evening()
	f.failAt = f.requests() + 1 // the round after the close fails, all evening
	s.steps(t, 2)
	f.c.add(13 * time.Hour) // 5:25 in New York
	s.lookAndWait()
	r = s.Stocks(context.Background(), Query{Limit: 9, Cols: []string{"rsi"}})
	if r.Technical.Stocks != 0 || r.Rows[0].Tech != nil || r.Technical.Left != 3 {
		t.Fatalf("a day is missing and there are values: %+v %+v", r.Technical, r.Rows[0])
	}
	s.steps(t, 4)
	if got := f.histories(); len(got) != 6 {
		t.Errorf("not read again: %v", got)
	}
	if r = s.Stocks(context.Background(), Query{Limit: 9, Cols: []string{"rsi"}}); r.Technical.Stocks != 3 || r.Technical.Day != "2026-12-22" || r.Technical.Live {
		t.Errorf("%+v", r.Technical)
	}
}

// On the day before Christmas the exchanges close at 13:00.
func TestAShortDay(t *testing.T) {
	f := newDaySource(1)
	s := openDaily(t, f, t.TempDir())
	s.steps(t, 2)
	f.evening()
	s.steps(t, 2)
	f.c.add(17*time.Hour + 55*time.Minute) // the 23rd, 12:00
	s.lookAndWait()
	f.evening()
	s.steps(t, 2)
	f.c.add(20*time.Hour + 45*time.Minute)                 // the 24th, 14:50
	f.quote = func(q *market.StockQuote) { q.Volume /= 2 } // some are not whole yet
	s.lookAndWait()
	f.quote = nil
	s.steps(t, 2)
	day := newYorkDay(f.c.now().UnixMilli())
	if s.kept1(t, code(0)).upTo == day {
		t.Error("added less than two hours after a short day")
	}
	f.c.add(12 * time.Minute)
	s.steps(t, 2)
	got := s.kept1(t, code(0))
	if got.upTo != day || len(f.histories()) != 1 {
		t.Errorf("up to %s, %d histories", dateText(got.upTo), len(f.histories()))
	}
	if want := f.bar(code(0), day); got.last() != want {
		t.Errorf("%+v, not %+v: a volume of before the last was taken", got.last(), want)
	}
}

func TestDaysOfStocksThatLeftAreDropped(t *testing.T) {
	f, dir := newDaySource(1), t.TempDir()
	today := newYorkDay(f.c.now().UnixMilli())
	if err := os.MkdirAll(filepath.Join(dir, "days"), 0o700); err != nil {
		t.Fatal(err)
	}
	for sym, ago := range map[string]int32{"US:LONG": daysAgain + 1, "US:LATELY": daysAgain - 1} {
		if err := writeDays(filepath.Join(dir, "days"), sym, &stockDays{bars: []DayBar{f.bar(sym, today-ago)}, upTo: today - ago, read: today - ago}); err != nil {
			t.Fatal(err)
		}
	}
	s := openDaily(t, f, dir)
	s.steps(t, 2)
	if got := symbolsWithDays(s.days.dir); !slices.Equal(got, []string{code(0), "US:LATELY"}) || len(s.days.notes) != 2 {
		t.Errorf("%v, %v", got, s.days.notes)
	}
}

// The first look finds an empty table; the days begin with the first look that
// finds a full one, not after a rest.
func TestTheDaysBeginWithTheTable(t *testing.T) {
	f := newDaySource(3)
	s := open(t, f, t.TempDir(), f.c)
	s.wantDays()
	s.lookAndWait()
	s.wantDays()
	for end := time.Now().Add(10 * time.Second); s.toRead(f.c.now(), lastOver(f.c.now())) > 0; time.Sleep(time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("the days are not read")
		}
	}
}

func TestTwoMissedDays(t *testing.T) {
	f, dir := newDaySource(1), t.TempDir()
	s := openDaily(t, f, dir)
	s.steps(t, 2)
	s.Close()
	f.c.add(24*time.Hour + 7*time.Hour) // the evening of the 23rd: its day alone could still be had from quotes
	s = openDaily(t, f, dir)
	s.steps(t, 2)
	if got := s.kept1(t, code(0)); len(f.histories()) != 2 || dateText(got.last().Day) != "2026-12-23" {
		t.Errorf("up to %s, %d histories", dateText(got.last().Day), len(f.histories()))
	}
}

func TestLiveFigures(t *testing.T) {
	f := newDaySource(2)
	s := openDaily(t, f, t.TempDir())
	s.steps(t, 3)
	r := s.Stocks(context.Background(), Query{Limit: 9, Cols: []string{"rsi", "perfW", candles}})
	day := newYorkDay(f.c.now().UnixMilli())
	all := append(s.kept1(t, code(0)).bars, f.bar(code(0), day))
	want := stats.FiguresOf(ofDay(all), false)
	if got := r.Rows[0].Tech; math.Abs(got["rsi"]-want.RSI) > 1e-4 || math.Abs(got["perfW"]-want.Week) > 1e-4 || got[candles] != float64(want.Candles) || len(got) != 3 {
		t.Errorf("%v, want %+v", got, want)
	}
	if r.Technical.Day != dateText(day) || !r.Technical.Live {
		t.Errorf("%+v", r.Technical)
	}
	if r := s.Stocks(context.Background(), Query{Limit: 9}); r.Technical != nil || r.Rows[0].Tech != nil {
		t.Error("columns nobody asked for")
	}
}

// A script gets days that open as those of a chart do, in summer and winter.
func TestDaysForScripts(t *testing.T) {
	f := newDaySource(1)
	s := openDaily(t, f, t.TempDir())
	s.steps(t, 2)
	list, hours := s.DayBars(code(0)), map[int]bool{}
	for _, b := range list {
		at := time.UnixMilli(b.T)
		if ny := at.In(newYork); ny.Format("15:04") != "09:30" || ny.Weekday() == time.Saturday || ny.Weekday() == time.Sunday {
			t.Fatalf("a day opens on %s", ny)
		}
		hours[at.UTC().Hour()] = true
	}
	if len(list) == 0 || len(hours) != 2 {
		t.Errorf("%d days, opening at %v UTC", len(list), hours)
	}
}

// A file that is damaged while the server runs is read anew, whoever finds it.
func TestDamagedWhileItRuns(t *testing.T) {
	for name, look := range map[string]func(s *Store){
		// Its figures are there already: the file is read for new prices.
		"table":  func(s *Store) { s.Stocks(context.Background(), Query{Limit: 9, Cols: []string{"rsi"}}) },
		"script": func(s *Store) { s.DayBars(code(0)) },
	} {
		t.Run(name, func(t *testing.T) {
			f := newDaySource(2)
			s := openDaily(t, f, t.TempDir())
			s.steps(t, 3)
			whole := s.DayBars(code(0))
			if len(whole) == 0 {
				t.Fatal("no days")
			}
			path := daysPath(s.days.dir, code(0))
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, data[:len(data)/2], 0o600); err != nil {
				t.Fatal(err)
			}
			f.c.add(openAge)
			s.lookAndWait()
			look(s)
			s.steps(t, 1)
			if got := f.histories(); len(got) != 3 || got[2] != code(0) {
				t.Errorf("asked for %v", got)
			}
			if got := s.DayBars(code(0)); !slices.Equal(got, whole) {
				t.Errorf("%d days, not the %d of before", len(got), len(whole))
			}
		})
	}
}

func TestConditionsOnFigures(t *testing.T) {
	f := newDaySource(4)
	s := openDaily(t, f, t.TempDir())
	s.steps(t, 3) // the fourth has none yet
	inf := math.Inf(1)
	ask := func(w ...Between) Reply {
		return s.Stocks(context.Background(), Query{Limit: 9, Where: w})
	}
	if r := ask(Between{"rsi", 0, 100}); r.Total != 3 || r.Unknown != 1 {
		t.Errorf("%d found, %d not known", r.Total, r.Unknown)
	}
	if r := ask(Between{"rsi", 101, inf}); r.Total != 0 || r.Unknown != 1 {
		t.Errorf("%d found, %d not known", r.Total, r.Unknown)
	}
	if r := ask(Between{"rsi", 101, inf}); !r.Technical.Live || r.Technical.Day != "2026-12-22" {
		t.Errorf("nothing found, and the day it was looked for is %+v", r.Technical)
	}
	// What fails another condition is not left out for want of a value.
	if r := ask(Between{"rsi", 0, 100}, Between{"cap", 999_998, inf}); r.Total != 3 || r.Unknown != 0 {
		t.Errorf("%d found, %d not known", r.Total, r.Unknown)
	}
	fig := &stats.Figures{}
	for i, p := range stats.Patterns {
		if p.ID == "hammer" || p.ID == "long_upper_shadow" {
			fig.Candles |= 1 << i
		}
	}
	row := &Row{figures: fig}
	for _, c := range []struct {
		from, to float64
		in       bool
	}{{1, 99, true}, {-99, -1, true}, {10, 10, true}, {5, 5, false}, {100, inf, false}} {
		if in, known := (Between{candles, c.from, c.to}).meets(row); in != c.in || !known {
			t.Errorf("%v to %v: %v", c.from, c.to, in)
		}
	}
}
