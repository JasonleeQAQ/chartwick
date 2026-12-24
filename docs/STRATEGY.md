# Strategy tester

What a `strategy()` script would have done on past bars. Everything is simulated on this server: no order, account or broker is involved and nothing leaves it.
Routes and JSON: [API.md](API.md#strategy-tester). The engine: [PINE-SUPPORT.md](PINE-SUPPORT.md) and `upstream/work/pine/README.md`.

## Where things are

| | |
|---|---|
| `upstream/work/pine/broker*.go`, `strat*.go` | orders, fills, margin, statistics of a run |
| `server/internal/indicators/strategy_props.go` | properties over the script's, account currency |
| `strategy_stats.go`, `strategy_detail.go` | the figures below, series, periods, notes |
| `strategy_jobs.go`, `strategy_optimize.go` | long ranges and grids of inputs, as jobs |
| `strategycheck/` | a second implementation in Python, see [The check](#the-check) |
| `web/src/features/strategy/` | the panel, the marks on the chart, menus, files |
| `web/src/app/later.ts` | registers marks, legend values, commands and menus after the first bars; the panel's code comes when it is opened |

The chart's own run carries its orders and a summary (legend, marks). The full report is asked for only while the panel is open.
A range other than "Bars on the chart" is a job of its own; the marks on the chart stay those of the chart's bars, and a trade that is clicked is drawn by itself.

## How orders fill

- The script runs at the close of each bar; its market orders fill at the next open, or at that close with "Fill orders on bar close".
  The platform's "order execution delay" knows the same two, "one tick" and "none" (support page 43000786181; that they mean this is inferred): there is no second setting.
- Inside a bar the price is taken to go open → nearer extreme → farther extreme → close. With the **bar magnifier** it follows bars of a smaller interval where
  the source has them. The report says for how many of the bars that had orders or a position this was so; for the others the path is assumed.
- Slippage makes market and stop orders worse by whole ticks. A limit order fills at its price or better, and with "Verify price" only when the price goes that far beyond.
- Prices are always those of real bars, also on Heikin Ashi, Renko and other drawn chart types. That is why there is no switch for it (`strategy-replay` compares the orders on three of them).
- "On every tick" concerns the bar still going on. Past bars are calculated once, at their close.
- An account that cannot cover the margin of an order refuses it; one that can no longer cover its position closes four times what is missing.
- Another account currency converts at the daily closes of the pair, each from the end of its day. USDT, USDC and other dollar coins count as dollars.

## Alerts on fills

"Add alert" in the strategy's menu opens the alert editor on the order fills of the strategy. The alert runs the script by itself on the server, with the inputs **and the
properties** the strategy has at that moment: capital, currency, order size, commission and all the rest. Like the inputs, they stay with the alert. When the properties of the
strategy are changed afterwards, the Properties tab says how many alerts are judged with other ones and gives them the present ones at a click.

One difference remains: an alert runs over the newest 1,000 bars, a chart over those it has loaded. Orders sized by the equity can therefore have another quantity, because the
account has another past. The alert editor says so below the trigger.

## In a replay

Nothing at or after the replay's time is shown or used, by the report, the marks, the deep backtest or the optimiser. The bar still going on counts as far as it has come; bars
of other sizes, the bar magnifier and the rates of an account currency must have ended by then. When a replay begins or goes back, the report, the picked trade and the
optimiser's runs that knew more go at once. The report of the chart follows each step; a deep backtest is run again only on request or when the replay goes back.
"Replay from here" in the menu of a trade or an arrow makes the bar of the entry, or of the fill, the last one.

## Figures

"Inferred" marks a definition that public documentation does not state exactly; the formula here is ours. The numbers are support pages of the platform whose
language the scripts are written in (`/support/solutions/<number>`). "Measured" are facts from the notes of PyneCore 6.18.1 (Apache-2.0, read for facts only), whose authors
compared with that platform's reports bar by bar.

| Figure | Definition | Source |
|---|---|---|
| Net profit | sum of the closed trades after commission; % of the initial capital. `strategy.netprofit` in a script has the fee of an open entry taken off already, `strategy.openprofit` then not | the variables: measured |
| Open P&L | of the open position at the last price, less the commission paid for it | |
| Gross profit, gross loss | sums of the trades above and below 0 | |
| Profit factor | gross profit / gross loss | |
| Percent profitable | winning / closed trades. A partial exit makes a trade of its own | |
| % of a trade | profit / (entry price × quantity + the entry's commission) | measured |
| Outliers | trades more than 3 standard deviations from the mean | inferred |
| Run-up, drawdown of a trade | the price's extremes while it is open, times the quantity, less the entry's commission; they include the market price at the fill, so slippage counts | the commission: measured |
| Buy and hold | the whole initial capital in the symbol from the first trade on, no commission | 43000681691 |
| Max drawdown | from the most the capital with all closed trades has been to the least the account was worth after it, inside bars too. Profit that was open and never taken does not lift the peak. % of that peak. Also `strategy.max_drawdown` and what `strategy.risk.max_drawdown` goes by | 43000681690; the %: measured |
| Max run-up | from the least the account was worth at an entry to the most after it, inside bars too; % of the upper end | measured |
| ... at bar closes, average, length | on the equity at bar closes, open profit included, so it can be the larger one; the mean of all phases from a peak to its recovery; calendar days | ours; what the platform's "close-to-close" goes by (43000773376) is not read yet |
| Run-ups at bar closes | the same, from a low; the largest in % of its upper end, the average in % of the low | ours |
| CAGR | (equity / capital)^(365.25 days / length) − 1 | year length inferred |
| Average, largest margin | the margin in use at each close, over all bars | average over all bars inferred |
| Margin efficiency | net profit / average margin | inferred |
| Account size required | max drawdown (inside bars) + largest margin | inferred |
| Return on account size | net profit / account size required | 43000772917 (its title) |
| Sharpe | (mean monthly return − risk-free rate / 12) / standard deviation of the monthly returns; not annualised | 43000681694 |
| ... the return of a month | what the trades closed in it (UTC) made, over the capital with all closed before it; a position still open counts to the last month. From the month of the first entry, or the next when nothing closed in it; a month without a trade is 0 | measured |
| Sortino | the same over the deviation below the risk-free rate / 12, taken over all months | 43000681697; that the target is this rate: 43000756110, measured |
| ... in tests under 60 days without two such months | the equity day by day in place of months; the platform shows none | ours |

A figure that has no value is `null` with its reason (no losing trades to divide by, too short a time, …), never 0 or infinity. The panel shows a dash with the reason.

## Limits

| | |
|---|---|
| Bars of a test | 200,000, the last of the range; up to 1,000 more before it to warm up on |
| Memory of a run | 80 MB, found with a trial run; a script that needs more is tested on fewer bars, and the report says so |
| Orders of a run | 250,000 filled, 10,000 waiting at the same time; a script beyond that ends with an error that says so |
| Trades listed | 9,000 on the chart, 50,000 in a job; the figures count all |
| Optimiser | 4 inputs, 1,000 runs, 20 million bars in all |
| Jobs | one at a time, 4 waiting, 10 minutes each; stopped 90 seconds after the page has gone; the last 3 results are kept for 15 minutes; all are gone when all sessions are logged out or the password is changed |
| Beside the charts | a job takes one of the four places for runs and never more; it is stopped when the process has more than 250 MB in use and it keeps 96 MB of them or more, while a chart's run keeps its usual limit; a fault of the engine ends the job only |

Measured: a test of 200,000 bars holds 135 MB at the most, its bars included (`TestDeepMemory`, which fails above 270). The offline server, with 85,891 minute bars,
7,089 trades and a grid of 400 runs one after the other, never had more than 176 MB resident.

## The check

`server/internal/indicators/strategycheck/reference.py` is a second broker in Python that shares no code with the engine. It replays eight strategies
(market orders and reversal, percent of equity with commission and slippage, limit brackets, stop breakouts, stop-limit, trailing exits, pyramiding, margin calls,
partial exits) on two series (daily AAPL, made-up hours) and works out every trade and every statistic. `go test ./internal/indicators -run Reference` compares.

Result: 16 runs, 5,126 trades, 79,738 numbers, all within the limit of 1e-9 relative; the worst error is 4.9e-10 (margin of the stop breakout on the hourly bars).
The check found two faults of the engine: levels in ticks missed by a binary fraction, and an excursion that left out the price at a slipped fill
([UPSTREAM.md](UPSTREAM.md)). The reference's own rounding and its look at the price after a fill were put right in the same step.

What this cannot show: both have the same author and follow the same reading of the public documentation, so a misreading would be in both. No run of the original platform was available to
compare with. That was so once: before 0.9 both took the deviation of Sortino from 0, the peak of the drawdown from open profit too, and the months from the equity. The example
of page 43000681690 is a test of its own now (`TestDrawdownOfTheHelpPage`).
