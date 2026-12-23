package fetch

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

// 500 questions at once shut a host off for as many seconds.
func TestQuestionsGivenUpTakeNoTurns(t *testing.T) {
	turns := NewTurns()
	const pause = 20 * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), 5*pause)
	defer cancel()
	var mu sync.Mutex
	got := map[error]int{}
	var all sync.WaitGroup
	for range 500 {
		all.Go(func() {
			err := turns.Wait(ctx, pause)
			mu.Lock()
			got[err]++
			mu.Unlock()
		})
	}
	all.Wait()
	if got[nil] < 1 || got[nil] > 6 || got[ErrBusy] < 400 || got[context.DeadlineExceeded] < 30 {
		t.Errorf("%v", got)
	}
	start := time.Now()
	if err := turns.Wait(context.Background(), pause); err != nil || time.Since(start) > 10*pause {
		t.Errorf("one that came alone waited %v: %v", time.Since(start), err)
	}
	done, stop := context.WithCancel(context.Background())
	stop()
	if err := turns.Wait(done, pause); !errors.Is(err, context.Canceled) {
		t.Error(err)
	}
}
