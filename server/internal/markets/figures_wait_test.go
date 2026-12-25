package markets

import (
	"context"
	"os"
	"syscall"
	"testing"
	"time"
)

// tableOfDays is a table of n stocks that all have their days.
func tableOfDays(t *testing.T, n int) (*Store, *daySource) {
	t.Helper()
	f := newDaySource(n)
	s := openDaily(t, f, t.TempDir())
	over := lastOver(f.c.now())
	for i := range n {
		kept := &stockDays{read: over.day}
		kept.keep(f.days(code(i)), over)
		if err := s.days.write(code(i), kept); err != nil {
			t.Fatal(err)
		}
	}
	return s, f
}

// blocked makes the file of a stock one that is not read to its end until the
// test lets go, as on a disk or a machine that has much else to do.
func blocked(t *testing.T, s *Store, symbol string) (free func()) {
	t.Helper()
	path := daysPath(s.days.dir, symbol)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(path, 0o600); err != nil {
		t.Skip(err)
	}
	return func() {
		w, err := os.OpenFile(path, os.O_RDWR, 0) // also when nobody reads yet, or who begins just now would wait for good
		_ = os.Remove(path)                       // who comes later finds none
		if err == nil {
			_ = w.Close()
		}
	}
}

// promptly runs fn and fails when it takes long.
func promptly(t *testing.T, what string, fn func()) {
	t.Helper()
	done, began := make(chan struct{}), time.Now()
	go func() { fn(); close(done) }()
	select {
	case <-done:
		t.Logf("%s after %v", what, time.Since(began).Round(time.Millisecond))
	case <-time.After(5 * time.Second):
		t.Errorf("%s: no answer", what)
	}
}

func TestNobodyWaitsForTheFiguresOfAll(t *testing.T) {
	s, f := tableOfDays(t, 200)
	all := Query{Sort: "rsi", Cols: []string{"rsi"}, Limit: LimitMost}
	before := s.Stocks(context.Background(), all)
	if n := len(before.Rows); n != 200 || before.Rows[n-1].Tech["rsi"] == 0 {
		t.Fatalf("%d rows, the last %+v", n, before.Rows[n-1].Tech)
	}
	f.c.add(openAge)
	s.lookAndWait() // new quotes: all figures are old

	free := blocked(t, s, code(150))
	defer free()
	promptly(t, "the whole table", func() {
		out := s.Stocks(context.Background(), all)
		if n := len(out.Rows); n != 200 || out.Rows[n-1].Tech["rsi"] == 0 || out.Technical.Day == "" {
			t.Errorf("%d rows, the last %+v, of %+v", n, out.Rows[n-1].Tech, out.Technical)
		}
	})
	promptly(t, "the largest twenty", func() {
		out := s.Stocks(context.Background(), Query{Cols: []string{"rsi"}, Limit: 20})
		if len(out.Rows) != 20 || out.Rows[19].Tech["rsi"] == 0 {
			t.Errorf("%+v", out)
		}
	})
	promptly(t, "a small chart", func() {
		if _, ok := s.Line(code(1), 63); !ok {
			t.Error("none")
		}
	})
}

func TestFiguresOfLongAgoAreNotShown(t *testing.T) {
	s, f := tableOfDays(t, 200)
	all := Query{Sort: "rsi", Cols: []string{"rsi"}, Limit: LimitMost}
	s.Stocks(context.Background(), all)
	f.c.add(time.Hour)
	s.lookAndWait()

	free := blocked(t, s, code(150))
	defer free()
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	out := s.Stocks(ctx, all)
	if out.Total+out.Unknown != 200 && len(out.Rows) != 200 {
		t.Fatalf("%d rows", len(out.Rows))
	}
	for _, r := range out.Rows {
		if r.Symbol == code(150) && r.Tech["rsi"] != 0 {
			t.Error("figures of an hour ago under a price of now")
		}
	}
}

func TestFiguresAfterAStart(t *testing.T) {
	s, f := tableOfDays(t, 200)
	dir := s.dir
	s.Close()
	s.write()
	s.days.writeState()

	// Nobody has asked yet, and all are there.
	s = open(t, f, dir, f.c)
	s.days.mu.Lock()
	working := s.days.working
	s.days.mu.Unlock()
	if working != nil {
		<-working
	}
	s.days.mu.Lock()
	n := len(s.days.figures)
	s.days.mu.Unlock()
	if n != 200 {
		t.Errorf("%d worked out ahead", n)
	}
	s.Close()

	// One keeps the worker from its end: the first answer comes and tells what it lacks.
	free := blocked(t, s, code(150))
	defer free()
	s.days.mu.Lock()
	clear(s.days.figures)
	s.days.mu.Unlock()
	s = reopened(s)
	began := time.Now()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	out := s.Stocks(ctx, Query{Sort: "rsi", Cols: []string{"rsi"}, Limit: LimitMost})
	if took := time.Since(began); took > figuresFirst+2*time.Second {
		t.Errorf("after %v", took)
	}
	if x := out.Technical; x.Left == 0 || x.Stocks+x.Left != 200 || x.Until == 0 || out.Rows[0].Tech["rsi"] == 0 || out.Unknown != 0 {
		t.Errorf("%+v, %d unknown, first %+v", x, out.Unknown, out.Rows[0].Tech)
	}
}

// reopened is the store with its days once more, as Close ended its work.
func reopened(s *Store) *Store {
	s.ctx, s.stop = context.WithCancel(context.Background())
	return s
}
