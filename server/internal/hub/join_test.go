package hub

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

// quiet is a market in which nothing has happened since its last bar.
type quiet struct{ repeating }

func (q *quiet) Stream(ctx context.Context, _, _ string, fn func(provider.Bar, bool, int64)) error {
	fn(q.bars[0], false, q.bars[0].T)
	<-ctx.Done()
	return ctx.Err()
}

func barOf(t *testing.T, conn *websocket.Conn) BarMsg {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		_, b, err := conn.Read(ctx)
		if err != nil {
			t.Fatal("no bar: ", err)
		}
		var m BarMsg
		if json.Unmarshal(b, &m) == nil && m.Type == "bar" {
			return m
		}
	}
}

// A page may have read its bars before the last price came, and subscribe
// after it: the next change may be hours away.
func TestAPageThatJoinsAFeedGetsItsNewestBar(t *testing.T) {
	prov := &quiet{repeating{bars: []provider.Bar{day("2026-12-18", 66.6)}}}
	mapper, err := provider.LoadMapper("")
	if err != nil {
		t.Fatal(err)
	}
	store, err := bars.NewStore(prov, bars.Config{})
	if err != nil {
		t.Fatal(err)
	}
	h := New(prov, mapper, store, Config{})
	conns := connect(t, h, "one", "two")
	ask := []byte(`{"type":"sub_chart","chart":"a","symbol":"US:AAPL","tf":"1D"}`)
	var got []BarMsg
	for _, conn := range conns { // the second when the first has its bar
		if err := conn.Write(context.Background(), websocket.MessageText, ask); err != nil {
			t.Fatal(err)
		}
		got = append(got, barOf(t, conn))
	}
	if got[0].C != 66.6 || got[1] != got[0] {
		t.Errorf("got %+v", got)
	}
}

// late is a market whose stream gave one bar long ago; asked, it has others.
type late struct {
	provider.Provider
	streamed provider.Bar
	asked    []provider.Bar
	open     bool // the stream goes on without a word instead of ending
	ended    chan struct{}
	once     sync.Once
}

func (m *late) Stream(ctx context.Context, _, _ string, fn func(provider.Bar, bool, int64)) error {
	first := false
	m.once.Do(func() { first = true })
	if first {
		fn(m.streamed, false, m.streamed.T)
		if !m.open {
			return errors.New("the stream broke")
		}
	} else { // it is asked again after the break has been noted
		close(m.ended)
	}
	<-ctx.Done()
	return ctx.Err()
}

func (m *late) Watch(ctx context.Context, _ []string, _ func(provider.Ticker)) error {
	<-ctx.Done()
	return ctx.Err()
}

func (m *late) Klines(context.Context, string, string, int64, int) ([]provider.Bar, error) {
	return m.asked, nil
}

// After a break the store has newer bars from asking than the stream gave
// last: the page has read those, and would go back to the old price.
func TestAPageThatJoinsAFeedGetsNoOlderBarThanTheServerHas(t *testing.T) {
	old := day("2026-12-18", 66.6)
	with := func(c, v float64) provider.Bar {
		b := old
		b.C, b.V = c, v
		return b
	}
	for name, c := range map[string]struct {
		last  provider.Bar
		asked []provider.Bar
		open  bool
		want  bool
	}{
		"the same day, more traded":       {with(66.6, 2), []provider.Bar{with(70, 900)}, false, false},
		"a market without a volume":       {with(66.6, 0), []provider.Bar{with(70, 0)}, false, false},
		"later bars":                      {with(66.6, 2), []provider.Bar{with(66.6, 2), day("2026-12-21", 70)}, false, false},
		"a stream that is open, but late": {with(66.6, 2), []provider.Bar{with(70, 900)}, true, false},
		"nothing came since":              {with(66.6, 2), []provider.Bar{with(66.6, 2)}, false, true},
	} {
		t.Run(name, func(t *testing.T) {
			prov := &late{streamed: c.last, asked: c.asked, open: c.open, ended: make(chan struct{})}
			mapper, err := provider.LoadMapper("")
			if err != nil {
				t.Fatal(err)
			}
			store, err := bars.NewStore(prov, bars.Config{})
			if err != nil {
				t.Fatal(err)
			}
			h := New(prov, mapper, store, Config{ReconnectBase: time.Millisecond})
			conns := connect(t, h, "one", "two")
			say := func(conn *websocket.Conn, text string) {
				if err := conn.Write(context.Background(), websocket.MessageText, []byte(text)); err != nil {
					t.Fatal(err)
				}
			}
			const ask = `{"type":"sub_chart","chart":"a","symbol":"US:AAPL","tf":"1D"}`
			say(conns[0], ask)
			barOf(t, conns[0])
			if !c.open {
				<-prov.ended
			}
			if _, _, err := store.Get(context.Background(), "US:AAPL", "1d", 0, 10); err != nil {
				t.Fatal(err)
			}
			if _, known := store.Newest("US:AAPL", "1d"); !known {
				t.Fatal("the store has nothing under this name")
			}
			say(conns[1], ask)
			say(conns[1], `{"type":"ping"}`)
			got := false
			for {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				_, b, err := conns[1].Read(ctx)
				cancel()
				if err != nil {
					t.Fatal(err)
				}
				var m BarMsg
				if err := json.Unmarshal(b, &m); err != nil {
					t.Fatal(err)
				}
				if m.Type == "pong" {
					break
				}
				got = got || m.Type == "bar"
			}
			if got != c.want {
				t.Errorf("a bar was sent: %v", got)
			}
		})
	}
}
