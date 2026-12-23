package markets

import (
	"context"
	"errors"
	"net/http"
	"os"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"candle/market"
)

type fakePairs struct {
	mu    sync.Mutex
	fail  string // the exchange that refuses
	perp  bool   // only its perpetuals
	asked map[string]int
}

func (f *fakePairs) Pairs(_ context.Context, exchange string, perp bool) ([]market.Ticker, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked[exchange]++
	if exchange == f.fail && (perp || !f.perp) {
		return nil, errors.New("429")
	}
	switch {
	case exchange == "Binance" && !perp:
		return []market.Ticker{
			{Symbol: "BTCUSDT", Open: 100_000, Last: 90_000, QuoteVolume: 9e8, High: 100_000, Low: 80_000}, {Symbol: "ETHBTC", Open: 0.03, Last: 0.03, QuoteVolume: 100},
			{Symbol: "USDTTRY", Open: 40, Last: 40, QuoteVolume: 4e6}, {Symbol: "ETHTRY", Open: 100_000, Last: 120_000, QuoteVolume: 4e6}, {Symbol: "XYZWQ", Open: 1, Last: 1, QuoteVolume: 5},
		}, nil
	case exchange == "Bybit" && perp:
		return []market.Ticker{{Symbol: "BYBIT:BTCUSDT.P", Open: 100_000, Last: 91_000, QuoteVolume: 5e9}}, nil
	case perp || exchange == "Hyperliquid":
		return []market.Ticker{{Symbol: "MEXC:AUSDT.P", Open: 1, Last: 1, QuoteVolume: 1}}, nil
	}
	return []market.Ticker{{Symbol: "MEXC:BUSDT", Open: 1, Last: 1, QuoteVolume: 1}}, nil
}

func TestPairsOfTheExchanges(t *testing.T) {
	src, c := &fakePairs{asked: map[string]int{}, fail: "Bitget"}, noon()
	table := OpenPairs(src, c.now)
	defer table.Close()
	look := func(q Query) Reply {
		table.look()
		table.wg.Wait()
		q.Limit = 100
		return table.List(context.Background(), q)
	}
	out := look(Query{})
	if out.State != "ok" || !slices.Equal(out.Without, []string{"Bitget"}) || out.Next == 0 || slices.Contains(out.Sources, "Bitget") || src.asked["Bitget"] != 1 {
		t.Fatalf("%s without %v, next %d, asked %v", out.State, out.Without, out.Next, src.asked)
	}
	by := map[string]Row{}
	for _, r := range out.Rows {
		by[r.Symbol] = r
	}
	if r := out.Rows[0]; r.Symbol != "BYBIT:BTCUSDT.P" || r.Sector != "perp" || r.Venue != "Bybit" || r.Code != "BTCUSDT" || r.Quote != "USDT" || r.High != nil {
		t.Errorf("the one traded most: %+v", r)
	}
	if r := by["BTCUSDT"]; *r.Pct != -10 || *r.Turnover != 9e8 || *r.Range != 25 || r.Sector != "spot" {
		t.Errorf("%+v", r)
	}
	// In dollars by the exchange's own prices.
	if r := by["ETHBTC"]; *r.Turnover != 9e6 || *r.Price != 0.03 {
		t.Errorf("in bitcoin: %g", *r.Turnover)
	}
	if r := by["ETHTRY"]; *r.Turnover != 1e5 || *r.Pct != 20 {
		t.Errorf("in lira: %g", *r.Turnover)
	}
	if r := by["XYZWQ"]; r.Quote != "" || r.Turnover != nil {
		t.Errorf("a quote that is not known has no worth: %+v", r)
	}
	if got := look(Query{Venues: []string{"Binance"}, Industries: []string{"TRY"}, Text: "eth/t"}); got.Total != 1 || got.Rows[0].Symbol != "ETHTRY" {
		t.Errorf("%+v", got.Rows)
	}

	// Within the minute nobody is asked again; the one that refused rests longer.
	if src.asked["Binance"] != 2 {
		t.Errorf("asked %v", src.asked)
	}
	c.add(pairsAge)
	look(Query{})
	if src.asked["Binance"] != 4 || src.asked["Bitget"] != 1 {
		t.Errorf("a minute later: %v", src.asked)
	}
	// Prices that cannot be had anew go after a while.
	src.fail = "Bybit"
	c.add(pairsAge)
	if out = look(Query{}); !slices.Contains(out.Sources, "Bybit") {
		t.Errorf("two minutes old: %v", out.Sources)
	}
	c.add(pairsKeep)
	if out = look(Query{}); slices.Contains(out.Sources, "Bybit") || !slices.Contains(out.Without, "Bybit") || slices.ContainsFunc(out.Rows, func(r Row) bool { return r.Venue == "Bybit" }) {
		t.Errorf("twelve minutes old: %v without %v", out.Sources, out.Without)
	}
}

func TestARefusalIsOfTheHost(t *testing.T) {
	src, c := &fakePairs{asked: map[string]int{}, fail: "Bybit", perp: true}, noon()
	table := OpenPairs(src, c.now)
	defer table.Close()
	look := func() { table.look(); table.wg.Wait() }
	look()
	c.add(rest - time.Minute)
	if look(); src.asked["Bybit"] != 2 {
		t.Fatalf("its other list is asked for all the same: %v", src.asked)
	}
	// The other list works again, and the refusal still counts as the second.
	c.add(2 * time.Minute)
	look()
	c.add(rest + time.Minute)
	if look(); src.asked["Bybit"] != 4 {
		t.Errorf("the second rest is not longer: %v", src.asked)
	}
	// MEXC has two hosts: the one goes on without the other.
	src.fail = "MEXC"
	c.add(pairsAge)
	look()
	before := src.asked["MEXC"]
	c.add(pairsAge)
	if look(); src.asked["MEXC"] != before+1 {
		t.Errorf("asked %d, then %d", before, src.asked["MEXC"])
	}
}

func TestRestAfter(t *testing.T) {
	for times, want := range map[int]time.Duration{-5: rest, 0: rest, 1: 2 * rest, 3: 8 * rest, 1 << 40: restMost} {
		if got := restAfter(times); got != want {
			t.Errorf("%d: %s, want %s", times, got, want)
		}
	}
}

func TestLongNamesOfPools(t *testing.T) {
	long := strings.Repeat("é", 5000)
	pool := func(address string) string {
		return `{"id":"eth_` + address + `","attributes":{"address":"` + address + `","name":"` + long + `","base_token_price_usd":"1"},"relationships":{"dex":{"data":{"id":"` + long + `"}}}}`
	}
	got, err := readPools(strings.NewReader(`{"data":[` + pool("0x1") + "," + pool(long) + `]}`))
	if err != nil || len(got) != 1 || got[0].Address != "0x1" || got[0].Name != long[:poolText] || got[0].Dex != long[:poolText] {
		t.Errorf("%d pools, %v", len(got), err)
	}
}

func TestQuoteOf(t *testing.T) {
	for code, want := range map[string]string{"BTCUSDT": "USDT", "USDCUSDT": "USDT", "BTCFDUSD": "FDUSD", "BTCUSD": "USD", "WBTCBTC": "BTC", "EURUSDC": "USDC", "BTC": "", "USDTTRY": "TRY", "BTCRLUSD": "RLUSD", "SOLU": "U", "BTCEURCV": "EURCV", "RLUSDUSDC": "USDC", "BUSDUSDT": "USDT", "X": ""} {
		if got := quoteOf(code); got != want {
			t.Errorf("%s: %q, want %q", code, got, want)
		}
	}
}

func TestPoolsOfTheSource(t *testing.T) {
	body, err := os.ReadFile("testdata/pools.json")
	if err != nil {
		t.Fatal(err)
	}
	status, asked := 200, ""
	w := webOn(t, func(rw http.ResponseWriter, r *http.Request) {
		if r.UserAgent() != userAgent {
			t.Errorf("client name %q", r.UserAgent())
		}
		asked = r.URL.String()
		rw.WriteHeader(status)
		_, _ = rw.Write(body)
	})
	w.pools = w.sec
	got, err := w.Pools(context.Background(), "eth", 2)
	if err != nil || len(got) != 5 || !strings.Contains(asked, "/networks/eth/pools?") || !strings.Contains(asked, "page=2") {
		t.Fatalf("%d %v %s", len(got), err, asked)
	}
	now := time.Date(2026, 12, 23, 6, 0, 0, 0, time.UTC)
	r := poolRow(got[0], now)
	if r.Symbol != "POOL:eth:0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640" || r.Code != "WETH/USDC 0.05%" || r.Name != "Uniswap V3" || r.Sector != "eth" || *r.Price != 1400 || *r.Pct != 4.7 ||
		*r.Buys != 2600 || *r.Trades != *r.Buys+*r.Sells || int(*r.Liquidity) != 61000000 || *r.Age != 1819 {
		t.Errorf("%+v %+v %+v", r, r.CoinNumbers, r.PoolNumbers)
	}
	if got[3].Liquidity != 0 || poolRow(got[3], now).Liquidity != nil {
		t.Errorf("no liquidity told: %+v", got[3])
	}
	if p := got[4]; p.Network != "ton" || !strings.Contains(p.Address, "_") && !strings.Contains(p.Address, "-") {
		t.Errorf("%+v", p)
	}
	if _, _ = w.Pools(context.Background(), "", 1); !strings.Contains(asked, "trending_pools?") {
		t.Error(asked)
	}
	status = 429
	if _, err := w.Pools(context.Background(), "eth", 1); err == nil {
		t.Error("a refusal is no answer")
	}
}

func TestAPageOfPoolsTakesLittleMemory(t *testing.T) {
	page := `{"data":[` + strings.Repeat("{},", poolsMost/3-10) + "{}]}"
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	_, err := readPools(strings.NewReader(page))
	runtime.ReadMemStats(&after)
	if used := (after.TotalAlloc - before.TotalAlloc) >> 20; err == nil || used > 16 {
		t.Errorf("%d MB, %v", used, err)
	}
}

type fakePools struct {
	asked int
	fail  int // the request that is refused, 0 for none
}

func (f *fakePools) Pools(_ context.Context, network string, page int) ([]Pool, error) {
	f.asked++
	if f.asked == f.fail {
		return nil, errors.New("429")
	}
	if network == "" {
		network = "eth" // the same as in its own list
	}
	return []Pool{{Network: network, Address: "0x" + string(rune('0'+page)), Name: "A / B", Price: 1, Volume: float64(page), Liquidity: float64(9 - page)}}, nil
}

func TestPools(t *testing.T) {
	src, c, dir := &fakePools{fail: 4}, noon(), t.TempDir()
	conf := PoolConfig{Source: src, Dir: dir, Now: c.now, Pause: -1}
	table := OpenPools(conf)
	look := func() Reply {
		table.look()
		table.wg.Wait()
		return table.List(context.Background(), Query{Limit: 100})
	}
	if out := look(); src.asked != 4 || out.State != "unavailable" || out.Next == 0 || out.Count != 2 {
		t.Fatalf("asked %d, %s with %d", src.asked, out.State, out.Count)
	}
	table.Close()
	table = OpenPools(conf) // a restart does not forget the refusal
	if look(); src.asked != 4 {
		t.Fatalf("asked %d", src.asked)
	}
	c.add(rest + time.Minute)
	round := poolPages * (1 + len(PoolNetworks))
	out := look()
	if src.asked != 4+round || out.State != "ok" || out.Count != poolPages*len(PoolNetworks) || *out.Rows[0].Liquidity != 9-poolPages { // the one traded most, not the one said to hold most
		t.Fatalf("asked %d, %s with %d", src.asked, out.State, out.Count)
	}
	if look(); src.asked != 4+round {
		t.Error("asked again at once")
	}
	c.add(poolsAge)
	src.fail = src.asked + 2
	if out = look(); out.State != "unavailable" || out.Count != poolPages*len(PoolNetworks) {
		t.Errorf("a refusal loses what was read: %d", out.Count)
	}
	table.Close()
}
