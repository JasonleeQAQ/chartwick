# Changes

The newest version is at the top. Dates are year-month-day.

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
