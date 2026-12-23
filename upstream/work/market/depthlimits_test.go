package market

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestDepthOfNoExchange(t *testing.T) {
	for _, sym := range []string{"Biquote:XAUUSD", "OANDA:EURUSD", "FOO:BAR"} {
		if name, ok := DepthExchange(sym); ok {
			t.Errorf("%s is asked for at %s", sym, name)
		}
	}
}

func TestBooksThatAreNone(t *testing.T) {
	parsers := map[string]func([]byte) error{
		`{"event":"data","data":{"bids":%s,"asks":[]}}`: func(b []byte) error { _, err := parseBitstampBook(b); return err },
		`{"lastUpdateId":1,"bids":%s,"asks":[]}`:        func(b []byte) error { _, err := parseBookSnapshot(b, false); return err },
		`{"e":"depthUpdate","b":%s,"a":[]}`:             func(b []byte) error { _, err := parseDepthDiff(b); return err },
		`{"asks":[],"bids":%s}`:                         func(b []byte) error { _, err := parseMexcDepth(b); return err },
	}
	for form, parse := range parsers {
		if err := parse(fmt.Appendf(nil, form, `[["1.5","2"],["1","0"]]`)); err != nil {
			t.Errorf("%s: %v", form, err)
		}
		for _, l := range []string{`["NaN","1"]`, `["Inf","1"]`, `["1","Inf"]`, `["1","NaN"]`, `["-1","1"]`} {
			if parse(fmt.Appendf(nil, form, "["+l+"]")) == nil {
				t.Errorf("%s took %s", form, l)
			}
		}
	}
	// Decoded it would take ten times its length.
	long := `[` + strings.Repeat(`[],`, maxDepthMessage/3) + `[]]`
	if _, err := parseBookSnapshot([]byte(`{"bids":`+long+`}`), false); !errors.Is(err, errDepthSize) {
		t.Error(err)
	}
	if _, err := parseMexcDepth([]byte(`{"bids":` + long + `}`)); !errors.Is(err, errDepthSize) {
		t.Error(err)
	}
	if _, err := parseHyperliquidBook([]byte(`{"levels":[` + long + `]}`)); !errors.Is(err, errDepthSize) {
		t.Error(err)
	}
	if err := small(func([]byte) error { return nil })([]byte(long)); !errors.Is(err, errDepthSize) {
		t.Error(err)
	}
}

// binanceOf follows a stream that sends what next gives, one after the other.
func binanceOf(t *testing.T, next func(i int) string, snapshot func() *Book) (*depthKeeper, error) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer c.CloseNow()
		for i := 0; c.Write(r.Context(), websocket.MessageText, []byte(next(i))) == nil; i++ {
			time.Sleep(time.Millisecond)
		}
	}))
	defer srv.Close()
	ctx, stop := context.WithTimeout(context.Background(), 20*time.Second)
	defer stop()
	k := &depthKeeper{}
	return k, k.binance(ctx, srv.Client(), "ws"+strings.TrimPrefix(srv.URL, "http"), func(context.Context) (*Book, error) { return snapshot(), nil })
}

func diffOf(i, from, n int) string {
	rows := make([]string, n)
	for j := range rows {
		rows[j] = fmt.Sprintf(`["%d","1"]`, from+j)
	}
	return fmt.Sprintf(`{"e":"depthUpdate","U":%d,"u":%d,"b":[%s],"a":[]}`, i+1, i+1, strings.Join(rows, ","))
}

// What lies beyond the snapshot is dropped when it has become much, and a book
// without an end is none.
func TestABookHasAnEnd(t *testing.T) {
	const each = 3000
	of := func(low float64) func() *Book {
		return func() *Book {
			return &Book{Bids: map[float64]float64{5e6: 1}, Asks: map[float64]float64{6e6: 1}, Low: low, High: 9e6}
		}
	}
	if _, err := binanceOf(t, func(i int) string { return diffOf(i, 1+i*each, each) }, of(0)); !errors.Is(err, errDepthSize) {
		t.Error(err)
	}
	b := of(4e6)()
	for i := range 40 {
		d, err := parseDepthDiff([]byte(diffOf(i, 1+i*each, each)))
		if err != nil || b.Apply(d) != nil {
			t.Fatal(err)
		}
		if !b.trim() || len(b.Bids) > maxDepthLevels {
			t.Fatal(len(b.Bids))
		}
	}
	if b.Bids[5e6] != 1 {
		t.Error("the book itself went too")
	}
}

// A page must not take a book for that of now when its changes do not fit.
func TestABookThatNeverFits(t *testing.T) {
	before := bookLost
	bookLost = 300 * time.Millisecond
	defer func() { bookLost = before }()
	_, err := binanceOf(t, func(i int) string { return diffOf(2*i, 1, 1) }, func() *Book { return &Book{Bids: map[float64]float64{}, Asks: map[float64]float64{}, ID: -5} })
	if !errors.Is(err, ErrBookGap) {
		t.Error(err)
	}
}

// In a quiet market a change may come once a minute: that is no gap.
func TestABookOfAQuietMarket(t *testing.T) {
	before := bookLost
	bookLost = time.Nanosecond
	defer func() { bookLost = before }()
	k, err := binanceOf(t, func(i int) string {
		if i == 100 {
			return "end"
		}
		return diffOf(i, 1, 1)
	}, func() *Book { return &Book{Bids: map[float64]float64{}, Asks: map[float64]float64{}} })
	if errors.Is(err, ErrBookGap) || k.book == nil {
		t.Errorf("%v, book %v", err, k.book)
	}
}

func TestChangesThatWaitHaveAnEnd(t *testing.T) {
	never := make(chan *Book)
	defer close(never)
	_, err := binanceOf(t, func(i int) string { return diffOf(i, 1, 20_000) }, func() *Book { return <-never })
	if !errors.Is(err, errDepthSize) {
		t.Error(err)
	}
}

func TestChangesOfAStreamHaveAnEnd(t *testing.T) {
	rows := make([][2]string, maxDepthLevels+1)
	for i := range rows {
		rows[i] = [2]string{fmt.Sprint(i + 1), "1"}
	}
	b := &DepthBook{Bids: map[float64]float64{}, Asks: map[float64]float64{}}
	if err := b.change(rows[:100], nil, bybitDepth); err != nil {
		t.Error(err)
	}
	if err := b.change(nil, rows, bybitDepth); !errors.Is(err, errDepthSize) {
		t.Error(err)
	}
}
