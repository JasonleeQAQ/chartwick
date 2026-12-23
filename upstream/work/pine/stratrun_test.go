package pine

import (
	"sync/atomic"
	"testing"

	"candle/market"
)

func tradeWith(t *testing.T, src string, bars []market.Bar, env Env, change func(c *StrategyConfig)) *StrategyResult {
	t.Helper()
	s, err := Compile("//@version=6\n" + src)
	if err != nil {
		t.Fatal(err)
	}
	if change != nil {
		cfg := s.Strategy
		change(&cfg)
		env.Broker.Config = &cfg
	}
	m := s.Run(nil, bars, nil, 0, env)
	if m.Err != nil {
		t.Fatal(m.Err)
	}
	return m.Strategy
}

func rising(n int) []market.Bar {
	var out []market.Bar
	for i := range n {
		p := 100 + float64(i)
		out = append(out, bar(i, p, p+2, p-1, p+1))
	}
	return out
}

const buyFirst = "strategy(\"t\", initial_capital = 1000)\nif strategy.position_size == 0 and strategy.closedtrades == 0\n    strategy.entry(\"L\", strategy.long)\nif bar_index == 7\n    strategy.close(\"L\")\n"

// The host's properties go before the script's, and a machine does not go on
// from one with others.
func TestBrokerConfig(t *testing.T) {
	bars := rising(10)
	r := tradeWith(t, buyFirst, bars, hourly(), nil)
	checkDeals(t, r, deal{1, 1, 8, 101, 108, 1, "L"})
	r = tradeWith(t, buyFirst, bars, hourly(), func(c *StrategyConfig) {
		c.InitialCapital, c.DefaultQtyValue, c.CommissionType, c.CommissionValue = 5000, 3, "cash_per_contract", 1
	})
	checkDeals(t, r, deal{1, 1, 8, 101, 108, 3, "L"})
	if r.InitialCapital != 5000 || !near(r.All.NetProfit, 3*7-6) {
		t.Errorf("capital %v, profit %v", r.InitialCapital, r.All.NetProfit)
	}
}

// Before From the script runs and orders nothing: the first entry is ordered
// on bar 4 and filled on bar 5, and all figures begin with bar 4.
func TestTradingBegins(t *testing.T) {
	bars, env := rising(10), hourly()
	var done atomic.Int64
	env.Broker = BrokerOptions{From: bars[4].T, Done: &done}
	r := tradeWith(t, buyFirst+"plot(bar_index)", bars, env, nil)
	checkDeals(t, r, deal{1, 5, 8, 105, 108, 1, "L"})
	if !near(r.BuyHold, 1000*(110.0/104-1)) || r.EquityCurve[3] != 1000 || done.Load() != 9 {
		t.Errorf("holding %v, equity %v, done %v", r.BuyHold, r.EquityCurve, done.Load())
	}
}

// With an account in another currency a trade is worth its amount at the
// rate of the day it closes, and an entry for all of the equity buys what
// that pays for.
func TestAccountCurrency(t *testing.T) {
	bars, env := rising(10), hourly()
	env.Broker.Rates = []Rate{{T: 0, V: 2}, {T: bars[6].T, V: 3}}
	r := tradeWith(t, buyFirst, bars, env, func(c *StrategyConfig) { c.DefaultQtyType, c.DefaultQtyValue = "percent_of_equity", 50 })
	qty := 500.0 / (101 * 2)
	checkDeals(t, r, deal{1, 1, 8, 101, 108, qty, "L"})
	if !near(r.Trades[0].PnL, 7*qty*3) || !near(r.BuyHold, 1000*(110*3/(100.0*2)-1)) {
		t.Errorf("profit %v, holding %v", r.Trades[0].PnL, r.BuyHold)
	}
}

// What is ordered at the close of a bar still going on waits for its end,
// unless the strategy wants every tick.
func TestOpenBarWaits(t *testing.T) {
	bars, env := rising(8), hourly()
	src := "strategy(\"t\", process_orders_on_close = true)\nif bar_index == 7\n    strategy.entry(\"L\", strategy.long)\n"
	for _, c := range []struct {
		closed, tick bool
		want         float64
	}{{false, false, 0}, {false, true, 1}, {true, false, 1}} {
		env.LastClosed, env.Broker.Wait = c.closed, true
		r := tradeWith(t, src, bars, env, func(s *StrategyConfig) { s.CalcOnEveryTick = c.tick })
		if r.PosSize != c.want {
			t.Errorf("closed %v, every tick %v: position %v, want %v", c.closed, c.tick, r.PosSize, c.want)
		}
	}
}
