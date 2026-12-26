package alerts

import (
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/extras"
	"chartwick/internal/happening"
	"chartwick/internal/indicators"
	"chartwick/internal/outgoing"
	"chartwick/internal/provider"
	"chartwick/internal/safehttp"
)

// A bench is a Manager with a clock and bars the test sets.
type bench struct {
	*Manager
	t       *testing.T
	dir     string
	at      time.Time
	asked   atomic.Int64 // how often the clock was
	clock   sync.RWMutex // for at and the bars, where others look at them while they are set
	bars    []provider.Bar
	of      map[string][]provider.Bar // instead of bars, by interval
	lists   map[string][]string
	scripts *indicators.ScriptStore
	store   *bars.Store
	hooks   *safehttp.Client
	found   func(happening.Watch) happening.Found
	firms   *firms
	room    func([]happening.Watch) []bool
	kept    atomic.Int32                                   // for how many alerts room was kept
	silent  string                                         // the symbol no bars come of
	hold    func(ctx context.Context, symbol string) error // before bars come, if set
	later   atomic.Int64                                   // seconds the clock is past at; may be set while others look at it
	extras  *extras.Folder                                 // nil for none
	late    provider.Lateness                              // of the source the bars come from now
}

// feed is a market whose bars are the bench's.
type feed struct {
	provider.Provider
	b *bench
}

func (f feed) Klines(ctx context.Context, symbol, interval string, end int64, limit int) ([]provider.Bar, error) {
	if symbol == f.b.silent {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	if f.b.hold != nil {
		if err := f.b.hold(ctx, symbol); err != nil {
			return nil, err
		}
	}
	f.b.clock.RLock()
	defer f.b.clock.RUnlock()
	list := f.b.bars
	if own, ok := f.b.of[interval]; ok {
		list = own
	}
	for len(list) > 0 && end > 0 && list[len(list)-1].T > end {
		list = list[:len(list)-1]
	}
	return append([]provider.Bar(nil), list[max(len(list)-limit, 0):]...), nil
}

var testStart = time.Date(2026, 12, 16, 15, 30, 0, 0, time.UTC)

func newBench(t *testing.T) *bench {
	t.Helper()
	b := &bench{t: t, dir: t.TempDir(), at: testStart, lists: map[string][]string{}}
	b.open()
	t.Cleanup(func() { b.Close() })
	return b
}

// setClock sets the clock, which the manager looks at each second by itself.
func (b *bench) setClock(at time.Time) {
	b.clock.Lock()
	defer b.clock.Unlock()
	b.at = at
}

func (b *bench) open() {
	b.t.Helper()
	mapper, err := provider.LoadMapper("")
	if err != nil {
		b.t.Fatal(err)
	}
	now := func() time.Time {
		b.asked.Add(1)
		b.clock.RLock()
		defer b.clock.RUnlock()
		return b.at.Add(time.Duration(b.later.Load()) * time.Second)
	}
	if b.store, err = bars.NewStore(feed{b: b}, bars.Config{Now: now}); err != nil {
		b.t.Fatal(err)
	}
	if b.scripts, err = indicators.OpenScriptStore(b.dir); err != nil {
		b.t.Fatal(err)
	}
	root := filepath.Join("..", "..", "..")
	engine := indicators.NewEngine(b.store, mapper, b.scripts, indicators.Config{
		UpstreamFS: os.DirFS(filepath.Join(root, "upstream", "work", "indicators")), Now: now, Extras: b.extras,
		Late: func(string, string) provider.Lateness { return b.late },
	})
	b.Manager, err = Open(Config{
		DataDir: b.dir, Mapper: mapper, Bars: b.store, Indicators: engine, Now: now, Webhooks: b.webhooks(),
		Watchlist: func(id string) ([]string, bool) { l, ok := b.lists[id]; return l, ok },
		Events: func(_ context.Context, w happening.Watch) happening.Found {
			if b.found == nil {
				return happening.Found{}
			}
			return b.found(w)
		},
		Companies: b.companies(), quiet: true,
		EventRoom: func(list []happening.Watch, keep bool) []bool {
			if keep {
				b.kept.Store(int32(len(list)))
			}
			if b.room == nil {
				return slices.Repeat([]bool{true}, len(list))
			}
			return b.room(list)
		},
	})
	if err != nil {
		b.t.Fatal(err)
	}
}

// reopen is a restart of the server.
func (b *bench) reopen() {
	b.t.Helper()
	b.Close()
	b.open()
}

func (b *bench) create(in UpsertInput) Alert {
	b.t.Helper()
	// The test may go on with its own; the alert is being saved meanwhile.
	in.Conditions = (&Alert{Conditions: in.Conditions}).clone().Conditions
	a, err := b.Create(in)
	if err != nil {
		b.t.Fatalf("create %+v: %v", in, err)
	}
	return a
}

func (b *bench) get(id string) Alert {
	b.t.Helper()
	a, ok := b.Get(id)
	if !ok {
		b.t.Fatalf("no alert %s", id)
	}
	return a
}

func price() Operand { return Operand{Type: SrcPrice} }

func cond(op string, values ...float64) Condition {
	c := Condition{Left: price(), Op: op}
	if len(values) > 0 {
		c.Right = number(values[0])
	}
	if len(values) > 1 {
		c.Right2 = number(values[1])
	}
	return c
}

func on(symbol, tf, trigger string, conds ...Condition) UpsertInput {
	return UpsertInput{Symbol: symbol, TF: tf, Trigger: trigger, Conditions: conds}
}

// flat is n bars of a minute at price, the last one opening at the start.
func flat(n int, price float64) []provider.Bar {
	out := make([]provider.Bar, n)
	for i := range out {
		out[i] = provider.Bar{T: testStart.UnixMilli() - int64(n-1-i)*60_000, O: price, H: price, L: price, C: price, V: 1}
	}
	return out
}

// bar sets the newest bar, or adds the next one.
func (b *bench) bar(minute int, o, h, l, c float64) {
	bar := provider.Bar{T: testStart.UnixMilli() + int64(minute)*60_000, O: o, H: h, L: l, C: c, V: 1}
	b.clock.Lock()
	if n := len(b.bars); n > 0 && b.bars[n-1].T == bar.T {
		b.bars[n-1] = bar
	} else {
		b.bars = append(b.bars, bar)
	}
	if at := time.UnixMilli(bar.T + 1000); b.at.Before(at) {
		b.at = at
	}
	b.clock.Unlock()
	if !b.store.MergeLive("US:SPY", "1m", bar) { // as the hub does
		if _, _, err := b.store.Get(context.Background(), "US:SPY", "1m", 0, bars.DefaultLimit); err != nil {
			b.t.Fatal(err)
		}
	}
}

// judgeBars lets the alerts on US:SPY's minutes see the bars.
func (b *bench) judgeBars() []LogEntry {
	b.t.Helper()
	s, err := provider.ResolveSeries(b.mapper, "US:SPY", "1m", "")
	if err != nil {
		b.t.Fatal(err)
	}
	return b.OnBars(context.Background(), s, 0)
}

// tick is bar at one price, judged.
func (b *bench) tick(minute int, price float64) int {
	b.bar(minute, price, price, price, price)
	return len(b.judgeBars())
}

// webhooks is the test's client, or one that reaches nothing.
func (b *bench) webhooks() *safehttp.Client {
	if b.hooks != nil {
		return b.hooks
	}
	return safehttp.New(outgoing.New(false), safehttp.Config{Dial: func(context.Context, string, string) (net.Conn, error) {
		return nil, errors.New("no network in tests")
	}, Resolver: oneAddress{}})
}

// change has the bar of a minute as it is in bars now, after a later one.
func (b *bench) change(minute int) {
	b.t.Helper()
	at := testStart.UnixMilli() + int64(minute)*60_000
	for _, bar := range b.bars {
		if bar.T == at && !b.store.MergeLive("US:SPY", "1m", bar) {
			b.t.Fatal("the store did not take it")
		}
	}
}
