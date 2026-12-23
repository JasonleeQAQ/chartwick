# What comes from OpenBar

`upstream/` has parts of [OpenBar](https://github.com/margbug01/OpenBar) by margbug01, version 0.20.0, commit
`b68946d5ba1511a5af37ccfa6ce79786f108f356`, under the MIT License (`upstream/LICENSE`):

| Folder | What it is |
|---|---|
| `work/pine` | the Pine Script compiler and runtime |
| `work/market` | market data sources, intervals, symbol search |
| `work/lang` | messages in two languages |
| `work/indicators` | two scripts, `smc.pine` and `chan.pine`; the catalog marks them "OpenBar" |

The rest of OpenBar, its desktop window above all, is not here. The Go module keeps its name `candle`, and names and comments in it are the
author's, so that a newer version can be compared and merged. `upstream/licenses` is as OpenBar ships it and also lists packages of the desktop
program that are not used here.

Ported to TypeScript, as algorithms: chart types (`charttypes.go` → `web/src/chart/transforms`), volume profile and anchored VWAP
(`vpvr.go`, `avwap.go` → `web/src/chart/profile`). Bar replay and paper trading follow ideas of `replay*.go`, `paper.go` and `position.go`.

## What was changed in it

**`work/pine`**
- A run can be cancelled and has budgets of steps, array elements and kept numbers, so that a script cannot hold the server.
- Much of the language was added or corrected: versions 1 to 5 beside 6, types, enums, maps, matrices, libraries, `varip`, history of
  expressions, `request.*` for other symbols, smaller bars, dividends, splits, earnings, figures of reports and economic series.
- A strategy's broker: order types, OCA groups, margin, commissions, slippage, the bar magnifier, all properties of `strategy()`, trades and
  statistics.
- Wrong arguments get a warning or an error with line and column; messages are in English and Chinese.
- Work on speed and on the memory that a run keeps; a limit on what a script holds at a time.
- `calc_on_every_history_tick`, `calc_bars_count`, patterns of numbers and times. Where the reference is silent, the notes of measurements in
  [PyneCore](https://github.com/PyneSys/pynecore) 6.18.1 (Apache-2.0) were read for facts; no code of it is here.
- `ta.percentrank`, `ta.bbw`, `ta.mfi` and `ta.hma` follow the definitions more closely and can give slightly other values than OpenBar's.
- `barstate.isrealtime` and `ishistory` tell bars that were followed as they traded from those of the past.
- `bands` in `libs/ta.pine` (Supertrend) was written anew.

**`work/market`**
- More sources stand in for one that refuses (`backup*.go`): Sina, Naver, Tencent and Eastmoney for US shares, indices, futures and currencies,
  with the session that runs, dividends and splits compared between sources, and a word on how late the data are.
- For hours after the close Yahoo lists the day without its close; the close is then taken from the price above the table, if that is of the same day.
- A finished day that Yahoo lists without prices is asked of the others.
- Order books of the crypto exchanges, the range of 24 hours in their lists, the change of many pairs in the last hours.
- Lists and answers of the exchanges are read row by row and have limits; a redirect to another site is not followed.
- Naver, Sina and Tencent stand in for the Dow, the Nasdaq Composite, the FTSE 100, the dollar index, the Ibovespa and the Sensex.
- Quotes of many US shares have the last trade outside the regular hours; quotes of many shares of Hong Kong, China and Tokyo (`tencent_abroad.go`).
- `tvscan.go`, which nothing used, is left out; so are tests on recorded answers of data sites, and the recordings.

**`work/lang`** has the messages that belong to these changes. Where the engine speaks of the program, the name is Chartwick; one sentence about a tool server of the desktop program is gone.
