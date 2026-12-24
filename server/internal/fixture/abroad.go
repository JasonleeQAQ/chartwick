package fixture

import (
	"context"
	"math"
	"math/rand/v2"
	"strings"
	"time"

	"candle/market"
)

// realAbroad are the ones with names of their own.
var realAbroad = map[string]struct {
	name, zh string
	price    float64
}{
	"HKEX:00700": {"TENCENT", "腾讯控股", 360.6}, "HKEX:09988": {"BABA-W", "阿里巴巴-W", 83.85}, "HKEX:00005": {"HSBC HOLDINGS", "汇丰控股", 123},
	"SSE:600519": {"", "贵州茅台", 1535.84}, "SZSE:300750": {"", "宁德时代", 209.72}, "TSE:7203": {"Toyota Motor Corp.", "", 3595},
}

// AbroadQuotes makes up the stocks of Hong Kong, China and Tokyo. What the real
// source leaves out of a market is left out here too.
func (f StockSource) AbroadQuotes(_ context.Context, symbols []string) ([]market.AbroadQuote, error) {
	now := f.P.Now()
	minute := float64(now.Unix() / 60)
	var out []market.AbroadQuote
	for _, sym := range symbols {
		r := rand.New(rand.NewPCG(seedOf(sym), 11))
		ex, code, _ := strings.Cut(sym, ":")
		cents := func(v float64) float64 { return math.Round(v*100) / 100 }
		prev, pct := cents(math.Exp(1+4*r.Float64())), 0.02*r.NormFloat64()+0.002*math.Sin(minute/7+float64(seedOf(sym)%100))
		name, zh := "Company "+code, "公司"+code
		if real, ok := realAbroad[sym]; ok {
			prev, name, zh = real.price, real.name, real.zh
		} else if ex == "TSE" {
			zh = ""
		} else if ex != "HKEX" {
			name = ""
		}
		q := market.AbroadQuote{Symbol: sym, Name: name, NameZh: zh, Prev: prev, Price: cents(prev * (1 + pct)), Open: cents(prev * (1 + pct*r.Float64())), At: now.UnixMilli()}
		if ex == "TSE" { // as the real source
			q.At -= (20 * time.Minute).Milliseconds()
		}
		q.High, q.Low = cents(max(q.Price, q.Open)*(1+0.01*r.Float64())), cents(min(q.Price, q.Open)*(1-0.01*r.Float64()))
		q.Cap = math.Round(4e10 * math.Exp(1.3*r.NormFloat64()))
		q.Volume = math.Round(q.Cap / prev * 0.004 * r.ExpFloat64())
		q.High52, q.Low52 = cents(q.High*(1+r.Float64()/2)), cents(q.Low*(1-r.Float64()/2))
		if ex != "TSE" {
			change := func(size float64) *float64 { return new(cents(size * r.NormFloat64())) }
			q.Turn, q.PE, q.Yield, q.VolRate = math.Round(q.Volume*q.Price), cents(35*r.Float64()-4), cents(max(0, 6*r.Float64()-1)), cents(r.ExpFloat64())
			q.Pct5, q.Pct10, q.Pct20, q.Pct60, q.PctYtd = change(4), change(6), change(9), change(15), change(25)
			if ex != "HKEX" {
				q.PctY = change(25)
			}
		}
		out = append(out, q)
	}
	return out, nil
}
