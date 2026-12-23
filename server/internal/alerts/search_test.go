package alerts

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

// A search of 400 words made a price wait for 14.8 s.
func TestASearchDoesNotHoldUpThePrices(t *testing.T) {
	b := newBench(t)
	b.mu.Lock()
	for i := range MaxLogEntries {
		b.log = append(b.log, LogEntry{ID: fmt.Sprint(i), Symbol: "US:SPY", Message: strings.Repeat("Some words of an alert ", 350) + fmt.Sprintf("no%d.", i)})
	}
	b.mu.Unlock()
	many := strings.Repeat("alert ", 400)
	if err := CheckSearch(many); !errors.Is(err, ErrInvalidAlert) {
		t.Errorf("400 words: %v", err)
	}
	if err := CheckSearch(strings.Repeat("é", maxSearch+1)); err == nil {
		t.Error("a long word is looked for")
	}
	if err := CheckSearch(" spy crossed 500 "); err != nil {
		t.Error(err)
	}
	done := make(chan int)
	go func() {
		_, n := b.Search(LogQuery{Text: many})
		done <- n
	}()
	worst := time.Duration(0)
	for {
		start := time.Now()
		b.mu.Lock()
		b.mu.Unlock() //nolint:staticcheck // only how long it takes
		worst = max(worst, time.Since(start))
		select {
		case n := <-done:
			if n != MaxLogEntries || worst > 100*time.Millisecond {
				t.Errorf("%d found, a price waited %v", n, worst)
			}
			if got, n := b.Search(LogQuery{Text: "WORDS no17.", Limit: 5}); n != 1 || got[0].ID != "17" {
				t.Errorf("%d found", n)
			}
			if n, err := b.DeleteLog(nil, LogQuery{Text: "no17. some"}); n != 1 || err != nil {
				t.Errorf("%d deleted, %v", n, err)
			}
			if got, n := b.Search(LogQuery{Limit: 2, Offset: MaxLogEntries - 2}); n != MaxLogEntries-1 || len(got) != 1 {
				t.Errorf("%d of %d", len(got), n)
			}
			return
		case <-time.After(time.Millisecond):
		}
	}
}
