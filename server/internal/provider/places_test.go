package provider

import (
	"context"
	"net/http"
	"slices"
	"testing"
	"time"

	"candle/market"
)

// offline answers nothing: the lists are given by the test.
type offline struct{ asked chan string }

func (o offline) RoundTrip(r *http.Request) (*http.Response, error) {
	select {
	case o.asked <- r.URL.Host:
	default:
	}
	return nil, http.ErrHandlerTimeout
}

func testSearcher(t *testing.T) (*searcher, chan string) {
	t.Helper()
	asked := make(chan string, 64)
	c := &http.Client{Transport: offline{asked}}
	p := &Upstream{HTTP: c, yahoo: market.Yahoo{HTTP: c}}
	s := newSearcher(p, "")
	s.us = []market.Instrument{
		{ID: "US:SOFI", Code: "SOFI", Name: "SoFi Technologies"}, {ID: "US:SO", Code: "SO", Name: "Southern Company"}, {ID: "US:SOXX", Code: "SOXX", Name: "iShares Semiconductor ETF"},
	}
	s.venues = map[string]string{"US:SOFI": "Nasdaq", "US:SO": "NYSE", "US:SOXX": "Nasdaq"}
	now := time.Now()
	for name, syms := range map[string][]string{"Binance": {"SOLIDR", "SOLUSDT", "SOLBTC"}, "Bitstamp": {"BITSTAMP:SOLUSD"}, "Binance.P": {"SOLUSDT.P"}, "Bitstamp.P": nil, "Bitget": {"BITGET:DOGEUSDT"}, "Bitget.P": {"BITGET:DOGEUSDT.P", "BITGET:XAUUSDT.P"}} {
		l := &pairList{tried: now}
		for _, sym := range syms {
			l.list = append(l.list, market.Ticker{Symbol: sym, QuoteVolume: float64(1000 - 100*len(l.list))})
		}
		s.crypto[name] = l
	}
	return s, asked
}

func TestSearchIsLimitedToAPlace(t *testing.T) {
	s, _ := testSearcher(t)
	find := func(q SearchQuery) []string {
		t.Helper()
		got, err := s.find(context.Background(), q)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, r := range got {
			if q.Exchange != "" && r.Exchange != q.Exchange {
				t.Errorf("%+v: %s is of %q", q, r.Symbol, r.Exchange)
			}
			out = append(out, r.Symbol)
		}
		return out
	}
	for _, c := range []struct {
		q    SearchQuery
		want []string
	}{
		{SearchQuery{Text: "so", Exchange: "NYSE"}, []string{"US:SO"}},
		{SearchQuery{Text: "sol", Exchange: "Bitstamp"}, []string{"BITSTAMP:SOLUSD"}},
		{SearchQuery{Text: "sol", Exchange: "Binance"}, []string{"SOLBTC", "SOLIDR", "SOLUSDT", "SOLUSDT.P"}},
		{SearchQuery{Text: "sol", Source: "Binance", Kind: "crypto"}, []string{"SOLBTC", "SOLIDR", "SOLUSDT", "SOLUSDT.P"}},
		{SearchQuery{Text: "sol", Exchange: "Binance", Kind: "stock"}, nil},
		// The limit cuts what is left, not what was found first.
		{SearchQuery{Text: "so", Kind: "crypto", Limit: 1}, []string{"BITSTAMP:SOLUSD"}},
		{SearchQuery{Text: "dogeusdt", Kind: "crypto"}, []string{"BITGET:DOGEUSDT", "BITGET:DOGEUSDT.P"}},
		{SearchQuery{Text: "dogeusdt.p", Kind: "crypto"}, []string{"BITGET:DOGEUSDT.P"}},
		{SearchQuery{Text: "bitget:doge", Kind: "crypto"}, []string{"BITGET:DOGEUSDT", "BITGET:DOGEUSDT.P"}},
		{SearchQuery{Text: "xauusd"}, []string{"BITGET:XAUUSDT.P", "Biquote:XAUUSD"}},
		{SearchQuery{Text: "黄金", Kind: "fx"}, []string{"Biquote:XAUUSD"}},
		{SearchQuery{Text: "gc", Exchange: "CME Group", Source: "Yahoo Finance"}, []string{"CME:GC"}},
	} {
		got := find(c.q)
		if c.q.Text == "gc" { // the small one is found with it
			got = got[:1]
		}
		slices.Sort(got)
		if !slices.Equal(got, c.want) {
			t.Errorf("%+v: %v, want %v", c.q, got, c.want)
		}
	}
}

// A metal's future comes first, then its price, then the perpetual on it.
func TestMetalsInOrder(t *testing.T) {
	s, _ := testSearcher(t)
	for q, want := range map[string][]string{"黄金": {"CME:GC", "CME:GC2!", "Biquote:XAUUSD", "BITGET:XAUUSDT.P"}, "xauusd": {"Biquote:XAUUSD", "BITGET:XAUUSDT.P"}} {
		got, err := s.find(context.Background(), SearchQuery{Text: q, Limit: 4})
		var syms []string
		for _, r := range got {
			syms = append(syms, r.Symbol)
		}
		if err != nil || !slices.Equal(syms, want) {
			t.Errorf("%s: %v %v, want %v", q, syms, err, want)
		}
	}
}

func TestOneExchangeIsAskedOnlyForItself(t *testing.T) {
	s, asked := testSearcher(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	for range 3 { // the refusal is not asked about again at once
		if got, _ := s.find(ctx, SearchQuery{Text: "sol", Exchange: "Bybit"}); len(got) != 0 {
			t.Fatalf("found %v without a list", got)
		}
	}
	close(asked)
	n := map[string]int{}
	for host := range asked {
		n[host]++
	}
	for host, k := range n {
		if k > 2 && host != "query2.finance.yahoo.com" { // spot pairs and perpetuals
			t.Errorf("%s was asked %d times", host, k)
		}
	}
	if n["query2.finance.yahoo.com"] > 0 || n["api.binance.com"] > 0 {
		t.Errorf("others were asked too: %v", n)
	}
}

// silent takes a request and never answers it.
type silent struct{}

func (silent) RoundTrip(r *http.Request) (*http.Response, error) {
	<-r.Context().Done()
	return nil, r.Context().Err()
}

func TestSearchDoesNotWaitForAnExchange(t *testing.T) {
	c := &http.Client{Transport: silent{}}
	s := newSearcher(&Upstream{HTTP: c, yahoo: market.Yahoo{HTTP: c}}, "")
	start := time.Now()
	s.cryptoFor(context.Background(), SearchQuery{Text: "AAPL"})
	if d := time.Since(start); d > time.Second {
		t.Errorf("a search for a share waited %v for the lists of coins", d)
	}
}

func TestPlaces(t *testing.T) {
	exchanges, sources := Places()
	kinds := map[string]string{}
	for _, e := range exchanges {
		if e.Name == "" {
			t.Error("an exchange without a name")
		}
		if _, twice := kinds[e.Name]; twice {
			t.Errorf("%s is there twice", e.Name)
		}
		kinds[e.Name] = e.Kind
	}
	for name, kind := range map[string]string{"NYSE": "stock", "CME Group": "future", "Forex": "fx", "Binance": "crypto", "Hyperliquid": "crypto"} {
		if kinds[name] != kind {
			t.Errorf("%s: %q, want %q", name, kinds[name], kind)
		}
	}
	for _, in := range spots {
		if info, err := StaticInfo(in.ID); err != nil || info.Kind != "fx" || info.Code != in.Code || info.Currency != "USD" || kinds[info.Exchange] != "fx" {
			t.Errorf("%s: %+v %v", in.ID, info, err)
		}
	}
	t.Log(exchanges, sources)
	for _, in := range localInstruments() {
		if ex, src := placeOf(in.ID); ex == "" || src == "" {
			t.Errorf("%s: %q, %q", in.ID, ex, src)
		} else if info, err := StaticInfo(in.ID); err != nil || info.Exchange != ex || info.Source != src {
			t.Errorf("%s: %q %q, but its details say %q %q %v", in.ID, ex, src, info.Exchange, info.Source, err)
		}
	}
}
