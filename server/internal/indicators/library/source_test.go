package library

import (
	"context"
	"math"
	"strings"
	"time"

	"candle/market"
	"candle/pine"
)

// source is the other markets of the tests: made-up series that anybody can
// work out from the time of a bar, as check/refsource.py does. Each symbol has
// bars only while the fixture's own market is open.
type source struct{ f fixture }

// draw is a number from 0 to 1,000,002 that looks random, the k-th for time t.
func draw(t, k int64) int64 {
	n := t / 1000 % 1_000_003
	return (n*n + 7919*k*n + 31*k) % 1_000_003
}

func priceBar(t int64, o, c float64, v int64) market.Bar {
	return market.Bar{T: t, O: o, H: math.Max(o, c) + 1, L: math.Min(o, c) - 1, C: c, V: float64(v)}
}

func (s source) Bars(_ context.Context, symbol, interval string, from, to int64, _ pine.BarOptions) ([]market.Bar, pine.SymbolInfo, error) {
	var out []market.Bar
	add := func(b market.Bar) {
		if b.T >= from && b.T < to {
			out = append(out, b)
		}
	}
	info := pine.SymbolInfo{Timezone: s.f.env.Loc.String()}
	if symbol == s.f.env.Ticker && interval == s.f.env.Period {
		for _, b := range s.f.bars {
			add(b)
		}
		return out, info, nil
	}
	if symbol == s.f.env.Ticker {
		step := map[string]int64{"1": 1, "5": 5, "60": 60}[interval] * 60_000
		if step == 0 {
			return nil, info, pine.ErrNoSymbol
		}
		open := hourMs
		if s.f.env.IntervalMs == dayMs {
			open = 390 * 60_000
		}
		for _, b := range s.f.bars {
			for t := b.T; t < b.T+open; t += step {
				if draw(t, 4)%10 != 0 {
					add(priceBar(t, float64(100+draw(t, 1)%5), float64(100+draw(t, 2)%5), 1+draw(t, 3)%1000))
				}
			}
		}
		return out, info, nil
	}
	if interval != s.f.env.Period {
		return nil, info, pine.ErrNoSymbol
	}
	crypto, isOwn := strings.CutPrefix(symbol, s.f.env.Ticker+"_")
	group, isCOT := strings.CutPrefix(symbol, "COT:088691_")
	k := int64(map[string]int{"NONCOMMERCIAL_NET": 20, "COMMERCIAL_NET": 21, "NONREPORTABLE_NET": 22}[group])
	switch {
	case symbol == "AMEX:SPY" || symbol == "TVC:SPX":
		for _, b := range s.f.bars {
			if draw(b.T, 5)%8 != 0 {
				add(priceBar(b.T, 400+float64(draw(b.T, 6)%1000)/10, 400+float64(draw(b.T, 7)%1000)/10, 1000))
			}
		}
	case isCOT && k > 0:
		week := 0
		for _, b := range s.f.bars {
			if _, w := time.UnixMilli(b.T).In(s.f.env.Loc).ISOWeek(); w != week {
				week = w
				v := float64(draw(b.T, k) - 500_000)
				add(priceBar(b.T, v, v, 0))
			}
		}
	case isOwn && s.f.name == "synth_1h":
		for _, b := range s.f.bars {
			d := func(k int64) int64 { return draw(b.T, k) }
			switch crypto {
			case "OI":
				if d(8)%6 != 0 {
					add(priceBar(b.T, float64(5000+d(9)%1000), float64(5000+d(10)%1000), 0))
				}
			case "FUNDING":
				if b.T/hourMs%8 == 0 {
					v := float64(d(11)%21-10) / 10_000
					add(priceBar(b.T, v, v, 0))
				}
			case "LIQ_LONG", "LIQ_SHORT":
				v := float64(d(int64(len(crypto))) % 100_000)
				add(priceBar(b.T, v, v, 0))
			case "LSR_ACCOUNTS", "LSR_TOP_ACCOUNTS", "LSR_TOP_POSITIONS", "LSR_TAKER":
				v := 0.5 + float64(d(int64(len(crypto)))%200)/100
				add(priceBar(b.T, v, v, 0))
			case "MARK", "INDEX":
				v := b.C * (1 + float64(d(int64(len(crypto)))%21-10)/10_000)
				add(priceBar(b.T, v, v, 0))
			}
		}
	}
	if len(out) == 0 {
		return nil, info, pine.ErrNoSymbol
	}
	return out, info, nil
}

// economy has a number out of the figure's name and the month, out on the 12th.
func (s source) economy(q pine.ValueQuery) (out []pine.Value) {
	if q.Symbol != "US" && q.Symbol != "CN" {
		return nil
	}
	first := time.UnixMilli(s.f.bars[0].T).In(s.f.env.Loc)
	for i := 0; ; i++ {
		t := time.Date(first.Year(), first.Month()+time.Month(i), 12, 0, 0, 0, 0, s.f.env.Loc).UnixMilli()
		if t > s.f.bars[len(s.f.bars)-1].T {
			return out
		}
		v := float64(i * i % 17)
		for _, c := range q.Field {
			v = v*3 + float64(c)
		}
		out = append(out, pine.Value{T: t, V: v / 100})
	}
}

// coin has a number out of the figure's name and the day, out at 6:00 of the next.
func (s source) coin(q pine.ValueQuery) (out []pine.Value) {
	first := time.UnixMilli(s.f.bars[0].T).In(s.f.env.Loc)
	for i := 0; ; i++ {
		t := time.Date(first.Year(), first.Month(), first.Day()+i, 6, 0, 0, 0, s.f.env.Loc).UnixMilli()
		if t > s.f.bars[len(s.f.bars)-1].T {
			return out
		}
		out = append(out, pine.Value{T: t, V: float64(1000*len(q.Field) + i*i%97)})
	}
}

// Values has the dividends and some figures of the statements of stock_1d: one each 91
// days, from 10 (20 for the statements) days after the first bar's day.
func (s source) Values(_ context.Context, q pine.ValueQuery) ([]pine.Value, error) {
	if q.Kind == "economic" {
		return s.economy(q), nil
	}
	if q.Kind == "financial" && strings.HasPrefix(q.Field, "COIN_") && q.Period == "D" {
		return s.coin(q), nil
	}
	if s.f.name != "stock_1d" || q.Symbol != s.f.env.Ticker {
		return nil, pine.ErrNoSource
	}
	first := time.UnixMilli(s.f.bars[0].T).In(s.f.env.Loc)
	last := s.f.bars[len(s.f.bars)-1].T
	var out []pine.Value
	for i := 0; ; i++ {
		late := 10
		if q.Kind == "financial" {
			late = 20
		}
		t := time.Date(first.Year(), first.Month(), first.Day()+late+91*i, 0, 0, 0, 0, s.f.env.Loc).UnixMilli()
		if t > last {
			return out, nil
		}
		base := map[string]float64{"TOTAL_REVENUE": 90e9, "TOTAL_DEBT": 110e9, "EARNINGS_PER_SHARE_DILUTED": 1.5, "DILUTED_SHARES_OUTSTANDING": 15e9}[q.Field]
		grows := map[string]float64{"EARNINGS_PER_SHARE_DILUTED": 0.01, "DILUTED_SHARES_OUTSTANDING": -1e6}[q.Field]
		if grows == 0 {
			grows = 1e8
		}
		quarter := func(i int) float64 { return base + float64(i*i)*grows }
		switch year := quarter(i) + quarter(i-1) + quarter(i-2) + quarter(i-3); {
		case q.Kind == "dividends" && q.Field == "gross":
			out = append(out, pine.Value{T: t, V: 0.2 + 0.01*float64(i)})
		case q.Kind != "financial" || base == 0:
			return nil, pine.ErrNoSource
		case q.Period == "FQ", q.Field == "DILUTED_SHARES_OUTSTANDING":
			out = append(out, pine.Value{T: t, V: quarter(i)})
		case q.Period == "TTM" && i >= 3, q.Period == "FY" && i%4 == 3:
			out = append(out, pine.Value{T: t, V: year})
		}
	}
}
