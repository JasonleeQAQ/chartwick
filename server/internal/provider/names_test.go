package provider

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"candle/market"

	"chartwick/internal/extras"
)

// What a Chinese owner types: codes as they are written in each market, Chinese names, pinyin, and what a Chinese keyboard makes of a sign.
func TestSearchByName(t *testing.T) {
	s, _ := testSearcher(t)
	s.us = append(market.WithPopular(nil), s.us...)
	s.crypto["Binance"].list = append(s.crypto["Binance"].list, market.Ticker{Symbol: "BTCUSDT", QuoteVolume: 9e9}, market.Ticker{Symbol: "ETHBTC", QuoteVolume: 10})
	first := func(q string) SearchResult {
		t.Helper()
		got, err := s.find(context.Background(), SearchQuery{Text: q})
		if err != nil || len(got) == 0 {
			t.Errorf("%s: nothing, %v", q, err)
			return SearchResult{}
		}
		return got[0]
	}
	for q, want := range map[string]string{
		"腾讯": "HKEX:00700", "txkg": "HKEX:00700", "tengxun": "HKEX:00700", "0700": "HKEX:00700", "700": "HKEX:00700", "700.hk": "HKEX:00700", "HK00700": "HKEX:00700", "０７００": "HKEX:00700",
		"茅台": "SSE:600519", "maotai": "SSE:600519", "600519": "SSE:600519", "sh600519": "SSE:600519", "600519.SS": "SSE:600519", "000001": "SSE:000001", "000001.sz": "SZSE:000001", "510300": "SSE:510300",
		"丰田": "TSE:7203", "toyota": "TSE:7203", "7203": "TSE:7203", "三星电子": "KRX:005930", "005930": "KRX:005930", "8306": "TSE:8306",
		"英伟达": "US:NVDA", "yingweida": "US:NVDA", "ywd": "US:NVDA", "苹果": "US:AAPL", "aapl": "US:AAPL", "pdd": "US:PDD",
		"黄金": "CME:GC", "nasdaq": "TVC:IXIC", "gold": "CME:GC", "标普500": "TVC:SPX", "kong huang": "CBOE:VIX", "欧元美元": "FX:EURUSD", "euro": "FX:EURUSD", "gbp/usd": "FX:GBPUSD",
		"bitcoin": "BTCUSDT", "比特币": "BTCUSDT",
	} {
		if got := first(q); got.Symbol != want {
			t.Errorf("%s: %+v, want %s", q, got, want)
		}
	}
	for q, want := range map[string]SearchResult{
		"600519": {Name: "贵州茅台", NameZh: "贵州茅台", Kind: "stock"}, "0700": {Name: "TENCENT", NameZh: "腾讯控股", Kind: "stock"}, "spx": {Name: "S&P 500 Index", NameZh: "标普500", Kind: "index"},
		"eurusd": {Name: "Euro / US Dollar", NameZh: "欧元/美元", Kind: "fx"}, "nq": {Name: "Nasdaq-100 E-mini Futures", NameZh: "纳指 E-mini", Kind: "future"},
		"btcusdt": {Name: "Bitcoin / USDT", NameZh: "比特币 / USDT", Kind: "crypto"}, "voo": {Name: "标普500ETF", Kind: "fund"},
	} {
		got := first(q)
		if q == "voo" { // the English name comes with the list
			if got.Kind != want.Kind {
				t.Errorf("%s: %+v", q, got)
			}
		} else if got.Name != want.Name || got.NameZh != want.NameZh || got.Kind != want.Kind {
			t.Errorf("%s: %+v", q, got)
		}
	}
	for _, in := range localInstruments() {
		if en, _ := namesOf(in); !market.IsUSStock(in.ID) && (en == "" || market.HasHan(en)) {
			t.Errorf("%s has no English name: %q", in.ID, en)
		}
	}
	if got, _ := s.find(context.Background(), SearchQuery{Text: "600519", Kind: "fund"}); len(got) > 0 {
		t.Errorf("a stock among the funds: %+v", got)
	}
	if got, _ := s.find(context.Background(), SearchQuery{Text: "银行", Exchange: "Hong Kong Exchange", Limit: 50}); len(got) < 3 {
		t.Errorf("%d banks in Hong Kong", len(got))
	}
}

// Only Yahoo knows these numbers: what it answers is found although neither code nor name has a letter of it.
func TestSearchByNumber(t *testing.T) {
	s, _ := testSearcher(t)
	apple := []market.Instrument{{ID: "US:AAPL", Ticker: "AAPL", Name: "Apple Inc."}}
	s.yahoo["US0378331005"], s.yahoo["037833100"] = apple, apple
	for _, q := range []string{"US0378331005", "us0378331005", "037833100"} {
		if got, err := s.find(context.Background(), SearchQuery{Text: q}); err != nil || len(got) != 1 || got[0].Symbol != "US:AAPL" {
			t.Errorf("%s: %+v %v", q, got, err)
		}
	}
}

// Sessions, dividends and logos ask for a stock: a fund stays one there.
func TestFundIsAStock(t *testing.T) {
	info, err := StaticInfo("US:SPY")
	if err != nil || info.Kind != "stock" || !info.Fund {
		t.Errorf("%+v %v", info, err)
	}
	if info, _ = StaticInfo("HKEX:00700"); info.Kind != "stock" || info.Fund || info.Name == "" || info.NameZh != "腾讯控股" {
		t.Errorf("%+v", info)
	}
}

func TestAbroadNames(t *testing.T) {
	list := abroadStocks()
	if len(list) != 32 || len(list) != strings.Count(abroadNames, "\n")-1 {
		t.Fatalf("%d of %d stocks", len(list), strings.Count(abroadNames, "\n")-1)
	}
	for _, in := range list {
		if in.Name+in.Alias == "" || market.HasHan(in.Alias) != (in.Pinyin != "") {
			t.Errorf("%+v", in)
		}
	}
}

// A search goes through 13,000 names with every letter typed.
func BenchmarkFind(b *testing.B) {
	s := newSearcher(&Upstream{}, "")
	for i := range 11000 {
		code := string([]byte{'A' + byte(i%26), 'A' + byte(i/26%26), 'A' + byte(i/676%26), 'Q'})
		s.us = append(s.us, market.Instrument{ID: "US:" + code, Code: code, Name: "Some Company of America Incorporated"})
	}
	now := time.Now()
	for _, ex := range []string{"Binance", "Bitstamp", "Binance.P", "Bitstamp.P"} {
		s.crypto[ex] = &pairList{tried: now, list: []market.Ticker{{Symbol: "BTCUSDT"}}}
	}
	for b.Loop() {
		_, _ = s.find(b.Context(), SearchQuery{Text: "tesl", Kind: "stock", Source: "Eastmoney"})
	}
}

// The names of the folder of extras stand in for those of the program.
func TestNamesOfTheFolder(t *testing.T) {
	dir := t.TempDir()
	write := func(text string) *extras.Folder {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, "names.txt"), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		f, err := extras.Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		return f
	}
	t.Cleanup(func() { UseNames(nil) })
	const head = "# source: made up\n# date: 2026-01-31\n"
	f := write(head + "HKEX:09001\tMADE UP MACHINES\t虚构机器\txu gou ji qi\nTSE:9001\tNowhere Railway\nHKEX:09001\tAgain\nUS:AAPL\tApple\nSSE:000001\tAn index\nKRX:900100\n" +
		"HKEX:09002\t" + strings.Repeat("x", 101) + "\nHKEX:09003\tX\t某\tMǒu\nKRX:900200\t\t<b>某某</b>\n")
	UseNames(f)
	if list := abroadStocks(); len(list) != 3 {
		t.Errorf("%+v", list)
	}
	if got := f.Problems(); len(got) != 1 || !strings.HasPrefix(got[0], "names.txt: 6 lines are left out: line 5: HKEX:09001 is there twice; line 6: not the symbol") {
		t.Errorf("%q", got)
	}
	s, _ := testSearcher(t)
	// 9001 is the code of both, and the first of the file comes first.
	for q, want := range map[string]string{"虚构": "HKEX:09001", "xgjq": "HKEX:09001", "nowhere": "TSE:9001", "9001": "HKEX:09001"} {
		if got, err := s.find(context.Background(), SearchQuery{Text: q}); err != nil || len(got) == 0 || got[0].Symbol != want {
			t.Errorf("%s: %+v %v", q, got, err)
		}
	}
	if info, err := StaticInfo("HKEX:09001"); err != nil || info.NameZh != "虚构机器" {
		t.Errorf("%+v %v", info, err)
	}
	if info, _ := StaticInfo("HKEX:00700"); info.NameZh != "" {
		t.Errorf("a name of the program: %+v", info)
	}
	for name, text := range map[string]string{"no head": "HKEX:09001\tX\n", "nothing in it": head} {
		f := write(text)
		if UseNames(f); len(f.Problems()) != 1 || len(abroadStocks()) != 32 {
			t.Errorf("%s: %q, %d names", name, f.Problems(), len(abroadStocks()))
		}
	}
}
