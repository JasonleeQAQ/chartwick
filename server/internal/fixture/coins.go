package fixture

import (
	"context"
	"math"
	"math/rand/v2"
	"strings"
	"time"

	"candle/market"

	"chartwick/internal/markets"
)

// realCoins are at the top of the made-up list.
var realCoins = []struct {
	id, code, name string
	price          float64
}{
	{"bitcoin", "btc", "Bitcoin", 91000}, {"ethereum", "eth", "Ethereum", 3100}, {"tether", "usdt", "Tether", 1}, {"solana", "sol", "Solana", 180},
	{"usd-coin", "usdc", "USDC", 1}, {"dogecoin", "doge", "Dogecoin", 0.21}, {"wrapped-bitcoin", "wbtc", "Wrapped Bitcoin", 90900}, {"cardano", "ada", "Cardano", 0.62},
}

const coinCount = 1000

// Coins makes up a thousand, of which the first are real names.
func (f StockSource) Coins(_ context.Context, page int) ([]markets.Coin, error) {
	var out []markets.Coin
	now := f.P.Now()
	for i := (page - 1) * 250; i < min(page*250, coinCount); i++ {
		n := string([]rune{'a' + rune(i/26%26), 'a' + rune(i%26)})
		c := markets.Coin{ID: "made-up-" + n + "-" + string(rune('a'+i/676)), Code: "x" + n, Name: "Coin " + strings.ToUpper(n)}
		r := rand.New(rand.NewPCG(uint64(i), 7))
		c.Price = math.Round(math.Exp(8*r.Float64()-4)*1e4) / 1e4
		if i < len(realCoins) {
			c.ID, c.Code, c.Name, c.Price = realCoins[i].id, realCoins[i].code, realCoins[i].name, realCoins[i].price
		}
		c.Rank, c.Cap = i+1, math.Round(1.8e12/math.Pow(float64(i+1), 1.6))
		c.Volume, c.Supply = math.Round(c.Cap*0.08*r.Float64()), math.Round(c.Cap/c.Price)
		if i%3 > 0 {
			c.MaxSupply = c.Supply * 1.3
			c.Diluted = c.Cap * 1.3
		}
		move := func(size float64) *float64 { return new(math.Round(size*r.NormFloat64()*1e4) / 1e4) }
		c.Hour, c.Day, c.Week, c.Month, c.Year = move(0.6), move(4), move(9), move(18), move(45)
		if c.Price == 1 {
			c.Hour, c.Day, c.Week, c.Month, c.Year = new(0.0), new(0.01), new(0.0), new(-0.01), new(0.02)
		}
		c.High, c.Low, c.Top = c.Price*(1+math.Abs(*c.Day)/150), c.Price*(1-math.Abs(*c.Day)/150), c.Price*(1.1+4*r.Float64())
		c.Updated = now.UTC().Format(time.RFC3339)
		out = append(out, c)
	}
	return out, nil
}

// CoinPairs are what a chart can show of them.
func (p *Provider) CoinPairs() []market.Ticker {
	var out []market.Ticker
	for i, c := range realCoins {
		if c.price != 1 {
			out = append(out, market.Ticker{Symbol: strings.ToUpper(c.code) + "USDT", Last: c.price, QuoteVolume: 1e9 / float64(i+1)})
		}
	}
	return out
}

// fundNames are of all kinds.
var fundNames = []struct{ code, name string }{
	{"SPY", "SPDR S&P 500 ETF Trust"}, {"QQQ", "Invesco QQQ Trust"}, {"IWM", "iShares Russell 2000 ETF"}, {"GLD", "SPDR Gold Shares"}, {"SLV", "iShares Silver Trust"},
	{"TLT", "iShares 20+ Year Treasury Bond ETF"}, {"AGG", "iShares Core U.S. Aggregate Bond ETF"}, {"DIA", "SPDR Dow Jones Industrial Average ETF Trust"}, {"IBIT", "iShares Bitcoin Trust ETF"},
	{"JEPI", "JPMorgan Equity Premium Income ETF"}, {"XLK", "Technology Select Sector SPDR Fund"}, {"VTI", "Vanguard Total Stock Market ETF"},
}

// Funds has some real ones and as many made-up ones as fill several pages.
func (f StockSource) Funds(context.Context) ([]markets.Listed, error) {
	var out []markets.Listed
	add := func(code, name string) {
		out = append(out, markets.Listed{Symbol: "US:" + code, Name: name, Venue: "ARCA", Kind: markets.FundKind(name)})
	}
	for _, x := range fundNames {
		add(x.code, x.name)
	}
	for i := range 400 {
		code := "Y" + string([]rune{'A' + rune(i/26), 'A' + rune(i%26)}) + "F"
		add(code, code+" "+[]string{"Equity ETF", "Corporate Bond ETF", "2x Long Daily ETF", "Buffer ETF", "Commodity Strategy ETF"}[i%5])
	}
	return out, nil
}

// DeFi is every fourth coin.
func (f StockSource) DeFi(ctx context.Context) ([]string, error) {
	all, err := f.Coins(ctx, 1)
	var out []string
	for i := 1; i < len(all); i += 4 {
		out = append(out, all[i].ID)
	}
	return out, err
}

// Listings know two coins in three; one in twenty came in the last weeks.
func (f StockSource) Listings(ctx context.Context) ([]markets.Listing, error) {
	var out []markets.Listing
	for page := 1; page <= 4; page++ {
		all, err := f.Coins(ctx, page)
		if err != nil {
			return nil, err
		}
		for i, c := range all {
			days := 400 + 7*i
			if i%20 == 13 {
				days = 1 + i/4
			}
			if i%3 != 2 {
				out = append(out, markets.Listing{Code: strings.ToUpper(c.Code), Name: c.Name, Price: c.Price, Since: f.P.Now().AddDate(0, 0, -days).Unix()})
			}
		}
	}
	return out, nil
}

// FourHours makes up what the real coins did.
func (p *Provider) FourHours(_ context.Context, pairs []string) (map[string]float64, error) {
	out := map[string]float64{}
	for _, pair := range pairs {
		out[pair] = math.Round(200*math.Sin(float64(p.Now().Unix()/600)+float64(seedOf(pair)%100))) / 100
	}
	return out, nil
}
