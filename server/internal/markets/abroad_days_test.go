package markets

import (
	"context"
	"fmt"
	"hash/fnv"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"candle/market"

	"chartwick/internal/provider"
)

// abroadDaysFake has 300 days of every stock, up to the day before `upTo`.
type abroadDaysFake struct {
	abroadFake
	upTo time.Time

	of   sync.Mutex
	read []string
	bad  map[string]error
	use  provider.HostUse
}

func (f *abroadDaysFake) AbroadDaysUse(string) provider.HostUse {
	f.of.Lock()
	defer f.of.Unlock()
	return f.use
}

func (f *abroadDaysFake) histories() []string {
	f.of.Lock()
	defer f.of.Unlock()
	return append([]string{}, f.read...)
}

func (f *abroadDaysFake) AbroadDays(_ context.Context, symbol string) ([]DayBar, error) {
	f.of.Lock()
	defer f.of.Unlock()
	f.read = append(f.read, symbol)
	if err := f.bad[symbol]; err != nil {
		return nil, err
	}
	var out []DayBar
	for d := f.upTo.AddDate(0, 0, -420); d.Before(f.upTo); d = d.AddDate(0, 0, 1) {
		if d.Weekday() != time.Saturday && d.Weekday() != time.Sunday {
			c := float32(100 + 10*math.Sin(float64(len(out))/9))
			out = append(out, DayBar{Day: dayOf(d), O: c, H: c + 1, L: c - 1, C: c, V: 1e6})
		}
	}
	out[len(out)-1] = DayBar{Day: out[len(out)-1].Day, O: 100, H: 101, L: 99, C: 100, V: 1e6}
	return out, nil
}

// sizeOf is the same in every round, or others would be the largest.
func sizeOf(symbol string) float64 {
	h := fnv.New32a()
	h.Write([]byte(symbol))
	return 1e9 + float64(h.Sum32())
}

// calm waits until ok; each history is a file that is synced, which takes long on
// a disk others are busy with.
func (a *Abroad) calm(t *testing.T, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(90 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatal("still at it")
}

func (a *Abroad) noteOf(symbol string) dayNote {
	a.days.mu.Lock()
	defer a.days.mu.Unlock()
	return a.days.notes[symbol]
}

func openAbroadDays(t *testing.T, f *abroadDaysFake, c *clock, dir string) *Abroad {
	t.Helper()
	a, err := OpenAbroad(AbroadConfig{Source: f, Dir: dir, Now: c.now, Pause: -1})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(a.Close)
	return a
}

func TestAbroadDaysAreReadAndGoOn(t *testing.T) {
	c := &clock{t: time.Date(2026, 12, 23, 2, 0, 0, 0, time.UTC)} // Wednesday, 10:00 in Hong Kong
	f := &abroadDaysFake{upTo: time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)}
	f.quote = func(q *market.AbroadQuote) { q.At, q.Cap = c.now().UnixMilli(), sizeOf(q.Symbol) }
	dir := t.TempDir()
	a := openAbroadDays(t, f, c, dir)
	ask := func(q Query) Reply { q.Limit = 5; return a.List(context.Background(), "hk", q) }
	if !(Query{Cols: []string{"rsi", "ema.21"}}).Abroad() || (Query{Cols: []string{"beta"}}).Abroad() || (Query{Cols: []string{"revenue"}}).Abroad() {
		t.Error("the wrong columns are answered")
	}
	ask(Query{})
	a.calm(t, func() bool {
		return ask(Query{Cols: []string{"rsi"}}).Technical.Stocks == abroadDaysMost
	})
	r := ask(Query{Cols: []string{"rsi", "perfM", "sma.7"}, Where: []Between{{Column: "rsi", Min: 0, Max: 100}}, Sort: "cap"})
	if r.Technical.Stocks != abroadDaysMost || r.Total != abroadDaysMost || !r.Technical.Live || r.Technical.Day != "2026-12-23" {
		t.Fatalf("%+v total %d", r.Technical, r.Total)
	}
	if tech := r.Rows[0].Tech; tech["rsi"] == 0 || tech["sma.7"] < 90 || tech["sma.7"] > 110 {
		t.Errorf("%v", tech)
	}
	top := r.Rows[0].Symbol

	// The day ends: it is put after the others, and no history is read again.
	price, prev := 104.0, 100.0
	f.mu.Lock()
	f.quote = func(q *market.AbroadQuote) {
		q.At, q.Cap, q.Price, q.Prev, q.High, q.Low, q.Open = c.now().UnixMilli(), sizeOf(q.Symbol), price, prev, price+1, price-1, price
	}
	f.mu.Unlock()
	c.add(7 * time.Hour) // 17:00
	a.wantDays("hk")
	next := func(day time.Time) func() bool {
		return func() bool { a.wakeDays(); return a.noteOf(top).upTo == dayOf(day) }
	}
	a.calm(t, next(time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)))
	kept, err := readDays(a.days.dir, fileOf(top))
	if err != nil || kept.last().C != 104 || kept.gap {
		t.Fatalf("%+v %v", kept.last(), err)
	}
	// The next one with a dividend of 2: the days before are 2 less.
	f.mu.Lock()
	price, prev = 103, 102
	f.mu.Unlock()
	before := kept.bars[len(kept.bars)-2].C
	c.add(24 * time.Hour)
	a.calm(t, next(time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)))
	kept, _ = readDays(a.days.dir, fileOf(top))
	if n := len(kept.bars); kept.bars[n-1].C != 103 || kept.bars[n-2].C != 102 || kept.bars[n-3].C != before-2 {
		t.Errorf("after a dividend: %v", kept.bars[n-3:])
	}
	if n := len(f.histories()); n != abroadDaysMost {
		t.Errorf("%d histories were read", n)
	}
	// Two days nobody was here: what is missing is read again.
	a.Close()
	f.mu.Lock()
	price, prev = 90, 97
	f.mu.Unlock()
	c.add(4 * 24 * time.Hour) // Monday the 28th
	f.of.Lock()
	f.upTo, f.read = time.Date(2026, 12, 29, 0, 0, 0, 0, time.UTC), nil
	f.of.Unlock()
	b := openAbroadDays(t, f, c, dir)
	b.List(context.Background(), "hk", Query{Limit: 5})
	b.calm(t, func() bool {
		b.daysStep()
		n := b.noteOf(top)
		return n.whole() && n.upTo >= dayOf(time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC))
	})
}

func TestAbroadDaysLeaveTheSource(t *testing.T) {
	c := &clock{t: time.Date(2026, 12, 23, 2, 0, 0, 0, time.UTC)}
	f := &abroadDaysFake{upTo: time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC), bad: map[string]error{}}
	f.quote = func(q *market.AbroadQuote) { q.At, q.Cap = c.now().UnixMilli(), sizeOf(q.Symbol) }
	for _, s := range abroadMarkets()["hk"].stocks {
		f.bad[s.symbol] = fmt.Errorf("%w: 403", errRefused)
	}
	dir := t.TempDir()
	a := openAbroadDays(t, f, c, dir)
	a.List(context.Background(), "hk", Query{Limit: 5})
	a.settle(t)
	a.calm(t, func() bool { return len(f.histories()) > 0 })
	a.Close()
	if n := len(f.histories()); n != 1 {
		t.Fatalf("%d were asked after a refusal", n)
	}
	b := openAbroadDays(t, f, c, dir) // a start does not forget it
	b.wakeDays()
	b.wakeDays()
	if r := b.List(context.Background(), "hk", Query{Limit: 5, Cols: []string{"rsi"}}); r.Technical.Next == 0 || r.Technical.Left != abroadDaysMost {
		t.Errorf("%+v", r.Technical)
	}
	// Tokyo's come from another place.
	b.List(context.Background(), "jp", Query{Limit: 5})
	b.calm(t, func() bool { return len(f.histories()) > 20 })
	b.Close()
	for _, s := range f.histories()[1:] {
		if !strings.HasPrefix(s, "TSE:") {
			t.Fatalf("%s was asked", s)
		}
	}
	if n := len(f.histories()); n > abroadDaysADay {
		t.Errorf("%d in a day", n)
	}
}

func TestAbroadDaysOfTheWeb(t *testing.T) {
	var asked []string
	status := http.StatusOK
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.Path+" "+r.URL.Query().Get("param")+" "+r.UserAgent())
		w.WriteHeader(status)
		day := `["2026-12-22","10","11","12","9","500"],["2026-12-23","11","12.5","13","10","600",{"cqr":"2026-12-23"},"0.4","5"]`
		switch {
		case strings.HasPrefix(r.URL.Path, "/chart/"):
			fmt.Fprint(w, `[{"localDate":"20261222","closePrice":3605.0,"openPrice":3600.0,"highPrice":3659.0,"lowPrice":3576.0,"accumulatedTradingVolume":27076000},{"localDate":"20261223","closePrice":3595,"openPrice":3600,"highPrice":3641,"lowPrice":3562,"accumulatedTradingVolume":22415600}]`)
		default:
			fmt.Fprintf(w, `{"code":0,"data":{"%s":{"qfqday":[%s]}}}`, strings.Split(r.URL.Query().Get("param"), ",")[0], day)
		}
	}))
	defer srv.Close()
	w := &Web{http: srv.Client(), days: srv.URL, now: func() time.Time { return time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC) }}
	for symbol, volume := range map[string]float32{"HKEX:00700": 600, "SSE:600519": 60_000, "SSE:688981": 600, "SZSE:300750": 60_000, "TSE:7203": 22415600} {
		bars, err := w.AbroadDays(context.Background(), symbol)
		if err != nil || len(bars) != 2 || bars[1].V != volume || bars[1].Day != dayOf(time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)) {
			t.Errorf("%s: %v %v", symbol, bars, err)
		}
	}
	for _, a := range asked {
		if !strings.HasSuffix(a, " "+userAgent) {
			t.Error(a)
		}
	}
	status = http.StatusForbidden
	if _, err := w.AbroadDays(context.Background(), "TSE:7203"); err == nil || !strings.Contains(err.Error(), "refused") {
		t.Error(err)
	}
	status = http.StatusNotFound
	if _, err := w.AbroadDays(context.Background(), "TSE:7203"); err != ErrNoDays {
		t.Error(err)
	}
}

// Answers without a day cost no history that is there, and after a few in a row
// the source is left alone.
func TestAbroadDaysThatAreEmpty(t *testing.T) {
	c := &clock{t: time.Date(2026, 12, 23, 2, 0, 0, 0, time.UTC)}
	f := &abroadDaysFake{upTo: time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC), bad: map[string]error{}}
	f.quote = func(q *market.AbroadQuote) {
		q.At, q.Cap, q.Prev, q.Open, q.High, q.Low, q.Price = c.now().UnixMilli(), sizeOf(q.Symbol), 100, 100, 101, 99, 100
	}
	a := openAbroadDays(t, f, c, t.TempDir())
	a.List(context.Background(), "hk", Query{Limit: 5})
	a.calm(t, func() bool { return len(f.histories()) == abroadDaysMost })
	a.Close() // its own rounds would come between
	a.ctx = context.Background()
	kept := a.wantedDays([]string{"hk"})[:7]
	before := map[string]int{}
	for _, s := range kept {
		before[s] = a.noteOf(s).n
		f.bad[s] = ErrNoDays
	}
	now := c.now().AddDate(0, 0, 1)
	for i, s := range kept[:mostUnknown] {
		if resting := a.days.state.Until["tencent"] > now.UnixMilli(); resting {
			t.Fatalf("left alone after %d", i)
		}
		a.readHistory(s, now)
	}
	if a.days.state.Until["tencent"] <= now.UnixMilli() {
		t.Error("it goes on asking")
	}
	today := dayOf(now)
	for i, s := range kept[:mostUnknown] {
		old, err := readDays(a.days.dir, fileOf(s))
		if err != nil || len(old.bars) != before[s] || before[s] == 0 || a.noteOf(s).n != before[s] {
			t.Errorf("%s: %+v %v, had %d", s, a.noteOf(s), err, before[s])
		} else if again := old.read + againAfter(s) - today; i < mostUnknown-1 && again != noDaysAgain {
			t.Errorf("%s: asked for again after %d days", s, again)
		}
	}
	// One that has days in between begins the count anew.
	delete(f.bad, kept[5])
	for range mostUnknown - 1 {
		a.readHistory(kept[6], now)
	}
	a.readHistory(kept[5], now)
	a.days.state.Until["tencent"] = 0
	if a.readHistory(kept[6], now); a.days.state.Until["tencent"] != 0 {
		t.Error("one that is empty is no reason")
	}
}

// Without pauses, as the fixture runs, the end of the work on the US stocks is
// noticed soon and not after minutes: nothing wakes this work then.
func TestAbroadDaysGoOnAfterTheOthers(t *testing.T) {
	c := &clock{t: time.Date(2026, 12, 23, 2, 0, 0, 0, time.UTC)}
	f := &abroadDaysFake{upTo: time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)}
	f.quote = func(q *market.AbroadQuote) { q.At, q.Cap = c.now().UnixMilli(), sizeOf(q.Symbol) }
	var busy atomic.Bool
	var asked atomic.Int32
	busy.Store(true)
	a, err := OpenAbroad(AbroadConfig{Source: f, Dir: t.TempDir(), Now: c.now, Pause: -1, Others: func() bool { asked.Add(1); return busy.Load() }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(a.Close)
	a.List(context.Background(), "hk", Query{Limit: 5, Cols: []string{"rsi"}})
	a.calm(t, func() bool { return asked.Load() >= 2 }) // at the start, and when the round is over: after that nothing wakes it
	time.Sleep(50 * time.Millisecond)
	if n := len(f.histories()); n != 0 {
		t.Fatalf("%d histories were read while the others were at it", n)
	}
	busy.Store(false)
	for end := time.Now().Add(15 * time.Second); len(f.histories()) == 0; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("still waiting for the others")
		}
	}
}
