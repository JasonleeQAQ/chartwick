## Technical rating

The gauge in the details of a symbol (`server/internal/stats/rating.go`) and the script `technical_ratings` give the last bar 26 votes of -1 (sell), 0 or 1 (buy).
The rating of the moving averages is the mean of 15 votes, that of the oscillators the mean of 11, the whole the mean of the two:
above 0.5 strong buy, above 0.1 buy, from -0.1 to 0.1 neutral, below -0.1 sell, below -0.5 strong sell. The rules are those of public help pages on
technical ratings. `[1]` is the bar before. A line that has too few bars votes 0.

| Vote | Buy | Sell |
|---|---|---|
| SMA and EMA of 10, 20, 30, 50, 100, 200; VWMA 20; Hull 9 | below the close | above the close |
| Ichimoku 9, 26, 52 | close > conversion > base > span A > span B, the cloud as drawn at the bar | all the other way round |
| RSI 14 | < 30 and rising | > 70 and falling |
| Stochastic 14, 3, 3 | %K and %D < 20, %K > %D | both > 80, %K < %D |
| CCI 20 | < -100 and rising | > 100 and falling |
| ADX 14 | +DI > -DI, ADX > 20 and rising | +DI < -DI, ADX > 20 and falling |
| Awesome oscillator | crosses 0 upwards, or above 0 and turns up | crosses 0 downwards, or below 0 and turns down |
| Momentum 10 | rising | falling |
| MACD 12, 26, 9 | above its signal line | below it |
| Stochastic RSI 3, 3, 14, 14 | downtrend, both lines < 20, K > D | uptrend, both > 80, K < D |
| Williams %R 14 | < -80 and rising | > -20 and falling |
| Bull and bear power 13 | uptrend, bear power < 0 and rising | downtrend, bull power > 0 and falling |
| Ultimate oscillator 7, 14, 28 | > 70 | < 30 |

The trend of two of the votes is left open by the rules: here it is the close against the EMA 50. The gauge works on the last 1,500 bars. `rating_test.go` holds the
ratings, RSI, CCI, ADX and MACD of the last 60 bars of both series against the same Python calculation (tolerance 1e-9), and that each vote goes both ways.

## Figures from daily bars

`server/internal/stats` works these out from the daily bars of the chart, with the adjustments those have.

- **Performance**: close / close of the last day at or before the same date one span earlier - 1; a 31st becomes the last day of a shorter month. YTD is
  from the last close of the year before, All from the first open there is. The same as the script `performance`.
- **Range of 52 weeks**: lowest low and highest high of the days after the same date a year earlier. **Average volume**: of the last 10 and 30 finished days.
- **Beta** over 1, 3 and 5 years: cov(r, m) / var(m), with r and m the returns of the symbol and of the S&P 500 between days on which both have a close, the running day left
  out. Where the clock of the market is more than three hours from New York (Europe, Asia, crypto) the returns are of weeks, as those of one day are not of the same time. None is given while the history is shorter than the span.
- **Volatility** of a day, week, month: mean true range / close before, of the last 1, 5, 21 days. Of a year: standard deviation (population) of the daily log returns times the root of the days in the year of returns.
- **Seasonality**: change of each month from the last close of the month before to its own last; of each day of a year from the last close of the year before,
  days counted as in a leap year. The running month is left out of the means. The same as the script `seasonality`.

### Of the stock screener (`figures.go`)

All are of the last of at most 640 days, a running day counted as it is so far. The names are those of `cols` in docs/API.md.

| Column | What it is |
|---|---|
| `rating`, `ratingAvg`, `ratingOsc` | the technical rating above. Of eight stocks the 640 days gave the same rating as the chart's eight years; `ema200` was at most 0.05 away |
| `rsi`, `cci`, `adx`, `momentum`, `ao` | RSI 14, CCI 20, ADX 14, momentum 10, awesome oscillator 5, 34, as in the scripts of those names |
| `stoch` | %K of the stochastic 14, 3, 3 (smoothed, the one that votes in the rating) |
| `macd`, `macdSignal`, `macdHist` | MACD 12, 26, 9 in dollars |
| `sma20` … `ema200`, `smaCross` | 100 * (close / average - 1); `smaCross` is 100 * (SMA 50 / SMA 200 - 1) |
| `bollPos`, `bollWidth` | (close - lower) / (upper - lower) and (upper - lower) / middle of the Bollinger bands 20, 2, times 100 |
| `keltPos` | the same place in the Keltner channel: EMA 20 ± 2 * ATR 10 |
| `atr`, `atrPct` | ATR 14 in dollars, and in percent of the close |
| `perfW` … `perfY`, `volatW`, `volatM`, `volatY` | performance and volatility as above |
| `newHigh`, `newLow` | how many days, the last one with them, have no higher high (lower low): 1 is none at all |
| `candles` | the 44 candlestick patterns of the scripts `pattern_…` that end on the last day |

`scripts/check-figures.py` works all of these but the patterns out of the same bars with code of its own: of 24 stocks, four of them on the day of a
dividend, no column was further off than 2.1e-11 (22 December 2026). The patterns are held against the scripts bar by bar (`figures_test.go`).

The volume in days before a split is of the shares of today, as the prices are. Relative volume, in the table since before, is against the mean of 10 days.
