package markets

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"candle/market"
)

func TestAPageOfCoinsTakesLittleMemory(t *testing.T) {
	body := "[" + strings.Repeat("{},", 2_700_000) + "{}]"
	w := webOn(t, func(rw http.ResponseWriter, _ *http.Request) { _, _ = rw.Write([]byte(body)) })
	w.coins = w.sec
	var a, b runtime.MemStats
	runtime.ReadMemStats(&a)
	_, err := w.Coins(context.Background(), 1)
	runtime.ReadMemStats(&b)
	took := (b.TotalAlloc - a.TotalAlloc) >> 20
	t.Logf("%d MB for %d, err=%v", took, len(body)>>20, err)
	if err == nil || took > 20 {
		t.Errorf("%d MB, err=%v", took, err)
	}
	for _, bad := range []string{"", "{}", "null", `[{"id":"a"}`, `[1]`} {
		body = bad
		if _, err := w.Coins(context.Background(), 1); err == nil {
			t.Errorf("%q was taken", bad)
		}
	}
}

// JSON has no infinity: one in a row would cost the whole answer.
func TestAbsurdNumbersDoNotStopAnAnswer(t *testing.T) {
	big := math.MaxFloat64
	coins := []Coin{
		{ID: "a", Code: "a", Price: big, Top: 1e-300, High: big, Low: 1e-300, Cap: big, Volume: big, Day: &big, Hour: &big},
		{ID: "b", Code: "b", Price: 1e-300, Top: big, Cap: big, Volume: big},
	}
	var rows []Row
	for _, c := range coins {
		rows = append(rows, coinRow(c, ""))
	}
	src := &listSource{quotes: []market.StockQuote{
		{Symbol: "US:A", Price: big, Prev: 1e-300, Open: big, High: big, Low: 1e-300, Volume: big, AvgVolume: 1e-300, Turnover: big, Cap: big, YearHigh: big, YearLow: 1e-300, PE: big},
		{Symbol: "US:B", Price: big, Prev: 1, Open: 1, High: big, Low: 1, Volume: 1, AvgVolume: big, Turnover: big, Cap: big},
	}}
	s := open(t, src, t.TempDir(), noon())
	s.lookAndWait()
	for name, v := range map[string]any{
		"coins": rows, "lists of coins": lists(coinTops, rows, 5, false),
		"stocks": s.Stocks(context.Background(), Query{Limit: 9}), "lists of stocks": s.Lists(context.Background(), Query{}, 5),
	} {
		if _, err := json.Marshal(v); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	if out := s.Stocks(context.Background(), Query{Limit: 9}); len(out.Rows) != 2 {
		t.Errorf("%d rows", len(out.Rows))
	}
}

func TestAbsurdEarningsDoNotStopTheFile(t *testing.T) {
	w := webOn(t, func(rw http.ResponseWriter, r *http.Request) {
		var rows []string
		for q := range 8 {
			from := noon().now().AddDate(0, -3*(q+1), 0)
			rows = append(rows, fmt.Sprintf(`{"cik":7,"start":"%s","end":"%s","val":1.7e308}`, from.AddDate(0, 0, 1).Format("2006-01-02"), from.AddDate(0, 3, 0).Format("2006-01-02")))
		}
		_, _ = fmt.Fprintf(rw, `{"data":[%s]}`, strings.Join(rows, ","))
	})
	w.now = noon().now
	got, err := w.Earnings(context.Background())
	if err != nil || len(got) != 1 {
		t.Fatalf("%v %+v", err, got)
	}
	if _, err := json.Marshal(got); err != nil {
		t.Errorf("%v", err)
	}
}

func TestAPriceOfNextToNothing(t *testing.T) {
	f := newDaySource(1)
	s := openDaily(t, f, t.TempDir())
	over := lastOver(f.c.now())
	kept := &stockDays{upTo: over.day, read: over.day}
	for day := over.day - 400; day <= over.day; day++ {
		if _, ok := sessionOn(day); ok {
			v := float32(3)
			if day > over.day-5 {
				v = 2e-5
			}
			kept.bars = append(kept.bars, DayBar{Day: day, O: v, H: v, L: v, C: v, V: 1})
		}
	}
	if err := s.days.write(code(0), kept); err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	q := s.kept.Quotes[code(0)]
	q.At = 0
	s.kept.Quotes[code(0)] = q
	s.mu.Unlock()
	var cols []string
	for id := range technicals {
		cols = append(cols, id)
	}
	out := s.Stocks(context.Background(), Query{Limit: 5, Cols: cols, Sort: "perfM"})
	if len(out.Rows) != 1 || out.Rows[0].figures == nil {
		t.Fatalf("%+v", out)
	}
	if _, err := json.Marshal(out); err != nil {
		t.Error(err)
	}
}

func TestDamagedFilesOfDays(t *testing.T) {
	good := func() *stockDays {
		s := &stockDays{upTo: 20_100, read: 20_100}
		for i := range int32(30) {
			s.bars = append(s.bars, DayBar{Day: 20_000 + i, O: 2, H: 3, L: 1, C: 2, V: 5})
		}
		return s
	}
	nan, inf := float32(math.NaN()), float32(math.Inf(1))
	for name, harm := range map[string]func(s *stockDays){
		"":              func(*stockDays) {},
		"NaN":           func(s *stockDays) { s.bars[3].C = nan },
		"infinite":      func(s *stockDays) { s.bars[3].H = inf },
		"much volume":   func(s *stockDays) { s.bars[3].V = inf },
		"no price":      func(s *stockDays) { s.bars[29].L = 0 },
		"order":         func(s *stockDays) { s.bars[4].Day = 20_001 },
		"twice":         func(s *stockDays) { s.bars[4].Day = 20_003 },
		"ends too soon": func(s *stockDays) { s.upTo = 20_010 },
		"too many": func(s *stockDays) {
			s.bars = nil
			for i := range int32(DaysKept + 1) {
				s.bars = append(s.bars, DayBar{Day: 10_000 + i, O: 2, H: 3, L: 1, C: 2, V: 5})
			}
		},
	} {
		dir, s := t.TempDir(), good()
		harm(s)
		if err := writeDays(dir, "US:X", s); err != nil {
			t.Fatal(err)
		}
		if _, err := readDays(dir, "US:X"); (name == "") != (err == nil) || err != nil && !errors.Is(err, errDaysFile) {
			t.Errorf("%q: %v", name, err)
		}
	}
}

// What says that it is of a day to come would never be read again.
func TestDaysToComeAreReadAnew(t *testing.T) {
	f, dir := newDaySource(2), t.TempDir()
	s := openDaily(t, f, dir)
	s.steps(t, 2)
	s.Close()
	kept, err := readDays(s.days.dir, code(0))
	if err != nil {
		t.Fatal(err)
	}
	kept.upTo, kept.read = 60_000, 60_000
	if err := writeDays(s.days.dir, code(0), kept); err != nil {
		t.Fatal(err)
	}
	state := filepath.Join(dir, "days", daysStateFile)
	if err := os.WriteFile(state, []byte(`{"asked":0,"until":9000000000000000}`), 0o600); err != nil {
		t.Fatal(err)
	}
	s = openDaily(t, f, dir)
	f.asked = nil
	s.steps(t, 1)
	if n := len(f.histories()); n != 0 {
		t.Errorf("the pause is not kept: %d requests", n)
	}
	f.c.add(daysRest)
	s.steps(t, 3)
	if got := f.histories(); len(got) == 0 || got[0] != code(0) {
		t.Errorf("read: %v", got)
	}
}
