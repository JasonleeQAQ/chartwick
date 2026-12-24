package markets

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestFilesOfDays(t *testing.T) {
	dir := t.TempDir()
	in := &stockDays{upTo: 20_444, read: 20_440, gap: true}
	for i := range int32(700) {
		in.append(DayBar{Day: 19_000 + i, O: 1.5, H: 2.25, L: 1, C: 1.75, V: 3e9}, 1)
	}
	in.upTo = 20_444
	if len(in.bars) != DaysKept || in.bars[0].Day != 19_060 {
		t.Fatalf("%d days from %d", len(in.bars), in.bars[0].Day)
	}
	if err := writeDays(dir, "US:BRK-B", in); err != nil {
		t.Fatal(err)
	}
	got, err := readDays(dir, "US:BRK-B")
	if err != nil || !slices.Equal(got.bars, in.bars) || got.upTo != in.upTo || got.read != in.read || !got.gap {
		t.Errorf("%v %+v", err, got)
	}
	if got := symbolsWithDays(dir); !slices.Equal(got, []string{"US:BRK-B"}) {
		t.Errorf("%v", got)
	}
	path := filepath.Join(dir, "BRK-B.days")
	data, _ := os.ReadFile(path)
	if err := os.WriteFile(path, data[:len(data)-5], 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readDays(dir, "US:BRK-B"); !errors.Is(err, errDaysFile) {
		t.Errorf("a short file: %v", err)
	}
}

// An empty file of before there was a second source is as good as none.
func TestEmptyFilesOfOneSource(t *testing.T) {
	dir := t.TempDir()
	if err := writeDays(dir, "US:X", &stockDays{read: 20_440}); err != nil {
		t.Fatal(err)
	}
	if got, err := readDays(dir, "US:X"); err != nil || got.read != 20_440 {
		t.Errorf("%+v, %v", got, err)
	}
	path := filepath.Join(dir, "X.days")
	data, _ := os.ReadFile(path)
	data[11] = 0
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readDays(dir, "US:X"); !errors.Is(err, errDaysFile) {
		t.Errorf("%v", err)
	}
}

func TestDaysSinceABreak(t *testing.T) {
	days := func(closes ...float32) (out []DayBar) {
		for i, c := range closes {
			out = append(out, DayBar{Day: 20_000 + int32(i), O: c, H: c, L: c, C: c})
		}
		return out
	}
	rest := days(10, 10, 10, 10)
	rest[2].Day, rest[3].Day = 20_100, 20_101
	for _, c := range []struct {
		name string
		in   []DayBar
		left int
	}{
		{"steps as there are", days(10, 14, 10, 7, 9), 5},
		{"a company split off, and a step before", days(5, 10, 10, 5.2, 5.3), 2},
		{"put together without the prices before", days(10, 10, 20), 1},
		{"a long rest", rest, 2},
		{"none", nil, 0},
	} {
		if got := sinceBreak(c.in); len(got) != c.left || c.left > 0 && got[len(got)-1] != c.in[len(c.in)-1] {
			t.Errorf("%s: %d days left, want %d", c.name, len(got), c.left)
		}
	}
}

func TestPricesAreThoseOfTheSource(t *testing.T) {
	for _, want := range []float64{0.0123, 0.07, 1.005, 16.05, 44.39, 387.5601, 999.99, 1000.01, 8123.45, 40_123.37} {
		if got := price(float32(want)); got != want {
			t.Errorf("%v came back as %v", want, got)
		}
	}
}

func TestParseDays(t *testing.T) {
	const row = `["2025-08-29","20.60","19.80","20.80","19.70","1000.00"]`
	got, err := parseDays([]byte(`{"code":0,"data":{"usLCID.OQ":{"qfqday":[`+row+`,["2025-09-02","18.93","17.66","19.41","17.36","500.00",{"FHcontent":"","hgcgContent":"每10股合成1股","cqr":"2025-09-02"}]]}}}`), "usLCID.OQ", longestRest)
	if err != nil || len(got) != 2 || got[0] != (DayBar{Day: 20_329, O: 20.6, H: 20.8, L: 19.7, C: 19.8, V: 100}) || got[1].V != 500 {
		t.Errorf("%v %+v", err, got)
	}
	got, err = parseDays([]byte(`{"data":{"usAVGO.OQ":{"qfqday":[`+row+`,["2025-09-02","18.93","17.66","19.41","17.36","500.00",{"hgcgContent":"每1股拆分成10股"}]]}}}`), "usAVGO.OQ", longestRest)
	if err != nil || got[0].V != 10_000 {
		t.Errorf("%v %+v", err, got)
	}
	got, err = parseDays([]byte(`{"data":{"usX.N":{"qfqday":[`+row+`,["2025-09-02","18.93","17.66","19.41","17.36","500.00",{"hgcgContent":"每0股拆分成10股"}]]}}}`), "usX.N", longestRest)
	if err != nil || got[0].V != 1000 {
		t.Errorf("a split of no share: %v %+v", err, got)
	}
	// Days of before a hole of a year
	got, err = parseDays([]byte(`{"data":{"usX.N":{"qfqday":[`+row+`,["2026-08-31","30","31","32","29","1"],["2026-09-01","31","32","33","30","2"]]}}}`), "usX.N", longestRest)
	if err != nil || len(got) != 2 || got[0].C != 31 {
		t.Errorf("a hole: %v %+v", err, got)
	}
	for body, want := range map[string]error{
		`{"data":{"usX.N":{"day":[` + row + `,["2026-08-31","30","31","32","29","1"]]}}}`:               ErrNoDays, // it has left this exchange
		`{"data":{"usX.N":{"day":[` + row + `,["2025-09-02","18.93","17.66","19.41","17.36","NaN"]]}}}`: ErrNoDays,
		`{"data":{"usX.N":{"day":[` + row + `]}}}`:                                                      ErrNoDays, // only today's: another code
		`{"data":{"usX.N":{"day":[]}}}`:                                                                 ErrNoDays,
		`{"data":[]}`:                                                                                   errRefused,
		`<html>who are you?</html>`:                                                                     errRefused,
		`{"data":{"usX.N":{"day":[` + row + `,["2025-09-02","x","17.66","19.41","17.36","1"]]}}}`:       ErrNoDays,
	} {
		if _, err := parseDays([]byte(body), "usX.N", longestRest); !errors.Is(err, want) {
			t.Errorf("%s: %v", body, err)
		}
	}
}

// BenchmarkFiguresOfTheTable is what a round of new quotes costs while somebody
// looks at technical columns: 1,500 stocks, each file read.
func BenchmarkFiguresOfTheTable(b *testing.B) {
	f := newDaySource(1)
	s, err := Open(Config{Source: f, Dir: b.TempDir(), Now: f.c.now, Pause: -1})
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(s.Close)
	rows := make([]Row, 1500)
	over := lastOver(f.c.now())
	for i := range rows {
		sym := code(i)
		rows[i].Symbol = sym
		bars, err := f.Days(context.Background(), Listed{Symbol: sym})
		if err != nil {
			b.Fatal(err)
		}
		bars = slices.DeleteFunc(bars, func(d DayBar) bool { return d.Day > over.day })
		if err := s.days.write(sym, &stockDays{bars: bars, upTo: over.day, read: over.day}); err != nil {
			b.Fatal(err)
		}
	}
	day, now := newYorkDay(f.c.now().UnixMilli()), f.c.now().UnixMilli()
	for b.Loop() {
		now++
		s.mu.Lock()
		for i := range rows {
			d := f.bar(rows[i].Symbol, day)
			s.kept.Quotes[rows[i].Symbol] = Quote{Price: float64(d.C), Open: float64(d.O), High: float64(d.H), Low: float64(d.L), Volume: float64(d.V), Prev: f.price(rows[i].Symbol, over.day), At: now, Got: now}
		}
		s.mu.Unlock()
		if _, live, _ := s.addFigures(b.Context(), rows, nil); !live || s.technicalOf(rows).Stocks != len(rows) {
			b.Fatalf("%+v", s.technicalOf(rows))
		}
	}
}
