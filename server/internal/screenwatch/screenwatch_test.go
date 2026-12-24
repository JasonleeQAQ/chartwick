package screenwatch

import (
	"context"
	"errors"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"candle/market"

	"chartwick/internal/happening"
	"chartwick/internal/markets"
)

type bench struct {
	t      *testing.T
	w      *Watcher
	now    time.Time
	doc    string
	reply  markets.Reply
	err    error
	path   string
	asked  url.Values
	market string
}

func open(t *testing.T) *bench {
	b := &bench{t: t, now: time.Unix(1_790_000_000, 0), path: filepath.Join(t.TempDir(), "screens.json"), doc: `{"name":"Cheap","market":"hk","ask":"f=pe::12&sort=pe&then=cap:asc&cols=rsi"}`}
	b.start()
	return b
}

func (b *bench) start() {
	b.w = Open(Config{Path: b.path, Now: func() time.Time { return b.now }, Screen: func(id string) ([]byte, bool) { return []byte(b.doc), b.doc != "" && id == "s-1" }})
	b.w.Bind(func(_ context.Context, market string, ask url.Values) (markets.Reply, error) {
		b.market, b.asked = market, ask
		return b.reply, b.err
	})
	b.t.Cleanup(b.w.Close)
}

// rowsOf is a table of A to Z but the unsure, with the symbols in the screen.
func rowsOf(symbols string, unsure ...string) markets.Reply {
	r := markets.Reply{State: "ok", Count: 26, Unsure: unsure}
	for c := 'A'; c <= 'Z'; c++ {
		if s := "US:" + string(c); !slices.Contains(unsure, s) && !strings.Contains(symbols, string(c)) {
			r.Out = append(r.Out, s)
		}
	}
	for _, s := range strings.Fields(symbols) {
		r.Rows = append(r.Rows, markets.Row{Symbol: "US:" + s})
	}
	r.Total = len(r.Rows)
	return r
}

// look is what an alert is told once the screen was looked at again.
func (b *bench) look(kind string) string {
	b.now = b.now.Add(Every)
	ask := happening.Watch{Event: happening.Event{Kind: kind, Flow: "s-1"}}
	b.w.Happened(context.Background(), ask)
	b.w.wg.Wait()
	got := b.w.Happened(context.Background(), ask)
	if got.Problem != nil {
		return got.Problem.Code
	}
	var out []string
	for _, h := range got.List {
		out = append(out, h.Text)
	}
	return strings.Join(out, ", ")
}

func (b *bench) want(kind, want string) {
	b.t.Helper()
	if got := b.look(kind); got != want {
		b.t.Errorf("%s: %q, want %q", kind, got, want)
	}
}

func TestComesAndGoes(t *testing.T) {
	b := open(t)
	b.reply = rowsOf("A B")
	b.want(happening.Enters, "") // what is there at first is no news
	if b.market != "hk" || b.asked.Get("f") != "pe::12" || b.asked.Get("sort") != "symbol" || b.asked.Has("then") || b.asked.Get("limit") != "2000" {
		t.Error(b.market, b.asked)
	}
	b.reply = rowsOf("B C")
	b.want(happening.Enters, "C is now in Cheap")
	b.want(happening.Leaves, "A is no longer in Cheap")

	// Over a restart it goes on where it was.
	b.w.Close()
	b.start()
	b.reply = rowsOf("B C D")
	b.want(happening.Enters, "C is now in Cheap, D is now in Cheap")

	// One without a value has not left, and is not new when it has one again.
	b.reply = rowsOf("C D", "US:B", "US:F")
	b.want(happening.Leaves, "A is no longer in Cheap")
	b.reply = rowsOf("B C D")
	b.want(happening.Enters, "C is now in Cheap, D is now in Cheap")

	// Nor has one that is not in the table now, and it comes back as no news.
	whole := b.reply
	b.reply.Rows, b.reply.Out = b.reply.Rows[1:], b.reply.Out[1:]
	b.reply.Total--
	b.want(happening.Leaves, "A is no longer in Cheap")
	b.reply = whole
	b.want(happening.Enters, "C is now in Cheap, D is now in Cheap")

	// Other conditions begin anew.
	b.doc = strings.Replace(b.doc, "12", "30", 1)
	b.reply = rowsOf("B C D X Y Z")
	b.want(happening.Enters, "")

	b.now = b.now.Add(tellFor)
	b.want(happening.Enters, "")
}

func TestProblems(t *testing.T) {
	b := open(t)
	b.reply = rowsOf("A")
	b.want(happening.Enters, "")
	b.reply = markets.Reply{State: "reading"}
	b.want(happening.Leaves, "") // an empty table has not lost anybody
	b.now = b.now.Add(silent)
	b.want(happening.Leaves, happening.NoAnswer)
	b.reply = rowsOf("B") // of prices from before the silence nothing is told
	b.reply.Stale = true
	b.want(happening.Leaves, happening.NoAnswer)
	b.reply = rowsOf("A")
	b.want(happening.Leaves, "")
	b.reply.Total = 3000
	b.want(happening.Enters, happening.WideScreen)
	b.err = ErrList
	b.want(happening.Enters, happening.NoList)
	b.err = errors.New("unknown column")
	b.want(happening.Enters, happening.OldScreen)
	b.err, b.doc = nil, `{"name":"Cheap","screen":{}}`
	b.want(happening.Enters, happening.OldScreen)
	b.doc = ""
	b.want(happening.Enters, happening.NoScreen)
}

func TestRooms(t *testing.T) {
	list := []happening.Watch{{Event: happening.Event{Kind: happening.Story}}}
	for i := range Most + 1 {
		list = append(list, happening.Watch{Event: happening.Event{Kind: happening.Enters, Flow: string(rune('a' + i))}})
	}
	list = append(list, happening.Watch{Event: happening.Event{Kind: happening.Leaves, Flow: "a"}})
	fits := Rooms(func(rest []happening.Watch, _ bool) []bool { return make([]bool, len(rest)) })(list, true)
	if fits[0] || !fits[1] || !fits[Most] || fits[Most+1] || !fits[Most+2] {
		t.Error(fits)
	}
}

// Twenty screens with averages of their own would push each other's out of what
// the tables keep.
func TestOneAfterTheOther(t *testing.T) {
	var at, most atomic.Int32
	w := Open(Config{Path: filepath.Join(t.TempDir(), "screens.json"), Screen: func(string) ([]byte, bool) { return []byte(`{"name":"x","market":"us","ask":"f=pe::12"}`), true }})
	t.Cleanup(w.Close)
	w.Bind(func(context.Context, string, url.Values) (markets.Reply, error) {
		n := at.Add(1)
		defer at.Add(-1)
		most.Store(max(most.Load(), n))
		time.Sleep(5 * time.Millisecond)
		return rowsOf("A"), nil
	})
	for i := range Most {
		w.Happened(context.Background(), happening.Watch{Event: happening.Event{Kind: happening.Enters, Flow: string(rune('a' + i))}})
	}
	w.wg.Wait()
	if len(w.screens) != Most || most.Load() != 1 {
		t.Errorf("%d screens, %d at once", len(w.screens), most.Load())
	}
	for id, h := range w.screens {
		if h.At == 0 {
			t.Errorf("%s was not looked at", id)
		}
	}
}

func TestWithoutAverages(t *testing.T) {
	b := open(t)
	b.reply = rowsOf("A")
	b.reply.Technical = &markets.Technical{Left: 20}
	b.want(happening.Enters, "")
	b.want(happening.Enters, "")
	b.want(happening.Enters, happening.SlowScreen)
	b.reply.Technical.Left = 3
	b.want(happening.Enters, "")
}

type pairs struct {
	silent string
	pct    float64
}

func (p *pairs) Pairs(_ context.Context, exchange string, perp bool) ([]market.Ticker, error) {
	if exchange == p.silent {
		return nil, errors.New("no answer")
	}
	pre, end := strings.ToUpper(exchange)+":", ""
	if perp {
		end = ".P"
	}
	return []market.Ticker{{Symbol: pre + "AUSDT" + end, Open: 1, Last: 1 + p.pct}, {Symbol: pre + "BUSDT" + end, Open: 1, Last: 1 - p.pct}}, nil
}

// An exchange that falls silent has not lost its pairs, and found none when it
// is back.
func TestASilentExchange(t *testing.T) {
	b, src := open(t), &pairs{pct: 0.1}
	table := markets.OpenPairs(src, func() time.Time { return b.now })
	t.Cleanup(table.Close)
	q := markets.Query{Judged: true, Limit: 2000, Where: []markets.Between{{Column: "pct", Min: 0, Max: 1000}}}
	round := func() markets.Reply {
		var r markets.Reply
		for range 200 { // what List asks for is there at the next question
			table.List(context.Background(), q)
			time.Sleep(time.Millisecond)
			if r = table.List(context.Background(), q); r.State == "ok" && b.now.Unix()-r.AsOf < 60 {
				break
			}
		}
		return r
	}
	b.w.Bind(func(context.Context, string, url.Values) (markets.Reply, error) { return round(), nil })
	b.want(happening.Enters, "")
	n := round().Total
	for i, silent := range []string{"Bybit", "Bybit", "Bybit", "", "", ""} {
		if src.silent = silent; i == 3 {
			b.now = b.now.Add(3 * time.Hour) // the rest after a refusal
		}
		b.want(happening.Leaves, "")
		if got := round(); i == 2 && (got.Total >= n || len(got.Without) != 1) {
			t.Fatalf("%d of %d, without %v", got.Total, n, got.Without)
		}
		b.want(happening.Enters, "")
	}
	if got := round().Total; got != n {
		t.Fatalf("%d of %d are back", got, n)
	}
	src.pct = -0.1 // and what has truly changed is told
	b.now = b.now.Add(Every)
	round()
	if got := b.look(happening.Leaves); strings.Count(got, "is no longer in") != n {
		t.Errorf("%q", got)
	}
}

// What is left out in the first minutes of each day has not been forgotten when
// it is there again; what never had a value is no news with its first one.
func TestValuesThatCome(t *testing.T) {
	b := open(t)
	b.reply = rowsOf("A", "US:N")
	b.want(happening.Enters, "")
	b.reply = rowsOf("A", "US:N", "US:B", "US:C")
	b.want(happening.Enters, "")
	b.w.Close()
	b.start()
	b.want(happening.Enters, "")
	b.reply = rowsOf("A B N")
	b.want(happening.Enters, "B is now in Cheap")
}

func TestSaysOfWhenThePricesAre(t *testing.T) {
	b := open(t)
	b.reply = rowsOf("A")
	b.want(happening.Enters, "")
	b.reply = rowsOf("A B")
	b.reply.PriceAt, b.reply.Late, b.reply.Hours = 1_798_075_641, 20, &markets.Hours{Zone: "Asia/Tokyo"}
	b.want(happening.Enters, "B is now in Cheap (prices of 10:27 Tokyo time, about 20 min late)")
	b.reply.Late, b.reply.Hours = 0, &markets.Hours{Zone: "Asia/Hong_Kong"}
	b.want(happening.Enters, "B is now in Cheap (prices of 09:27 Hong Kong time)")
}
