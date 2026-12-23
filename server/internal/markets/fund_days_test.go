package markets

import (
	"context"
	"slices"
	"testing"
	"time"
)

// openFundDays is a filled table of funds whose days are read by daysStep only.
func openFundDays(t *testing.T, f *daySource, stocks *Store, dir string) *Store {
	t.Helper()
	s, err := Open(Config{Source: f, Stocks: stocks, Dir: dir, Now: f.c.now, Pause: -1})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	s.days.mu.Lock()
	s.days.running, s.days.state.Asked = true, f.c.now().UnixMilli()
	s.days.mu.Unlock()
	s.lookAndWait()
	return s
}

func TestDaysOfFundsComeAfterThoseOfStocks(t *testing.T) {
	f, dir := newDaySource(4), t.TempDir()
	stocks := openDaily(t, f, dir)
	funds := openFundDays(t, f, stocks, dir) // code(1) and code(2)
	stocks.steps(t, 3)
	funds.steps(t, 3)
	if got := f.histories(); len(got) != 3 {
		t.Fatalf("the funds do not wait: %v", got)
	}
	stocks.steps(t, 1)
	funds.steps(t, 3)
	if got := f.histories(); !slices.Equal(got[4:], []string{code(1), code(2)}) {
		t.Fatalf("asked for %v", got)
	}
	r := funds.Stocks(context.Background(), Query{Limit: 9, Sort: "perfM", Cols: []string{"perfM", "perfY"}})
	if r.Technical == nil || r.Technical.Stocks != 2 || r.Technical.Left != 0 || len(r.Rows) != 2 || r.Rows[0].Tech["perfM"] == 0 || r.Rows[1].Tech["perfY"] == 0 {
		t.Fatalf("%+v, %+v", r.Technical, r.Rows)
	}
	if funds.days.dir == stocks.days.dir {
		t.Error("one folder: each would drop the other's")
	}

	// The day that is over is put after them from the funds' own quotes.
	f.c.add(6*time.Hour + 30*time.Minute) // 18:30
	funds.steps(t, 2)
	today := newYorkDay(f.c.now().UnixMilli())
	if got := funds.kept1(t, code(1)).last().Day; got != today {
		t.Errorf("the last day is %s", dateText(got))
	}
	if n := len(f.histories()); n != 6 {
		t.Errorf("%d histories", n)
	}
}

// One source has the days of both: what it refuses to one it is not asked by
// the other.
func TestDaysRefusedToFundsAreRefusedToStocks(t *testing.T) {
	f, dir := newDaySource(3), t.TempDir()
	stocks := openDaily(t, f, dir)
	stocks.steps(t, 3)
	funds := openFundDays(t, f, stocks, dir)
	f.err[code(1)] = errRefused
	funds.steps(t, 3)
	n := len(f.histories())
	if n != 4 {
		t.Fatalf("%v", f.histories())
	}
	stocks.days.forget(code(0))
	stocks.steps(t, 2)
	if len(f.histories()) != n {
		t.Error("the stocks went on after a refusal")
	}
	// And the other way round, also after a start that forgot the funds' part.
	funds.days.mu.Lock()
	funds.days.state.Until = 0
	funds.days.mu.Unlock()
	funds.steps(t, 2)
	if len(f.histories()) != n {
		t.Error("the funds went on")
	}
	f.c.add(daysRest + time.Minute)
	f.err = nil
	stocks.steps(t, 3)
	funds.steps(t, 3)
	if got := f.histories(); len(got) <= n {
		t.Error("nobody goes on after the rest")
	}
}
