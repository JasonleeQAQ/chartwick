package bars_test

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// slowSource takes a while for an answer and notes how many ask at once.
type slowSource struct {
	fakeProvider
	take time.Duration

	seen           sync.Mutex
	now, most      int
	started, ended []time.Time
}

func (f *slowSource) Klines(ctx context.Context, symbol, interval string, end int64, limit int) ([]provider.Bar, error) {
	f.seen.Lock()
	f.now++
	f.most = max(f.most, f.now)
	f.started = append(f.started, time.Now())
	f.seen.Unlock()
	defer func() {
		f.seen.Lock()
		f.now--
		f.ended = append(f.ended, time.Now())
		f.seen.Unlock()
	}()
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(f.take):
	}
	return makeBars(1_700_000_000, 86400, limit), nil
}

func briefStore(t *testing.T, take time.Duration) (*bars.Store, *slowSource) {
	src := &slowSource{take: take}
	st, err := bars.NewStore(src, bars.Config{Dir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	return st, src
}

// Three pages with a list each ask as slowly as one.
func TestBriefTurnsForAllPages(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		st, src := briefStore(t, 100*time.Millisecond)
		began := time.Now()
		var wg sync.WaitGroup
		for page := range 3 {
			wg.Go(func() {
				for i := 0; i < 30; {
					_, err := st.Brief(t.Context(), fmt.Sprintf("TSE:%d", 1000+100*page+i), "1d", 63)
					var later *bars.LaterError
					switch {
					case errors.As(err, &later):
						if later.After <= 0 || later.After > time.Minute {
							t.Errorf("later: %s", later.After)
						}
						time.Sleep(later.After)
					case err != nil:
						t.Error(err)
						return
					default:
						i++
					}
				}
			})
		}
		wg.Wait()
		if src.most != 1 || len(src.started) != 90 {
			t.Fatalf("%d at once, %d in all", src.most, len(src.started))
		}
		for i, at := range src.started {
			if i > 0 && at.Sub(src.ended[i-1]) < 300*time.Millisecond {
				t.Fatalf("question %d came %s after the answer before", i, at.Sub(src.ended[i-1]))
			}
			if i >= 40 && at.Sub(src.started[i-40]) < time.Minute {
				t.Fatalf("41 questions in %s", at.Sub(src.started[i-40]))
			}
		}
		if took := time.Since(began); took > 3*time.Minute {
			t.Fatalf("90 took %s", took)
		}
	})
}

func TestBriefLater(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		st, src := briefStore(t, 10*time.Second)
		if _, _, err := st.Get(t.Context(), "US:OWN", "1d", 0, 500); err != nil {
			t.Fatal(err)
		}
		done := make(chan error)
		go func() { _, err := st.Brief(t.Context(), "TSE:1", "1d", 63); done <- err }()
		synctest.Wait()

		// What is kept needs no turn, and neither does a chart.
		began := time.Now()
		if r, err := st.Brief(t.Context(), "US:OWN", "1d", 63); err != nil || len(r.Bars) != 63 || time.Since(began) != 0 {
			t.Fatalf("%d bars after %s, err=%v", len(r.Bars), time.Since(began), err)
		}
		var later *bars.LaterError
		if _, err := st.Brief(t.Context(), "TSE:2", "1d", 63); !errors.As(err, &later) || time.Since(began) != time.Second {
			t.Fatalf("after %s: %v", time.Since(began), err)
		}
		if _, _, err := st.Get(t.Context(), "TSE:2", "1d", 0, 500); err != nil || time.Since(began) != 11*time.Second {
			t.Fatalf("the chart waited %s, err=%v", time.Since(began), err)
		}
		if err := <-done; err != nil {
			t.Fatal(err)
		}

		// One that nobody waits for any more leaves its turn.
		ctx, cancel := context.WithCancel(t.Context())
		go func() { _, err := st.Brief(ctx, "TSE:3", "1d", 63); done <- err }()
		time.Sleep(time.Second)
		cancel()
		if err := <-done; !errors.Is(err, context.Canceled) {
			t.Fatal(err)
		}
		if _, err := st.Brief(t.Context(), "TSE:4", "1d", 63); err != nil {
			t.Fatal(err)
		}
		if src.most != 2 { // a chart beside a small one
			t.Fatalf("%d at once", src.most)
		}
	})
}
