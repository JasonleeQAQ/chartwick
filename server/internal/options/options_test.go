package options

import (
	"context"
	"errors"
	"math"
	"os"
	"runtime"
	"strings"
	"testing"
	"time"
)

func read(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestParseChain(t *testing.T) {
	c, err := parseChain(read(t, "chain.json"), "BTC")
	if err != nil {
		t.Fatal(err)
	}
	if len(c.Expiries) != 3 || c.Expiries[0].Code != "25DEC26" || c.Expiries[2].Code != "26MAR27" || !(c.Index > 0) {
		t.Fatalf("%+v", c)
	}
	last := c.Expiries[2]
	if want := time.Date(2027, 3, 26, 8, 0, 0, 0, time.UTC).Unix(); last.At != want || !(last.Forward > 0) {
		t.Errorf("%+v", last)
	}
	if n := len(last.Rows); n != 5 || last.Rows[0].Strike != 44000 || last.Rows[0].Call == nil || last.Rows[0].Put == nil {
		t.Errorf("%d %+v", n, last.Rows)
	}
	if far := c.Expiries[0].Rows[0]; far.Put != nil || far.Call == nil || far.Call.Bid != nil {
		t.Errorf("a side nobody quotes: %+v", far)
	}
	for _, body := range []string{"", "[]", `{"result":[]}`, `{"result":[{"instrument_name":"BTC-1JAN27-5-C","underlying_price":0}]}`, `{"result":[` + strings.Repeat("{},", mostRows) + `{}]}`} {
		if _, err := parseChain([]byte(body), "BTC"); err == nil {
			t.Errorf("%.40q is taken for a chain", body)
		}
	}
}

// Three bytes of an answer must not become a hundred in memory.
func TestTooManyOptions(t *testing.T) {
	body := []byte(`{"result":[` + strings.Repeat("{},", mostChain/3-10) + `{}]}`)
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	_, err := parseChain(body, "BTC")
	runtime.ReadMemStats(&after)
	if err == nil || !strings.Contains(err.Error(), "more than") {
		t.Error(err)
	}
	if mb := (after.TotalAlloc - before.TotalAlloc) >> 20; mb > 30 {
		t.Errorf("%d MB for an answer of %d", mb, len(body)>>20)
	}
}

func TestParseName(t *testing.T) {
	o, ok := parseName("ETH-8JAN27-3400-P")
	if !ok || o.coin != "ETH" || o.call || o.strike != 3400 || o.at.Day() != 8 {
		t.Errorf("%+v", o)
	}
	for _, name := range []string{"", "BTC_USDC-8JAN27-3400-P", "BTC-8JAN27-3400-X", "BTC-40JAN27-3400-P", "BTC-8JAN27-0-C", "BTC-PERPETUAL", "BTC-8JAN27-3400-P&x=1"} {
		if _, ok := parseName(name); ok {
			t.Errorf("%q is taken for an option", name)
		}
	}
}

// The exchange's greeks are those of Black's formula on its forward, its
// volatility and no interest. The page works out all others with it.
func TestGreeksAreBlack(t *testing.T) {
	g, err := parseGreeks(read(t, "ticker.json"))
	if err != nil {
		t.Fatal(err)
	}
	const strike = 48000
	years := time.Date(2027, 3, 26, 8, 0, 0, 0, time.UTC).Sub(time.UnixMilli(1798001481651)).Hours() / 24 / 365
	cdf := func(x float64) float64 { return 0.5 * math.Erfc(-x/math.Sqrt2) }
	w := g.IV / 100 * math.Sqrt(years)
	d1 := math.Log(g.Forward/strike)/w + w/2
	density := math.Exp(-d1*d1/2) / math.Sqrt(2*math.Pi)
	for name, x := range map[string][2]float64{
		"delta": {g.Delta, cdf(d1)},
		"gamma": {g.Gamma, density / g.Forward / w},
		"vega":  {g.Vega, g.Forward * density * math.Sqrt(years) / 100},
		"theta": {g.Theta, -g.Forward * density * g.IV / 200 / math.Sqrt(years) / 365},
		"rho":   {g.Rho, strike * years * cdf(d1-w) / 100},
	} {
		if math.Abs(x[0]/x[1]-1) > 5e-4 {
			t.Errorf("%s: %v, worked out %v", name, x[0], x[1])
		}
	}
	if _, err := parseGreeks([]byte(`{"result":{}}`)); err == nil {
		t.Error("greeks out of nothing")
	}
}

type source struct {
	asked, greeks int
	err           error
}

func (s *source) Chain(context.Context, string) (Chain, error) {
	s.asked++
	one := &Quote{Mark: 0.1, IV: 50}
	return Chain{Index: 1, Expiries: []Expiry{{Code: "8JAN27", At: 1, Forward: 1, Rows: []Row{{Strike: 1000, Call: one}}}}}, s.err
}
func (s *source) Greeks(context.Context, string) (Greeks, error) {
	s.greeks++
	return Greeks{Delta: 0.5}, s.err
}

func TestStoreAsksOnceAMinute(t *testing.T) {
	src := &source{}
	now := time.Date(2026, 12, 23, 0, 0, 0, 0, time.UTC)
	s := Open(src, func() bool { return true }, func() time.Time { return now })
	defer s.Close()
	ctx := context.Background()
	if _, err := s.Chain(ctx, "DOGE"); !errors.Is(err, ErrUnknown) {
		t.Error(err)
	}
	if _, err := s.Greeks(ctx, "BTC-8JAN27-1000-C"); !errors.Is(err, ErrUnknown) || src.greeks != 0 {
		t.Errorf("greeks before the chain: %v", err)
	}
	for range 3 {
		if a, err := s.Chain(ctx, "BTC"); err != nil || a.State != "ok" || len(a.Expiries) != 1 || a.Coin != "BTC" {
			t.Fatalf("%+v %v", a, err)
		}
	}
	if src.asked != 1 {
		t.Errorf("asked %d times", src.asked)
	}
	for _, name := range []string{"BTC-8JAN27-1000-P", "BTC-8JAN27-1001-C", "BTC-9JAN27-1000-C", "ETH-8JAN27-1000-C", "x"} {
		if _, err := s.Greeks(ctx, name); !errors.Is(err, ErrUnknown) {
			t.Errorf("%s: %v", name, err)
		}
	}
	for range 2 {
		if g, err := s.Greeks(ctx, "BTC-8JAN27-1000-C"); err != nil || g.Delta != 0.5 {
			t.Errorf("%+v %v", g, err)
		}
	}
	if src.greeks != 1 {
		t.Errorf("asked %d times for greeks", src.greeks)
	}

	src.err = errors.New("no")
	now = now.Add(keep)
	for range 3 {
		a, err := s.Chain(ctx, "BTC")
		if err != nil || a.State != "unavailable" || a.Next != now.Add(again).Unix() || len(a.Expiries) != 1 {
			t.Fatalf("what was known is gone: %+v %v", a, err)
		}
	}
	if _, err := s.Greeks(ctx, "BTC-8JAN27-1000-C"); err == nil {
		t.Error("greeks of a source that failed")
	}
	if _, _ = s.Greeks(ctx, "BTC-8JAN27-1000-C"); src.asked != 2 || src.greeks != 2 {
		t.Errorf("asked again at once: %d, %d", src.asked, src.greeks)
	}
	src.err = nil
	now = now.Add(again)
	if a, _ := s.Chain(ctx, "BTC"); a.State != "ok" || a.AsOf != now.Unix() {
		t.Errorf("%+v", a)
	}
}

func TestOffAsksNothing(t *testing.T) {
	src := &source{}
	on := false
	s := Open(src, func() bool { return on }, nil)
	defer s.Close()
	ctx := context.Background()
	const name = "BTC-8JAN27-1000-C"
	off := func() {
		t.Helper()
		if a, err := s.Chain(ctx, "BTC"); err != nil || a.State != "off" || len(a.Expiries) != 0 {
			t.Errorf("%+v %v", a, err)
		}
		if _, err := s.Greeks(ctx, name); !errors.Is(err, ErrOff) {
			t.Error(err)
		}
	}
	off()
	if src.asked+src.greeks != 0 {
		t.Fatal("asked while it is off")
	}
	on = true
	if a, err := s.Chain(ctx, "BTC"); err != nil || a.State != "ok" || src.asked != 1 {
		t.Errorf("%+v %v", a, err)
	}
	if _, err := s.Greeks(ctx, name); err != nil {
		t.Error(err)
	}
	on = false
	off()
	if src.asked != 1 || src.greeks != 1 {
		t.Errorf("asked after it was turned off: %d, %d", src.asked, src.greeks)
	}
	never := Open(src, nil, nil)
	defer never.Close()
	if a, _ := never.Chain(ctx, "BTC"); a.State != "off" {
		t.Error("on by itself")
	}
}
