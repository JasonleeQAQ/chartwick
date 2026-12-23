package server_test

import (
	"strings"
	"testing"
)

func TestSymbolRoute(t *testing.T) {
	env := newTestEnv(t)
	cookie := env.setupAndCookie(t)
	var one struct {
		Symbol string  `json:"symbol"`
		Tick   float64 `json:"tick"`
		Delay  any     `json:"delay"`
		Hours  struct {
			Regular [][2]string `json:"regular"`
		} `json:"hours"`
	}
	if s := env.call(t, cookie, "GET", "/api/symbol?symbol=CME_MINI:NQ1!", "", &one); s != 200 || one.Symbol != "CME:NQ" || one.Tick != 0.25 || one.Delay != 10.0 || len(one.Hours.Regular) != 1 {
		t.Fatalf("%d %+v", s, one)
	}
	var many struct {
		Symbols []struct{ Symbol, Error, Kind, Sector, Industry string }
	}
	if s := env.call(t, cookie, "GET", "/api/symbol?symbols=US:AAPL,b..d,BTCUSDT", "", &many); s != 200 || len(many.Symbols) != 3 ||
		many.Symbols[0].Kind != "stock" || many.Symbols[1].Error == "" || many.Symbols[2].Kind != "crypto" ||
		many.Symbols[0].Sector != "tech" || !strings.HasPrefix(many.Symbols[0].Industry, "Technology Hardware") || many.Symbols[2].Industry != "" {
		t.Fatalf("%d %+v", s, many)
	}
	for _, q := range []string{"", "?symbol=../x", "?symbols=" + strings.Repeat("A,", 200) + "A"} {
		if s := env.call(t, cookie, "GET", "/api/symbol"+q, "", nil); s != 400 {
			t.Errorf("%.30q = %d", q, s)
		}
	}
}
