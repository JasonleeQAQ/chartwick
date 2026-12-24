# Portfolios: rules and formulas

What `server/internal/portfolio` works out, and why. The routes are in [API.md](API.md#portfolios).

## Amounts

- Numbers are entered and stored as decimal texts. The server adds and multiplies them as whole numbers of units of 10⁻²⁴ (`Dec`). An entered number
  has 10 decimals at most, so quantity × price is exact and a sum does not depend on its order. Only a converted amount, a share of a cost and an odd
  split are rounded, at the 24th decimal.
- The sale that closes a holding takes all of the cost that is left, so nothing stays behind.
- Prices, returns and everything drawn are ordinary floating-point numbers. Rounding to cents is done only where a figure is shown.

## Transactions

- They count in the order of their days; on one day splits first, then in the order they were entered.
- Average cost: a purchase adds quantity × price + fee, a sale takes the same share of the cost as of the quantity. The realised gain is what the sale
  brought in, less its fee and that cost.
- Of a sale of more than is held only what is held counts, with the whole fee. The transaction is marked. Nothing becomes a short sale by itself: owned
  and owed shares of a symbol are two holdings.
- A short sale is counted as if what it brought in were set aside beside it: put in B = quantity × price − fee, value 2B − what buying back costs. So it
  can be added up with the others, and its gain is right. The return on it assumes a deposit as large as the sale.
- A dividend is entered as a whole amount; its fee is the tax. While only a short holding is there it is paid, not received.
- A split multiplies the quantity and leaves the cost. One that would leave 10¹⁵ shares or more, or less than 10⁻¹⁵, does not count.
- A future counts with its contract size, as if it were paid in full.
- **Cash.** With it, deposits and withdrawals are what comes in and goes out, and trades move money between cash and holdings. Without it every purchase
  is money that comes in and every sale and dividend money that goes out. `auto` counts it once a deposit or a withdrawal is entered.

## Prices

- Daily closes, adjusted for splits only and multiplied back by the splits after a day, so that they fit the shares of that day. For symbols whose prices
  cannot be had without the dividends taken out, `lowered` says so: their older values are a little too low.
- On a day without a price the last close stands for up to 10 days, which are weekends and holidays. Beyond that the days are listed in `gaps`, with what
  stood in: the last close, or the last price that was paid if that is newer or the only one.
- A removed portfolio stays on the server for 30 days: "Recently deleted…" in the menu of a portfolio, or on the empty page, brings it back.
- The pairs begin about two years back. Before a pair's first close the reference rates of the European Central Bank hold, the last one
  before a day that has none (`rates[].older` is the first day of the pair, and the page says both). It is one public file of all days since 1999, asked
  for only when a portfolio needs it, kept in `cache/fxrates` and not asked for again for 300 days; after a failure not for an hour, then two, up to a day.
- Another currency is converted with the close of its pair with the dollar on that day (`rates` names the pairs), or with the rate that was entered. Where
  there is no pair (KRW, INR, BRL, SGD) the last rate that was entered holds, and without any the transaction does not count. When a pair has had no close
  for more than 10 days, those days are in `gaps` too, under the name of the pair.
- Closes are asked for again only after the market has traded, 50 seconds later at the earliest and later with many symbols; otherwise after 6 hours.

## Files

An export as CSV holds every transaction with its numbers as they were entered, and the settings of the portfolio, and can be imported again without loss. Splits
and dividends that were left out (`skip`) are not in it and are offered again then; a backup has them too.

## Figures

V is the value at the end of a day, in and out what came in and went out on it.

| | |
|---|---|
| Time-weighted return | ∏ (V + out) / (V before + in) − 1. What comes in is there when the day begins, what goes out leaves when it ends |
| Money-weighted return | the rate r at which Σ flow · (1+r)^(−days/365) = 0, with the value at the beginning as paid in and that at the end as paid out; found by bisection in ln(1+r), the root next to 0. Shown for the span: (1+r)^(days/365) − 1 |
| A year | (1+return)^(365/days) − 1, only from 365 days on |
| Volatility | sample standard deviation of the daily returns × √252, or √365 where something is traded at weekends; from 20 returns on. Days on which nothing held was traded are left out |
| Sharpe ratio | (mean daily return × 252 − risk-free rate) / volatility |
| Drawdown | the deepest fall of the chained returns from their peak, so money taken out is no loss |
| Benchmark | close / close before the first day, in the currency of the portfolio where there is a rate; with dividends where the source has them. An index such as the S&P 500 is one of prices only |

These are the definitions of the CFA Institute's GIPS standards (time-weighted with daily valuation) and of Sharpe (1994).
When nothing of one's own is left (more owed than owned) no return can be told: `broken` is the first such day.

## Check

`check/reference.py` works out four made-up portfolios (with and without cash, three currencies, a coin, a split, short sales; 65 to 85 transactions over
19 months) in another way: fractions, a replay from the first transaction for every day, a fund that issues units, bisection with 60 digits. It needs only
Python. `go test ./internal/portfolio -run Reference -v` compares: values, costs and gains are the same to the last digit, the returns differ by 3·10⁻¹⁵
at most and the Sharpe ratio by 1.1·10⁻¹⁴.
