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
  The page shows the two parts: the position with what buying it back costs, below zero, and 2B of all of them as "Set aside for shorts".
- Shares are parts of the sum of all positions by their size and of the cash there is, so that they add up to 100% with shorts and on credit too.
- What is taken over from a paper account has its dividends on the ex-date, less tax: whether they were received or paid follows from what was held then.
- Into a portfolio that is there only what it lacks is taken. An entry is known by its name (account, last reset and fill), else by the second of the
  fill, else, entered by hand, by day, quantity and price; each entry stands for one. A dividend of the same stock that was entered from a day before the
  ex-date to 60 days after stands for it, whatever its amount; the dialog names those. The starting balance is added only when it is asked for.
- The fee of a paper trade is in the currency of the account and is converted to that of the symbol at the rate the account has now.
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

## Upcoming

For every stock and fund that is held, the page asks `/api/events`, one after the other, and lists the next report (`~` where nobody has announced the day), ex-dates and splits, and the
dividends that will be paid: of those that are ex already for what was held on the evening before, also if it has been sold since. Amounts are shares × amount at the rate of today, before
tax, below zero for a short position; none is given where a split came in between or the dividend is in another currency than the shares.

"Gains" in the breakdown is the column "Whole gain" put together by group, and its part of all that was put in.

"Set the quantity held…" enters the difference as a trade of today at the last price, all of it to the last digit when it becomes 0.

## Sums and groups of the holdings

The last line, and the line of each group, add up the rows that are shown; a holding without a price is not in them, and the line says so. The day in
percent is Σ gain / Σ what it is a part of, the open gain Σ gain / Σ cost, the whole gain Σ gain / Σ put in. Of the figures of companies three have one for
the whole, over what is owned (no short positions) and has the figure: yield and beta are the mean by value, P/E is Σ value / Σ (value / P/E), without
companies that lose money.

## Files

An export as CSV holds every transaction with its numbers as they were entered, and the settings of the portfolio, and can be imported again without loss. Splits
and dividends that were left out (`skip`) are not in it and are offered again then; a backup has them too.

## Figures

Below the returns by month stand the dividends by month, less tax, each at the rate of its day; what a short position paid counts below zero. The sum is the
"Dividends" of the holdings (`TestReference`).

V is the value at the end of a day, in and out what came in and went out on it.

| | |
|---|---|
| Time-weighted return | ∏ (V + out) / (V before + in) − 1. What comes in is there when the day begins, what goes out leaves when it ends |
| Money-weighted return | the rate r at which Σ flow · (1+r)^(−days/365) = 0, with the value at the beginning as paid in and that at the end as paid out; found by bisection in ln(1+r), the root next to 0. Shown for the span: (1+r)^(days/365) − 1 |
| A year, of a holding | the same rate r of what was put into the holding and came out of it, dividends and fees included, with its value at the end; of one that was sold, up to its last transaction. Only from 365 days on (`TestReference`) |
| A year | (1+return)^(365/days) − 1, only from 365 days on |
| Volatility | sample standard deviation of the daily returns × √252, or √365 where something is traded at weekends; from 20 returns on. Days on which nothing held was traded are left out |
| Sharpe ratio | (mean daily return × 252 − risk-free rate) / volatility |
| Sortino ratio | the same over the root of the mean square of what each day is below the daily risk-free rate (days above it count as 0), × √252 |
| Beta | covariance of the portfolio's and the benchmark's returns over the variance of the benchmark's, from one close of the benchmark to the next (what a coin does at a weekend counts to Monday), in the portfolio's currency; from 20 pairs on |
| Drawdown | the deepest fall of the chained returns from their peak, so money taken out is no loss |
| Benchmark | close / close before the first day, in the currency of the portfolio where there is a rate; with dividends where the source has them. An index such as the S&P 500 is one of prices only |

These are the definitions of the CFA Institute's GIPS standards (time-weighted with daily valuation) and of Sharpe (1994).
When nothing of one's own is left (more owed than owned) no return can be told: `broken` is the first such day.

## Check

`check/reference.py` works out four made-up portfolios (with and without cash, three currencies, a coin, a split, short sales; 65 to 85 transactions over
19 months) in another way: fractions, a replay from the first transaction for every day, a fund that issues units, bisection with 60 digits. It needs only
Python. `go test ./internal/portfolio -run Reference -v` compares: values, costs and gains are the same to the last digit, the returns differ by 3·10⁻¹⁵
at most, the Sharpe and Sortino ratios by 1.7·10⁻¹⁴ and beta by 8.5·10⁻¹⁶ (beta there is the slope of the line of least squares).
