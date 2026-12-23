package indicators

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"candle/pine"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// stuck is a market that answers for BTCUSDT only, for the others once open.
type stuck struct {
	markets
	open  chan struct{}
	asked chan string
}

func (s *stuck) Klines(ctx context.Context, symbol, interval string, end int64, limit int) ([]provider.Bar, error) {
	if symbol != "BTCUSDT" {
		s.asked <- symbol
		select {
		case <-s.open:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return s.markets.Klines(ctx, symbol, interval, end, limit)
}

// Scripts whose data does not come must not hold up those that need none.
func TestWaitingScriptsLeaveTheirPlace(t *testing.T) {
	now := time.Date(2026, 1, 20, 10, 30, 0, 0, time.UTC)
	const n = DefaultMaxConcurrent
	m := &stuck{markets: markets{factor: map[string]float64{"BTCUSDT": 1}, now: now.UnixMilli()}, open: make(chan struct{}), asked: make(chan string, 100)}
	symbols := []string{"ETHUSDT", "SOLUSDT", "XRPUSDT", "BNBUSDT"}
	for _, s := range symbols {
		m.factor[s] = 2
	}
	clock := func() time.Time { return now }
	store, err := bars.NewStore(m, bars.Config{Now: clock})
	if err != nil {
		t.Fatal(err)
	}
	mapper, _ := provider.LoadMapper("")
	eng := NewEngine(store, mapper, nil, Config{Now: clock})
	run := func(ctx context.Context, body string) error {
		_, serr, err := eng.Run(ctx, RunRequest{Symbol: "BTCUSDT", TF: "1h", Limit: 50, Source: "//@version=6\nindicator(\"x\")\nplot(" + body + ")\n"})
		if serr != nil {
			return serr
		}
		return err
	}
	if err := run(context.Background(), "open"); err != nil { // the chart's bars are there
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	errs := make([]error, n)
	for i := range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs[i] = run(context.Background(), fmt.Sprintf("request.security(\"BINANCE:%s\", \"60\", close)", symbols[i]))
		}()
	}
	for i := range n {
		select {
		case <-m.asked:
		case <-time.After(5 * time.Second):
			t.Fatalf("only %d of %d scripts came to ask", i, n)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := run(ctx, "close"); err != nil {
		t.Errorf("a script that asks for nothing had to wait: %v", err)
	}
	close(m.open)
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Errorf("%s: %v", symbols[i], err)
		}
	}
	if a, b, c := len(eng.places.all), len(eng.places.rest), len(eng.places.away); a+b+c != 0 {
		t.Errorf("places still taken: %d %d %d", a, b, c)
	}
}

func TestAPlaceIsKeptForAlerts(t *testing.T) {
	p := newPlaces(DefaultMaxConcurrent)
	soon := func() context.Context {
		ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
		t.Cleanup(cancel)
		return ctx
	}
	var held []*turn
	for {
		turn, err := p.take(soon())
		if err != nil {
			break
		}
		held = append(held, turn)
	}
	if len(held) != DefaultMaxConcurrent-1 {
		t.Errorf("charts got %d places", len(held))
	}
	turn, err := p.take(ForAlert(soon()))
	if err != nil {
		t.Fatal("no place for an alert")
	}
	for _, turn := range append(held, turn) {
		turn.done()
	}
	if len(p.all)+len(p.rest) != 0 {
		t.Error("places still taken")
	}
}

// A run that ends early, or by a fault of the engine, gives its place back,
// and the next one of the same script is right.
func TestPlaceAfterEarlyEnd(t *testing.T) {
	list := makeOscillatingBars(300, 1_700_000_000_000, 60_000)
	e := newTestEngine(t, list, 20*time.Second)
	e.places = newPlaces(2) // one of them is an alert's
	slow := RunRequest{Symbol: "BINANCE:BTCUSDT", TF: "1m", Source: "//@version=6\nindicator(\"slow\")\nx = 0.0\nfor i = 0 to 1000\n    for k = 0 to 100000\n        x += k\nplot(x)"}
	ctx, cancel := context.WithCancel(t.Context())
	time.AfterFunc(50*time.Millisecond, cancel)
	began := time.Now()
	res, serr, err := e.Run(ctx, slow)
	if res != nil || serr != nil || !errors.Is(err, context.Canceled) || time.Since(began) > 5*time.Second {
		t.Fatalf("%v %+v %v after %s", res, serr, err, time.Since(began))
	}
	turn, err := e.places.take(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	m := runScript(turn, func() *pine.Machine { panic("fault") })
	if serr := toRuntimeError(m.Err, list); serr.Message != "internal error of the script engine" {
		t.Errorf("%+v", serr)
	}
	ctx, cancel = context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	res, serr, err = e.Run(ctx, RunRequest{Symbol: "BINANCE:BTCUSDT", TF: "1m", Source: "//@version=6\nindicator(\"c\")\nplot(close)"})
	if serr != nil || err != nil || res.Plots[0].Values[len(res.Plots[0].Values)-1] != list[len(list)-1].C {
		t.Fatalf("%+v %v", serr, err)
	}
	if len(e.places.all) != 0 || len(e.places.rest) != 0 {
		t.Error("a place is still taken")
	}
}
