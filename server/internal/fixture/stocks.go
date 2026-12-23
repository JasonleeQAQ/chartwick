package fixture

import (
	"context"
	"math"
	"math/rand/v2"
	"slices"
	"time"

	"candle/market"

	"chartwick/internal/markets"
)

// StockSource makes up the numbers of the stocks whose sectors are known, and
// of some that have none. Their size goes by their place in the list.
type StockSource struct{ P *Provider }

func (f StockSource) Stocks(context.Context) ([]markets.Listed, error) {
	var out []markets.Listed
	for i, code := range stockCodes() {
		l := markets.Listed{Symbol: "US:" + code, Name: code + " Corporation", Venue: []string{"NASDAQ", "NYSE"}[i%2]}
		if j := slices.IndexFunc(known, func(s spec) bool { return s.symbol == l.Symbol }); j >= 0 {
			l.Name = known[j].name
		}
		out = append(out, l)
	}
	return out, nil
}

func stockCodes() []string {
	out := markets.Classified()
	for a := 'A'; a <= 'Z'; a++ { // no list has them
		out = append(out, "ZZ"+string(a)+"X")
	}
	return append(out, "TEST")
}

func (f StockSource) Quotes(ctx context.Context, symbols []string) ([]market.StockQuote, error) {
	at := map[string]int{}
	for i, code := range stockCodes() {
		at["US:"+code] = i
	}
	funds := map[string]int{}
	list, _ := f.Funds(ctx)
	for i, l := range list {
		funds[l.Symbol] = i
	}
	now := f.P.Now()
	minute := float64(now.Unix() / 60)
	var out []market.StockQuote
	for _, sym := range symbols {
		s, ok := specOf(sym)
		if !ok {
			continue
		}
		r := rand.New(rand.NewPCG(seedOf(sym), 2))
		pct := s.vol*r.NormFloat64() + 0.002*math.Sin(minute/7+float64(seedOf(sym)%100))
		cents := func(v float64) float64 { return math.Round(v*100) / 100 }
		q := market.StockQuote{Symbol: sym, Prev: s.price, Price: cents(s.price * (1 + pct)), Open: cents(s.price * (1 + pct*r.Float64())), AvgVolume: math.Round(s.volume), At: now.UnixMilli()}
		q.High, q.Low = cents(max(q.Price, q.Open)*1.004), cents(min(q.Price, q.Open)*0.996)
		q.Volume = math.Round(s.volume * (0.3 + r.ExpFloat64()/2))
		q.Turnover = math.Round(q.Volume * q.Price)
		q.YearHigh, q.YearLow = cents(q.High*(1+r.Float64()/2)), cents(q.Low*(1-r.Float64()/2))
		// One in five is not traded outside the hours; the night keeps the evening's.
		t := now.UnixMilli()
		closed := market.LastUSClose(t)
		_, from, to, ok := market.USExtended(t)
		if !ok {
			from, to = closed, closed+4*time.Hour.Milliseconds()
		}
		if open, closes, day := market.USSessionOf(t); (!day || t < open || t >= closes) && seedOf(sym)%5 > 0 {
			moved := s.vol / 2 * math.Sin(float64(seedOf(sym)%628)/100+minute/30)
			q.At = min(q.At, closed)
			q.ExtPrice, q.ExtVolume, q.ExtAt = cents(q.Price*(1+moved)), math.Round(s.volume*0.001*float64(1+seedOf(sym)%30)), max(from, min(t, to)-60_000)
		}
		if i, ok := at[sym]; ok {
			q.Cap = math.Round(4.5e12 / math.Pow(float64(i+1), 0.95))
		} else if i, ok := funds[sym]; ok {
			q.Cap, q.PE = math.Round(7e11/math.Pow(float64(i+1), 1.1)), 0
			out = append(out, q)
			continue
		}
		if pe := 8 + 40*r.Float64(); pe < 44 { // the others lose money
			q.PE = cents(pe)
		}
		out = append(out, q)
	}
	return out, nil
}

// Earnings bears out what the quotes of two companies in three say, of one in
// nine without the earnings a share; the third has not filed.
func (f StockSource) Earnings(ctx context.Context) (map[int]markets.Earned, error) {
	place := map[string]int{}
	var symbols []string
	for i, code := range markets.Classified() {
		if i%3 != 2 && code != "TSM" { // which files by other rules
			place["US:"+code], symbols = i, append(symbols, "US:"+code)
		}
	}
	got, err := f.Quotes(ctx, symbols)
	if err != nil {
		return nil, err
	}
	out := map[int]markets.Earned{}
	end := f.P.Now().AddDate(0, 0, -80).Format(time.DateOnly)
	for _, q := range got {
		cik := markets.CIK(q.Symbol)
		if cik == 0 {
			continue
		}
		ratio := q.PE
		if ratio == 0 {
			ratio = -30
		}
		e := markets.Earned{Income: []float64{q.Cap / ratio}, End: end}
		if place[q.Symbol]%9 != 4 {
			e.Share = &markets.PerShare{EPS: math.Round(q.Price/ratio*100) / 100, End: end}
		}
		out[cik] = e
	}
	return out, nil
}

// Shares bears out the market values of two companies in three. COR's quote
// has a quarter of its shares, and of CVNA no two sources say the same.
func (f StockSource) Shares(ctx context.Context) (map[int]markets.Filed, error) {
	var symbols []string
	for i, code := range markets.Classified() {
		if (i%3 != 2 || code == "COR") && code != "CVNA" {
			symbols = append(symbols, "US:"+code)
		}
	}
	got, err := f.Counts(ctx, symbols)
	if err != nil {
		return nil, err
	}
	out := map[int]markets.Filed{}
	for sym, n := range got {
		if cik := markets.CIK(sym); cik != 0 {
			out[cik] = markets.Filed{Cover: n}
		}
	}
	return out, nil
}

func (f StockSource) Counts(ctx context.Context, symbols []string) (map[string]float64, error) {
	got, err := f.Quotes(ctx, symbols)
	if err != nil {
		return nil, err
	}
	out := map[string]float64{}
	for _, q := range got {
		n := q.Cap / q.Price
		switch q.Symbol {
		case "US:COR":
			n *= 4
		case "US:CVNA":
			n *= 0.6
		}
		out[q.Symbol] = n
	}
	return out, nil
}
