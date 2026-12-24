package portfolio

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

// source answers after a while, and counts.
type source struct {
	mu    sync.Mutex
	takes time.Duration
	fails bool
	open  bool
	asked map[string]int
	ended int // questions that were given up
	most  int // at once
	now   int
}

func (s *source) loader() *loader {
	s.asked = map[string]int{}
	return newLoader(Source{
		Closes: func(ctx context.Context, symbol string, _ bool) (Closes, error) {
			s.mu.Lock()
			s.asked[symbol]++
			s.now++
			s.most = max(s.most, s.now)
			takes, fails := s.takes, s.fails
			s.mu.Unlock()
			defer func() { s.mu.Lock(); s.now--; s.mu.Unlock() }()
			select {
			case <-time.After(takes):
			case <-ctx.Done():
				s.mu.Lock()
				s.ended++
				s.mu.Unlock()
				return Closes{}, ctx.Err()
			}
			if fails {
				return Closes{}, errors.New("refused")
			}
			return Closes{Days: []int{20000}, Price: []float64{5}}, nil
		},
		Events: func(context.Context, string) Events { return Events{} },
		Traded: func(string, time.Time, time.Time) bool { return s.open },
	})
}

func (s *source) total() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, k := range s.asked {
		n += k
	}
	return n
}

func some(from, n int) []want {
	out := []want{}
	for i := range n {
		out = append(out, want{"closes", fmt.Sprintf("S%d", from+i)})
	}
	return out
}

func within(t *testing.T, d time.Duration) context.Context {
	ctx, cancel := context.WithTimeout(context.Background(), d)
	t.Cleanup(cancel)
	return ctx
}

// Who pages through many portfolios leaves no hours of questions behind.
func TestWhatNobodyWaitsForIsNotAsked(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := &source{takes: 60 * time.Second}
		l := s.loader()
		for i := range 20 {
			ctx, cancel := context.WithCancel(context.Background())
			go func() { time.Sleep(100 * time.Millisecond); cancel() }()
			if got := l.need(ctx, some(i*200, 200), 20000); len(got) != 0 {
				t.Fatalf("%d were there", len(got))
			}
			l.mu.Lock()
			if len(l.queue) != 0 {
				t.Errorf("%d are left in the queue", len(l.queue))
			}
			l.mu.Unlock()
		}
		time.Sleep(time.Minute)
		total := s.total()
		s.mu.Lock()
		if total > 6 || s.ended != total || s.most > atOnce {
			t.Errorf("%d were asked, %d given up, %d at once", total, s.ended, s.most)
		}
		s.mu.Unlock()
		l.mu.Lock()
		if len(l.got) != 0 || l.busy != 0 {
			t.Errorf("%d are kept, %d at work", len(l.got), l.busy)
		}
		l.mu.Unlock()
		l.close()
	})
}

// The page asks again a moment after each answer: a slow source gets there.
func TestSlowSourceIsNotGivenUp(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := &source{takes: 12 * time.Second}
		l := s.loader()
		list, n := some(0, 6), 0
		for range 6 {
			if n = len(l.need(within(t, 8*time.Second), list, 20000)); n == 6 {
				break
			}
			time.Sleep(2500 * time.Millisecond)
		}
		if n != 6 || s.total() != 6 {
			t.Errorf("%d are there after %d questions", n, s.total())
		}
		l.close()
	})
}

func TestQueueHasALimit(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := &source{takes: 60 * time.Second}
		l := s.loader()
		for i := range 10 {
			go l.need(within(t, 8*time.Second), some(i*200, 200), 20000)
		}
		synctest.Wait()
		if len(l.queue) > mostQueued {
			t.Errorf("%d wait", len(l.queue))
		}
		l.close() // which waits for nobody
		if s.now != 0 || l.busy != 0 {
			t.Error("still at work after the end")
		}
		if got := l.need(within(t, time.Second), some(0, 5), 20000); len(got) != 0 || l.busy != 0 {
			t.Error("begins again after the end")
		}
	})
}

func TestClosedMarketsAreNotAskedAgain(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := &source{open: true}
		l := s.loader()
		ask := func(n int) int {
			before := s.total()
			if got := l.need(context.Background(), some(0, n), 20000); len(got) != n {
				t.Fatalf("%d of %d", len(got), n)
			}
			return s.total() - before
		}
		if n := ask(5); n != 5 {
			t.Errorf("at first %d", n)
		}
		time.Sleep(time.Minute)
		if n := ask(5); n != 5 {
			t.Errorf("while it is open %d", n)
		}
		s.open = false
		for range 60 {
			time.Sleep(time.Minute)
			if n := ask(5); n != 0 {
				t.Fatalf("while it is shut %d", n)
			}
		}
		s.open = true
		ask(200)
		time.Sleep(time.Minute)
		if n := ask(200); n != 0 {
			t.Errorf("of many, %d after a minute", n)
		}
		time.Sleep(6 * time.Minute)
		if n := ask(200); n != 200 {
			t.Errorf("of many, %d after seven minutes", n)
		}
		l.close()
	})
}

func TestFailureKeepsWhatWasThere(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := &source{open: true}
		l := s.loader()
		w := some(0, 1)
		l.need(context.Background(), w, 20000)
		s.fails = true
		for range 3 {
			time.Sleep(6 * time.Minute)
			if got := l.need(context.Background(), w, 20000)[w[0]]; got.entry == nil || got.closes.Price[0] != 5 || !got.failed {
				t.Errorf("%+v", got)
			}
		}
		s.fails = false
		time.Sleep(6 * time.Minute)
		if got := l.need(context.Background(), w, 20000)[w[0]]; got.entry == nil || got.failed || got.prev != nil {
			t.Errorf("%+v", got)
		}
		l.close()
	})
}
