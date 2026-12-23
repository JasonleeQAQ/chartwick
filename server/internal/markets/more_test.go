package markets

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"sync"
	"testing"
	"time"

	"candle/market"
)

func TestFundKind(t *testing.T) {
	for name, want := range map[string]string{
		"ProShares UltraShort SmallCap600":            "leveraged",
		"Direxion Technology Bear 3X ETF":             "leveraged",
		"JPMorgan Ultra-Short Income ETF":             "bonds",
		"iShares Ultrashort Duration Bond Active ETF": "bonds",
		"VanEck Gold Miners ETF":                      "equity",
		"SPDR Gold Shares":                            "commodities",
		"Goldman Sachs Physical Gold ETF Shares":      "commodities",
		"Goldman Sachs MarketBeta U.S. Equity ETF":    "equity",
		"Vanguard High Dividend Yield ETF":            "equity",
		"iShares iBonds Dec 2031 Term Corporate ETF":  "bonds",
		"YieldMax RBLX Option Income Strategy ETF":    "options",
		"Aptus April Buffer ETF":                      "options",
		"Fidelity Wise Origin Bitcoin Fund":           "coins",
		"Schwab U.S. TIPS ETF":                        "bonds",
		"United States Oil Fund":                      "commodities",
		"First Trust Natural Gas ETF":                 "commodities",
	} {
		if got := FundKind(name); got != want {
			t.Errorf("%s: %s, want %s", name, got, want)
		}
	}
}

// A refusal of the host that both tables are read from stops both, and is of
// the disk when either starts again.
func TestFundsShareTheRefusal(t *testing.T) {
	src, c, dir := &fakeSource{n: 250}, noon(), t.TempDir()
	stocks := open(t, src, dir, c)
	funds, err := Open(Config{Source: src, Stocks: stocks, Dir: dir, Now: c.now, Pause: -1})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(funds.Close)
	src.failAt = 1
	funds.lookAndWait()
	stocks.lookAndWait()
	if n := src.requests(); n != 1 {
		t.Fatalf("%d requests after a refusal", n)
	}
	if out := stocks.Stocks(context.Background(), Query{Limit: 5}); out.State != "unavailable" || out.Next == 0 {
		t.Errorf("%+v", out)
	}
	if out := funds.Stocks(context.Background(), Query{Limit: 5}); out.State != "unavailable" || out.Next == 0 {
		t.Errorf("%+v", out)
	}
	again := open(t, src, dir, c)
	again.lookAndWait()
	if n := src.requests(); n != 1 {
		t.Errorf("a restart forgets it: %d requests", n)
	}
	c.add(rest + time.Minute)
	funds.lookAndWait()
	out := funds.Stocks(context.Background(), Query{Limit: 5, Sectors: []string{"bonds"}})
	if out.State != "ok" || out.Count != 2 || out.Total != 1 || out.Rows[0].Name != "A Fund" || out.Rows[0].Sector != "bonds" || out.EarningsAt != 0 || src.filed != 1 {
		t.Errorf("%+v, filings read %d times", out, src.filed)
	}
}

// gated lets a batch of quotes through at each step.
type gated struct {
	*fakeSource
	step chan struct{}
}

func (g gated) Quotes(ctx context.Context, symbols []string) ([]market.StockQuote, error) {
	<-g.step
	return g.fakeSource.Quotes(ctx, symbols)
}

// Whoever opens a table while another is read for the first time does not wait
// until the whole of that has been read.
func TestTablesTakeTurns(t *testing.T) {
	src := gated{&fakeSource{n: 2050}, make(chan struct{})}
	c, dir := noon(), t.TempDir()
	stocks := open(t, src, dir, c)
	funds, err := Open(Config{Source: src, Stocks: stocks, Dir: dir, Now: c.now, Pause: -1})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(funds.Close)
	stocks.look()
	src.step <- struct{}{} // the first of the eleven batches of the stocks
	funds.look()
	have := func() bool {
		funds.mu.Lock()
		defer funds.mu.Unlock()
		return len(funds.kept.Quotes) > 0
	}
	for steps := 0; !have(); steps++ {
		if steps == 4 {
			t.Error("the funds wait for all of the stocks")
			break
		}
		src.step <- struct{}{}
		time.Sleep(20 * time.Millisecond)
	}
	close(src.step)
	stocks.wg.Wait()
	funds.wg.Wait()
	if n := src.requests(); n != 12 {
		t.Errorf("%d requests", n)
	}
}

// Only a source that says no is left alone for an hour. When nothing came back
// at all the next look is minutes later.
func TestNoAnswerIsNoRefusal(t *testing.T) {
	c := noon()
	s := open(t, &fakeSource{n: 1}, t.TempDir(), c)
	for i, want := range []time.Duration{retry, 2 * retry, 4 * retry} {
		s.failed(quotesDown, fmt.Errorf("quotes: %w", &url.Error{Op: "Get", URL: "https://source.test", Err: context.DeadlineExceeded}))
		if got := time.UnixMilli(s.kept.Down[quotesDown].Until).Sub(c.now()); got != want {
			t.Errorf("%d: %v, want %v", i, got, want)
		}
	}
	for range 9 {
		s.failed(quotesDown, &url.Error{Err: context.DeadlineExceeded})
	}
	if got := time.UnixMilli(s.kept.Down[quotesDown].Until).Sub(c.now()); got != rest {
		t.Errorf("at the most %v", got)
	}
	s.works(quotesDown)
	s.failed(quotesDown, errors.New("403 Forbidden"))
	if got := time.UnixMilli(s.kept.Down[quotesDown].Until).Sub(c.now()); got != rest {
		t.Errorf("a refusal: %v", got)
	}
}

type fakeCoins struct {
	mu    sync.Mutex
	asked []int
	fail  int // the page that is refused
}

func (f *fakeCoins) Coins(_ context.Context, page int) ([]Coin, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, page)
	if page == f.fail {
		return nil, errors.New("429")
	}
	var out []Coin
	for i := range 10 {
		n := (page-1)*9 + i // the last of a page is the first of the next
		out = append(out, Coin{ID: fmt.Sprint("coin", n), Code: fmt.Sprint("c", n), Name: "Coin", Price: float64(100 + n), Cap: float64(1000 - n), Rank: n + 1, Day: new(float64(n%5) - 2)})
	}
	return out, nil
}

func TestCoins(t *testing.T) {
	src, c, dir := &fakeCoins{fail: 3}, noon(), t.TempDir()
	conf := CoinConfig{Source: src, Dir: dir, Now: c.now, Pause: -1, Pairs: func() []market.Ticker {
		return []market.Ticker{{Symbol: "C1USDT", Last: 5, QuoteVolume: 9e9}, {Symbol: "C2USDT", Last: 101, QuoteVolume: 5}, {Symbol: "C2USDC", Last: 102, QuoteVolume: 7}, {Symbol: "C2USDT.P", Last: 102, QuoteVolume: 1e9}}
	}}
	table := OpenCoins(conf)
	look := func() Reply {
		table.look()
		table.wg.Wait()
		return table.List(context.Background(), Query{Limit: 100})
	}
	out := look()
	if len(src.asked) != 3 || out.State != "unavailable" || out.Next == 0 || len(out.Rows) != 19 {
		t.Fatalf("%v, %s with %d rows", src.asked, out.State, len(out.Rows))
	}
	if out.Rows[1].Symbol != "COIN:coin1" || out.Rows[2].Symbol != "C2USDC" || out.Rows[2].Code != "C2" {
		t.Errorf("pairs: %s %s", out.Rows[1].Symbol, out.Rows[2].Symbol)
	}
	table.Close()
	table = OpenCoins(conf) // a restart does not forget the refusal
	if out = look(); len(src.asked) != 3 || len(out.Rows) != 19 {
		t.Fatalf("%v", src.asked)
	}
	c.add(rest + time.Minute)
	src.fail = 0
	if out = look(); len(src.asked) != 7 || out.State != "ok" || out.Count != 37 {
		t.Errorf("%v, %s with %d", src.asked, out.State, out.Count)
	}
	c.add(coinsAge)
	src.fail = 8 // none
	src.asked = nil
	src.fail = 2
	if out = look(); len(src.asked) != 2 || out.State != "unavailable" || out.Count != 37 {
		t.Errorf("a refusal loses what was read: %d", out.Count)
	}
	table.Close()
}

func TestCoinsOfTheSource(t *testing.T) {
	body, err := os.ReadFile("testdata/coins.json")
	if err != nil {
		t.Fatal(err)
	}
	status := 200
	w := webOn(t, func(rw http.ResponseWriter, r *http.Request) {
		if r.UserAgent() != userAgent {
			t.Errorf("client name %q", r.UserAgent())
		}
		rw.WriteHeader(status)
		_, _ = rw.Write(body)
	})
	w.coins = w.sec
	got, err := w.Coins(context.Background(), 1)
	if err != nil || len(got) != 4 {
		t.Fatalf("%d %v", len(got), err)
	}
	kinds := map[string]string{}
	for _, x := range got {
		kinds[x.ID] = coinKind(x)
	}
	r := coinRow(got[0], "")
	if r.Code != "BTC" || *r.Price != 50000 || *r.Pct != 1.25 || *r.Hour != 0.25 || *r.FromTop != -50 || r.At == 0 || *r.MaxSupply != 21e6 {
		t.Errorf("%+v %+v", r, r.CoinNumbers)
	}
	if kinds["bitcoin"] != "coin" || kinds["tether"] != "stable" || kinds["usd-coin"] != "stable" {
		t.Errorf("%v", kinds)
	}
	status = 429
	if _, err := w.Coins(context.Background(), 1); err == nil {
		t.Error("a refusal is no answer")
	}
}

func TestLists(t *testing.T) {
	v := func(x float64) *float64 { return &x }
	rows := []Row{
		{Symbol: "US:A", Sector: "tech", Pct: v(10), Cap: v(110), PE: v(10), FromHigh: v(0)},
		{Symbol: "US:B", Sector: "tech", Pct: v(-50), Cap: v(50), Turnover: v(7)},
		{Symbol: "US:C", Pct: v(0), Cap: v(5), FromLow: v(0.2)},
		{Symbol: "US:D", Sector: "tech"},
	}
	out := lists(stockTops, rows, 1, false)
	if b := out.Breadth; b != (Breadth{Up: 1, Down: 1, Same: 1, High: 1, Low: 1}) {
		t.Errorf("%+v", b)
	}
	tech := out.Groups[0]
	if tech.ID != "tech" || tech.Count != 3 || tech.Cap != 160 || *tech.Pct != -20 || *tech.PE != 10 || tech.Best != "A" || tech.Worst != "B" || out.Groups[1].ID != "other" {
		t.Errorf("%+v", out.Groups)
	}
	if out.Tops[0].Rows[0].Symbol != "US:A" || out.Tops[1].Rows[0].Symbol != "US:B" || len(out.Tops[3].Rows) != 0 {
		t.Errorf("%+v", out.Tops)
	}
}

func TestYieldOfGroup(t *testing.T) {
	v := func(x float64) *float64 { return &x }
	pays := func(symbol string, worth, sum float64) Row {
		return Row{Symbol: symbol, Sector: "tech", Cap: v(worth), Price: v(100), sheet: &sheet{Dividends: true}, paid: sum, pays: true}
	}
	unknown := Row{Symbol: "US:C", Sector: "tech", Cap: v(300), Price: v(100)}
	of := func(rows ...Row) *float64 { return lists(stockTops, rows, 1, false).Groups[0].Yield }
	// One that pays nothing counts, one nothing is known of does not.
	if y := of(pays("US:A", 300, 4), pays("US:B", 100, 0), unknown); y == nil || *y != 3 {
		t.Errorf("%v", y)
	}
	if y := of(pays("US:A", 200, 4), unknown); y != nil {
		t.Errorf("%v of less than half", *y)
	}
}

// The numbers of 22 December 2026: FB and TRIO have the shares of companies
// that had the code before, GLD has none at all.
func TestFundSize(t *testing.T) {
	quote := func(symbol string, price, traded, size float64) Quote {
		return Quote{StockQuote: market.StockQuote{Symbol: symbol, Price: price, AvgVolume: traded, Cap: size}}
	}
	s := &Store{twin: &Store{}}
	for _, c := range []struct {
		q    Quote
		size float64
		from string
	}{
		{quote("US:SPY", 728.57, 62202598, 751575243292), 751575243292, ""},
		{quote("US:SDY", 140, 265000, 21.81e9), 21.81e9, ""},
		{quote("US:FB", 44.13, 1600, 119435463715), 0, "unsure"},
		{quote("US:TRIO", 64.36, 4540, 308928000000), 0, "unsure"},
		{quote("US:GLD", 329.71, 8571576, 0), 0, ""},
	} {
		if size, from := fundSize(c.q); size != c.size || from != c.from {
			t.Errorf("%s: %g %q", c.q.Symbol, size, from)
		}
	}
	gld, trio := s.weight(quote("US:GLD", 329.71, 8571576, 0)), s.weight(quote("US:TRIO", 64.36, 4540, 308928000000))
	if gld < 1e11 || trio > 1e9 || trio <= 0 {
		t.Errorf("GLD counts as %g, TRIO as %g", gld, trio)
	}
}
