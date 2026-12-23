package stats

import (
	"math"
	"time"

	"chartwick/internal/provider"
)

// Figures are what the daily bars of a stock say of its last day: the columns
// of the screener. NaN is a value the bars are too few for. The lengths are
// those the scripts of the library begin with.
type Figures struct {
	Rating, Averages, Oscillators float64 // -1 to 1

	RSI, Stochastic, CCI, ADX, Momentum, AO float64
	MACD, MACDSignal, MACDHist              float64

	// The close against an average, percent of the average.
	SMA20, SMA50, SMA200, EMA20, EMA50, EMA200 float64
	Cross                                      float64 // the average of 50 against that of 200

	// Where the close is between the bands, 0 at the lower and 100 at the
	// upper one; the width is in percent of the middle.
	Bollinger, BollingerWidth, Keltner float64
	ATR, ATRPercent                    float64

	Week, Month, Quarter, Half, YTD, Year float64 // the change, percent
	WeekSwing, MonthSwing, YearSwing      float64 // volatility, percent

	Beta float64 // of a year, against the index; it takes YearBeta

	// Shares and their worth traded in the last 5 and 21 bars.
	WeekVolume, MonthVolume, WeekTurnover, MonthTurnover float64

	// NewHigh is of how many days, with the last one, its high is the highest:
	// 20 and more is a new high of 20 days.
	NewHigh, NewLow float64

	// Candles are the patterns by their place in Patterns; Lean is how many
	// more of them are bullish than bearish.
	Candles uint64
	Lean    float64
}

// FiguresOf works them out of daily bars, oldest first, whose T are midnights
// UTC of their dates. over is whether the last one's session has ended.
func FiguresOf(bars []provider.Bar, over bool) Figures {
	n := len(bars)
	f := Figures{Candles: Candles(bars), Beta: nan}
	for i, p := range Patterns {
		if f.Candles>>i&1 == 1 && p.Code < neutral {
			f.Lean += float64(vote(p.Code > 0, p.Code < 0))
		}
	}
	h, l, c := make([]float64, n), make([]float64, n), make([]float64, n)
	for i, b := range bars {
		h[i], l[i], c[i] = b.H, b.L, b.C
	}
	last := at(c, 0)

	r := Rate(bars)
	f.Rating, f.Averages, f.Oscillators = r.Rating, r.Averages, r.Oscillators
	if n < 2 { // nobody can vote
		f.Rating, f.Averages, f.Oscillators = nan, nan, nan
	}
	from := func(list []Vote, into map[string]*float64) {
		for _, v := range list {
			if p := into[v.ID]; p != nil {
				*p = nan
				if v.Value != nil {
					*p = *v.Value
				}
			}
		}
	}
	from(r.Votes.Oscillators, map[string]*float64{"rsi": &f.RSI, "stochastic": &f.Stochastic, "cci": &f.CCI, "adx": &f.ADX, "momentum": &f.Momentum, "ao": &f.AO, "macd": &f.MACD})
	var s50, s200 float64
	from(r.Votes.Averages, map[string]*float64{"sma20": &f.SMA20, "sma50": &s50, "sma200": &s200, "ema20": &f.EMA20, "ema50": &f.EMA50, "ema200": &f.EMA200})
	above := func(a, b float64) float64 { return 100 * (a/b - 1) }
	middle := f.SMA20
	f.SMA20, f.SMA50, f.SMA200 = above(last, middle), above(last, s50), above(last, s200)
	f.EMA20, f.EMA50, f.EMA200 = above(last, f.EMA20), above(last, f.EMA50), above(last, f.EMA200)
	f.Cross = above(s50, s200)

	macd := minus(ema(c, 12), ema(c, 26))
	f.MACDSignal = at(ema(macd, 9), 0)
	f.MACDHist = f.MACD - f.MACDSignal

	f.Bollinger, f.BollingerWidth = nan, nan
	if n >= 20 {
		var sq float64
		for _, v := range c[n-20:] {
			sq += (v - middle) * (v - middle)
		}
		band := 2 * math.Sqrt(sq/20)
		f.Bollinger, f.BollingerWidth = position(last, middle, band), 200*band/middle
	}
	tr := make([]float64, n)
	for i := range tr {
		tr[i] = h[i] - l[i]
		if i > 0 {
			tr[i] = max(h[i], c[i-1]) - min(l[i], c[i-1])
		}
	}
	f.Keltner = position(last, at(ema(c, 20), 0), 2*at(wilder(tr, 10), 0))
	f.ATR = at(wilder(tr, 14), 0)
	f.ATRPercent = 100 * f.ATR / last

	x := &history{bars: bars, dates: make([]time.Time, n), over: over}
	for i, b := range bars {
		x.dates[i] = time.UnixMilli(b.T).UTC()
	}
	f.Week, f.Month, f.Quarter, f.Half, f.YTD, f.Year = nan, nan, nan, nan, nan, nan
	spans := map[string]*float64{"1W": &f.Week, "1M": &f.Month, "3M": &f.Quarter, "6M": &f.Half, "YTD": &f.YTD, "1Y": &f.Year}
	for _, s := range x.spans() {
		if p := spans[s.ID]; p != nil {
			*p = above(last, s.Base)
		}
	}
	swings := x.swings()
	for into, v := range map[*float64]*float64{&f.WeekSwing: swings.Week, &f.MonthSwing: swings.Month, &f.YearSwing: swings.Year} {
		*into = nan
		if v != nil {
			*into = 100 * *v
		}
	}
	f.WeekVolume, f.WeekTurnover = traded(bars, 5)
	f.MonthVolume, f.MonthTurnover = traded(bars, 21)
	f.NewHigh, f.NewLow = nan, nan
	if n > 0 {
		f.NewHigh = reach(n, func(i int) bool { return h[i] < h[n-1] })
		f.NewLow = reach(n, func(i int) bool { return l[i] > l[n-1] })
	}
	return f
}

// traded sums up the last n bars; it is not known when there are fewer, or one
// has no volume told.
func traded(bars []provider.Bar, n int) (shares, worth float64) {
	if len(bars) < n {
		return nan, nan
	}
	for _, b := range bars[len(bars)-n:] {
		if !(b.V > 0) {
			return nan, nan
		}
		shares += b.V
		worth += b.V * b.C
	}
	return shares, worth
}

// position is where v is between the bands around middle, 0 to 100 percent.
func position(v, middle, band float64) float64 {
	if !(band > 0) {
		return nan
	}
	return 50 + 50*(v-middle)/band
}

// reach is how many of n bars, with the last one, are in a row beaten by it.
func reach(n int, beaten func(i int) bool) float64 {
	i := n - 1
	for i > 0 && beaten(i-1) {
		i--
	}
	return float64(n - i)
}
