# Changes

The newest version is at the top. Dates are year-month-day.

## 0.4.0 - 2026-12-24

### New

- Closed charts come back: undo after closing a chart or choosing a smaller layout brings it back with its drawings. Undo covers symbols, intervals, links between charts and replaced templates too
- Alerts on a move of so many percent either way, on any level of a Fibonacci drawing, on anchored VWAP, on what enters or leaves a saved screen; one message for many that fire at once, and one for what fired in a quiet time
- Stock splits: prices of alerts are converted, and the chart offers to convert drawings
- Portfolios: transactions out of paper trading, what comes soon (earnings, dividends), groups and more columns
- Paper trading: pairs of orders of which one cancels the other, dividends, the order drawn on the chart before it is sent
- Replay has an account of its own and goes one bar back; options are drawn with up to eight legs
- Screener beside the chart; calendars of announced splits, new listings and price targets; policy rates of 12 central banks, each asked itself
- Search by Chinese name, pinyin and ISIN; gold, silver, platinum and palladium against the dollar, EUR/CNY and EUR/CNH, and Bitget's pairs in every search
- 10 more indicators, 239 in all; Pine Script tables and small charts below the chart, types and comments in the editor
- Two devices at the same time: layouts and drawings are merged, and what was changed without a connection is sent later
- Phone: menus on a long press, one cross while drawing, Back closes a menu or takes back a point before it leaves the page

### Changed

- **Figures of strategies follow the published definitions**: drawdown, Sharpe, Sortino and the percentage of each trade can differ from 0.3.0.
- **The long and short tools count the value of a point of a future.** Who had set the quantity to 20 for that sets it back to 1.
- An indicator called inside `if` counts only the bars on which it was called.
- Volumes before a split are counted in the shares of today, those of indices in shares.
- The page asks for the layout and the bars at once when it starts, so that the first chart is there sooner.

### Repaired

- Opens, highs and lows of shares between 5 minutes and 4 hours could be a little off, as one source writes closes for them; now they are made of its shorter bars where it has them.
- Futures of the CME could open their day at the close of the day before.
- An alert could fire at the turn of a day for a price of the day before (currencies, coins, shares outside the US).
- After a lost connection the last bar could keep an older price, and bars could be missing in between.
- A chart that stays open for days no longer grows without end.
- Found by JasonleeQAQ ([pull request 1](https://github.com/mjykxz17/chartwick/pull/1)): requests of more than 1,000 bars that Bitget refuses, searches in Chinese that Yahoo refuses, minutes of currencies from Sina, a chart that was empty after a reload with a scale set by hand,
  a countdown that could not be read on light candles. The metals, Bitget in every search and the early requests are ideas and in part code of the same pull request.

## 0.3.0 - 2026-12-24

### New

- News page: by market, watchlist, symbol and words, with flows you can save, and marks on the time axis. At first only central banks and filings of US companies; the papers with `CHARTWICK_NEWS=true`
- Alerts on figures of companies, reports, filings, news and the levels of volume and market profiles; quiet times and presets
- Drawings of options and of the expected move, worked out from a model, not from quotes
- Market breadth and six more indicators; on-chain figures of coins, off until turned on
- Screener: conditions such as "crosses above" an average, small charts, settings of the display, names found in English and Chinese
- Bars of seconds for coins of Binance, futures without the jumps between contracts, settings of an indicator beside the chart, tables of scripts below it
- Bars of a minute can be kept day by day, with `CHARTWICK_KEEP_MINUTES=true`; the chart says how far back a source goes
- Menus on a right click where there were none; deleted portfolios and scripts can be brought back for 30 days
- Pine Script: errors name the missing or wrong argument, `calc_on_every_history_tick`, `calc_bars_count`, collections in `varip`

### Changed

- **Headlines about a symbol are off until `CHARTWICK_NEWS=true`**: in its details, as marks on the chart, in the overview and in the table of a watchlist. Before, the server asked Google News for them whenever somebody looked, and Google does not want programs there. Without the switch it does not ask Google News at all; the filings of US companies stay.

### Repaired

- A finished day that Yahoo sends without prices is taken from another source; before, the close of the day before stood in its place.
- The change of the day in the legend after a change of the symbol could be that of the symbol before.
- A script with very long chains of objects could end the whole program; there is a limit now. Only a signed-in person can run scripts.
- A backup says what it lacks; what could not be saved is sent once more before the page closes.

## 0.2.0 - 2026-12-24

### New

- Portfolios: transactions in several currencies converted at the rate of their day, returns, dividends, splits, a benchmark
- World economy: 37 figures of countries as a map, a table and lines, and an indicator that puts them on a chart
- Prices of shares of Hong Kong, China and Japan over the API; the page finds the shares by search, and has no table of them
- Pairs and pools of coins, sorting by the change in four hours; option chains of bitcoin and ether, off until turned on
- Revenue and profit by segment of US companies, off until `CHARTWICK_SEC_CONTACT` is set
- Prices outside the regular hours in the screener, conditions that compare two columns, countries of companies
- Two-step sign-in
- Docker: `docker compose up -d --build` from a clone ([docs/DOCKER.md](docs/DOCKER.md))

### Repaired

These are in 0.1.0; please update.

- What was typed in a note, or changed in a layout or a drawing, while the change before was being sent could be lost at sign-out and at a change of language.
- After a list of notes that could not be read, a new note could replace the stored one.
- The first question to the stock screener after a start could take ten seconds.
- Limits for a signed-in page: large requests, long searches in alerts, inputs of live indicators, answers of sources, redirects.

## 0.1.0 - 2026-12-23

First public version.

- Charts, drawings, layouts of 1 to 16 charts, bar replay, comparison of symbols
- A library of 221 indicators in Pine Script, each checked against an independent calculation in Python, and an editor for your own
- Strategy tester and paper trading
- Alerts that the server judges while the page is closed, push messages and webhooks
- Screener, heat map, calendars, yields, company figures and headlines
- English and Chinese, light and dark, desktop and phone
