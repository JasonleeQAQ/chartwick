package fixture

import (
	"context"
	"errors"
	"fmt"
	"math"
	"math/rand/v2"
	"strings"

	"candle/market"

	"chartwick/internal/markets"
)

// Pairs are the coins of the made-up list on each exchange, some of them also in
// bitcoin and lira. Bitget refuses.
func (p *Provider) Pairs(_ context.Context, exchange string, perp bool) ([]market.Ticker, error) {
	if exchange == "Bitget" {
		return nil, errors.New("fixture: refused")
	}
	prefix := ""
	for _, ex := range market.Exchanges {
		if ex.Name == exchange {
			prefix = ex.Prefix
		}
	}
	r := rand.New(rand.NewPCG(uint64(len(exchange)), 11))
	var out []market.Ticker
	add := func(code string, price, volume float64) {
		open := price * (1 + 0.04*r.NormFloat64())
		x := market.Ticker{Symbol: prefix + code, Open: open, Last: price, QuoteVolume: volume}
		if exchange != "Hyperliquid" { // which does not say
			x.High, x.Low = max(open, price)*1.01, min(open, price)*0.99
		}
		if perp {
			x.Symbol += ".P"
		}
		out = append(out, x)
	}
	dollar := map[string]string{"Hyperliquid": "USDC", "Bitstamp": "USD"}[exchange]
	if dollar == "" {
		dollar = "USDT"
	}
	for i, c := range realCoins {
		if c.price == 1 {
			continue
		}
		code, volume := strings.ToUpper(c.code), 2e9/math.Pow(float64(i+1), 1.5)*(0.3+r.Float64())
		add(code+dollar, c.price, volume)
		if !perp && c.code != "btc" && c.code != "wbtc" {
			add(code+"BTC", c.price/realCoins[0].price, volume/40/realCoins[0].price)
		}
	}
	if !perp && exchange == "Binance" {
		add("USDTTRY", 42.5, 3.4e9)
		add("BTCTRY", realCoins[0].price*42.5, 8e8)
		for i := range 150 {
			add(fmt.Sprintf("X%c%cUSDT", 'A'+i/26, 'A'+i%26), 0.5+3*r.Float64(), 4e6*r.Float64())
		}
	}
	return out, nil
}

// Pools has some of each network. Every tenth is one with much trading and next
// to no money in it, as there are.
func (f StockSource) Pools(_ context.Context, network string, page int) ([]markets.Pool, error) {
	id, dex := network, "Uniswap V3"
	switch network {
	case "":
		id = []string{"solana", "robinhood"}[page%2]
		dex = "PumpSwap"
	case "solana":
		dex = "Orca"
	}
	r := rand.New(rand.NewPCG(uint64(len(network)*10+page), 13))
	var out []markets.Pool
	for i := range 20 {
		c := realCoins[i%len(realCoins)]
		move := func(size float64) *float64 { return new(math.Round(size*r.NormFloat64()*1e3) / 1e3) }
		p := markets.Pool{Network: id, Address: fmt.Sprintf("0x%s%02d%02d", strings.Repeat("a1", 12), page, i), Name: strings.ToUpper(c.code) + " / USDC", Dex: dex,
			Price: c.price, Volume: math.Round(5e7 * r.Float64()), Liquidity: math.Round(8e7 * r.Float64()), Diluted: 1e9 * r.Float64(), Hour: move(1), Six: move(3), Day: move(6),
			Buys: float64(r.IntN(9000)), Sells: float64(r.IntN(9000)), Buyers: float64(r.IntN(3000)), Sellers: float64(r.IntN(3000)), Created: f.P.Now().AddDate(0, 0, -i*9).Unix()}
		if i%3 == 0 {
			p.Name += " 0.05%"
			p.Cap = p.Diluted / 2
		}
		if i%10 == 9 {
			p.Name, p.Price, p.Liquidity, p.Volume = "SCAM / SOL", 1.46, 0.0001, 8.6e7
		}
		out = append(out, p)
	}
	return out, nil
}

var _ markets.PairSource = (*Provider)(nil)
