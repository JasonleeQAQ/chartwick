package provider_test

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"chartwick/internal/provider"
)

func TestMapperNormalizeAndParseTF(t *testing.T) {
	mp, err := provider.LoadMapper(filepath.Join("..", "..", "..", "seed", "symbol_map.json"))
	if err != nil {
		t.Fatalf("LoadMapper: %v", err)
	}

	cases := []struct {
		in   string
		want string
	}{
		{"AMEX:SPY", "US:SPY"},
		{"NASDAQ:QQQ", "US:QQQ"},
		{"TVC:SPX", "TVC:SPX"},
		{"SP:SPX", "TVC:SPX"},
		{"CME_MINI:NQ1!", "CME:NQ"},
		{"TVC:VIX", "CBOE:VIX"},
		{"CRYPTO:BTCUSD", "BITSTAMP:BTCUSD"},
		{"US:AAPL", "US:AAPL"},
		{"NYSE:BRK.B", "US:BRK-B"},
		{"BTCUSDT", "BTCUSDT"},
	}
	for _, tc := range cases {
		got, ok := mp.Normalize(tc.in)
		if !ok || got != tc.want {
			t.Errorf("Normalize(%q) = (%q, %v), want (%q, true)", tc.in, got, ok, tc.want)
		}
	}

	if _, ok := mp.Normalize("../etc/passwd"); ok {
		t.Error("expected path traversal string to be rejected")
	}

	tfCases := []struct {
		in, canon, iv string
		ok            bool
	}{
		{"1m", "1m", "1m", true},
		{"5m", "5m", "5m", true},
		{"15m", "15m", "15m", true},
		{"1h", "1h", "1h", true},
		{"4h", "4h", "4h", true},
		{"1D", "1D", "1d", true},
		{"1d", "1D", "1d", true},
		{"1W", "1W", "1w", true},
		{"1w", "1W", "1w", true},
		{"D", "1D", "1d", true}, {"M", "1M", "1M", true}, {"3D", "3D", "3d", true}, {"3d", "3D", "3d", true},
		{"5s", "5s", "5s", true}, {"45m", "45m", "45m", true}, {"7m", "7m", "7m", true}, {"3M", "3M", "3M", true}, {"12M", "12M", "12M", true},
		{"60m", "1h", "1h", true}, {"240m", "4h", "4h", true}, {"2W", "2W", "2w", true},
		{"99x", "", "", false}, {"", "", "", false}, {"0m", "", "", false}, {"05m", "", "", false}, {"-1h", "", "", false},
		{"13M", "", "", false}, {"60s", "", "", false}, {"25h", "", "", false}, {"1d+eth", "", "", false}, {"m", "", "", false},
	}
	for _, tc := range tfCases {
		c, iv, ok := provider.ParseTF(tc.in)
		if ok != tc.ok || c != tc.canon || iv != tc.iv {
			t.Errorf("ParseTF(%q) = (%q, %q, %v), want (%q, %q, %v)", tc.in, c, iv, ok, tc.canon, tc.iv, tc.ok)
		}
	}
}

func TestResolveSeries(t *testing.T) {
	mp, _ := provider.LoadMapper("")
	for _, c := range []struct{ symbol, tf, session, interval, served string }{
		{"NASDAQ:AAPL", "5m", "", "5m", "rth"},
		{"US:AAPL", "5m", "eth", "5m+eth", "eth"},
		{"US:AAPL", "1D", "eth", "1d", "rth"},
		{"CME:NQ", "1h", "", "1h", "eth"},
		{"CME:NQ", "1h", "eth", "1h", "eth"},
		{"CME:NQ", "1h", "RTH", "1h+rth", "rth"},
		{"BITSTAMP:BTCUSD", "1h", "eth", "1h", "rth"},
		{"TVC:SPX", "2h", "eth", "2h", "rth"},
		{"BTCUSDT", "5s", "", "5s", "rth"},
	} {
		s, err := provider.ResolveSeries(mp, c.symbol, c.tf, c.session)
		if err != nil || s.Interval != c.interval || s.Session != c.served {
			t.Errorf("%s %s %q: %+v %v", c.symbol, c.tf, c.session, s, err)
		}
		if provider.IntervalMs(s.Interval) <= 0 {
			t.Errorf("%s has no length", s.Interval)
		}
	}
	for _, c := range []struct {
		symbol, tf, session string
		want                error
	}{
		{"../x", "1D", "", provider.ErrSymbol},
		{"US:AAPL", "9x", "", provider.ErrTimeframe},
		{"US:AAPL", "5s", "", provider.ErrNoTimeframe},
		{"US:AAPL", "5m", "night", provider.ErrSession},
	} {
		if _, err := provider.ResolveSeries(mp, c.symbol, c.tf, c.session); !errors.Is(err, c.want) {
			t.Errorf("%v: %v", c, err)
		}
	}
}

func TestResolveAdjusted(t *testing.T) {
	mp, _ := provider.LoadMapper("")
	for _, c := range []struct {
		symbol, tf, session, adj string
		interval, got            string
	}{
		{"US:AAPL", "1D", "", "", "1d", ""},
		{"US:AAPL", "1D", "", "dividends", "1d", ""},
		{"US:AAPL", "1D", "", "splits", "1d+splits", "splits"},
		{"US:AAPL", "5m", "eth", "splits", "5m+eth+splits", "splits"},
		{"US:AAPL/BTCUSDT", "1h", "", "splits", "1h+splits", "splits"},
		{"TVC:SPX", "1D", "", "splits", "1d", ""},
		{"BTCUSDT", "1D", "", "splits", "1d", ""},
	} {
		s, err := provider.ResolveAdjusted(mp, c.symbol, c.tf, c.session, c.adj)
		if err != nil || s.Interval != c.interval || s.Adj != c.got || provider.SplitsOnly(s.Interval) != (c.got != "") {
			t.Errorf("%+v: %+v %v", c, s, err)
		}
		if size, session := provider.SplitInterval(s.Interval); strings.Contains(size+session, "splits") || provider.IntervalMs(s.Interval) <= 0 {
			t.Errorf("%s is %q of %q", s.Interval, size, session)
		}
	}
	if _, err := provider.ResolveAdjusted(mp, "US:AAPL", "1D", "", "none"); !errors.Is(err, provider.ErrAdj) {
		t.Error(err)
	}
}

func TestNormalizeExpressions(t *testing.T) {
	mp, _ := provider.LoadMapper("")
	for in, want := range map[string]string{
		"NASDAQ:AAPL/NASDAQ:MSFT": "US:AAPL/US:MSFT",
		"AMEX:SPY / us:qqq":       "US:SPY/US:QQQ",
		"US:BRK-B":                "US:BRK-B",
		"BRK-B":                   "BRK-B",
		"BINANCE:BTCUSDT*2":       "BTCUSDT*2",
		"US:AAPL//US:MSFT":        "",
		"US:AAPL/":                "",
		"US:AAPL/../../etc":       "",
		"A1/A2/A3/A4/A5/A6/A7":    "",
	} {
		if got, ok := mp.Normalize(in); got != want || ok != (want != "") {
			t.Errorf("%q is %q, %v, want %q", in, got, ok, want)
		}
	}
	s, err := provider.ResolveSeries(mp, "US:AAPL/US:MSFT", "5m", "eth")
	if err != nil || s.Interval != "5m+eth" {
		t.Errorf("%+v, %v", s, err)
	}
	if s, err = provider.ResolveSeries(mp, "US:AAPL/BTCUSDT", "5m", "eth"); err != nil || s.Session != provider.SessionRTH {
		t.Errorf("%+v, %v", s, err)
	}
	if _, err = provider.ResolveSeries(mp, "US:AAPL/BTCUSDT", "5s", ""); err != provider.ErrNoTimeframe {
		t.Errorf("seconds of a stock: %v", err)
	}
}
