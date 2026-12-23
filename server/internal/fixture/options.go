package fixture

import (
	"context"
	"fmt"
	"math"
	"strings"
	"time"

	"chartwick/internal/options"
)

// OptionSource makes up chains of options with the prices the model gives them.
type OptionSource struct{ P *Provider }

var optionCoins = map[string]struct {
	part  float64 // of the price of bitcoin
	step  float64
	level float64 // of volatility
}{"BTC": {1, 2000, 0.52}, "ETH": {0.035, 100, 0.68}}

func ndf(x float64) float64 { return math.Exp(-x*x/2) / math.Sqrt(2*math.Pi) }
func cdf(x float64) float64 { return 0.5 * math.Erfc(-x/math.Sqrt2) }

func (s OptionSource) spot(ctx context.Context, coin string) (float64, error) {
	bars, err := s.P.Klines(ctx, "BITSTAMP:BTCUSD", "1d", 0, 1)
	if err != nil || len(bars) == 0 {
		return 0, fmt.Errorf("no price of %s: %w", coin, err)
	}
	return math.Round(bars[len(bars)-1].C * optionCoins[coin].part), nil
}

func (s OptionSource) Chain(ctx context.Context, coin string) (options.Chain, error) {
	spot, err := s.spot(ctx, coin)
	if err != nil {
		return options.Chain{}, err
	}
	of := optionCoins[coin]
	out := options.Chain{Coin: coin, Index: spot}
	now := s.P.Now().UTC()
	today := time.Date(now.Year(), now.Month(), now.Day(), 8, 0, 0, 0, time.UTC)
	for i, days := range []int{2, 9, 37, 100, 191, 282} {
		at := today.AddDate(0, 0, days)
		t := at.Sub(now).Hours() / 24 / 365
		e := options.Expiry{Code: strings.ToUpper(at.Format("2Jan06")), At: at.Unix(), Forward: math.Round(spot * (1 + 0.04*t))}
		step := of.step * float64(1+i/3)
		middle := math.Round(e.Forward / step)
		for k := middle - 14; k <= middle+14; k++ {
			if k <= 0 {
				continue
			}
			row := options.Row{Strike: k * step}
			far := math.Log(row.Strike/e.Forward) / math.Sqrt(t+0.05)
			iv := math.Round((of.level+0.12*far*far-0.06*far)*10000) / 10000
			q := iv * math.Sqrt(t)
			d1 := math.Log(e.Forward/row.Strike)/q + q/2
			call := cdf(d1) - row.Strike/e.Forward*cdf(d1-q)
			quote := func(mark float64, seed float64) *options.Quote {
				mark = math.Max(0, mark)
				o := &options.Quote{Mark: math.Round(mark*1e6) / 1e6, IV: math.Round(iv*10000) / 100, Open: math.Round(900*math.Exp(-far*far)*(1.2+math.Sin(k*seed))) / 2, Volume: math.Round(200*math.Exp(-2*far*far)*(1+math.Sin(k*seed*2))) / 10}
				if tick := math.Floor(mark/0.0005) * 0.0005; tick > 0 {
					bid, ask := math.Round(tick*1e4)/1e4, math.Round((tick+0.0005)*1e4)/1e4
					o.Bid, o.Ask = &bid, &ask
					if o.Volume > 0 {
						o.Last = &bid
					}
				}
				return o
			}
			row.Call, row.Put = quote(call, 1.3), quote(call-1+row.Strike/e.Forward, 2.1)
			e.Rows = append(e.Rows, row)
		}
		out.Expiries = append(out.Expiries, e)
	}
	return out, nil
}

func (s OptionSource) Greeks(ctx context.Context, name string) (options.Greeks, error) {
	part := strings.Split(name, "-")
	if len(part) != 4 {
		return options.Greeks{}, options.ErrUnknown
	}
	c, err := s.Chain(ctx, part[0])
	if err != nil {
		return options.Greeks{}, err
	}
	for _, e := range c.Expiries {
		for _, r := range e.Rows {
			if e.Code != part[1] || fmt.Sprint(int(r.Strike)) != part[2] {
				continue
			}
			side, q := 1.0, r.Call
			if part[3] == "P" {
				side, q = -1, r.Put
			}
			t := time.Unix(e.At, 0).Sub(s.P.Now()).Hours() / 24 / 365
			v := q.IV / 100
			w := v * math.Sqrt(t)
			d1 := math.Log(e.Forward/r.Strike)/w + w/2
			return options.Greeks{
				Delta: side * cdf(side*d1), Gamma: ndf(d1) / e.Forward / w, Vega: e.Forward * ndf(d1) * math.Sqrt(t) / 100,
				Theta: -e.Forward * ndf(d1) * v / 2 / math.Sqrt(t) / 365, Rho: side * r.Strike * t * cdf(side*(d1-w)) / 100, Forward: e.Forward, IV: q.IV,
			}, nil
		}
	}
	return options.Greeks{}, options.ErrUnknown
}
