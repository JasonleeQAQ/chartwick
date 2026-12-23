# Data sources

What a running server asks, without an account or a key. "Official" means that the operator describes the interface for the public; the others
are addresses that the operators' own pages use. We found no terms for most of them, which is no permission: **who runs the program has to keep to
the terms of each provider.** Any of them can change, slow down or refuse at any time.

## Bars and quotes

| Source | What | Official |
|---|---|---|
| Yahoo Finance (`query1`, `query2.finance.yahoo.com`) | first choice for shares, funds, indices, futures and currencies | no |
| Sina (`hq.sinajs.cn`, `stock.finance.sina.com.cn`, …) | stands in for Yahoo; quotes and volume of US shares, before and after hours too | no |
| Naver (`api.stock.naver.com`, `polling.finance.naver.com`, …) | indices, VIX (15 minutes late), Korean shares | no |
| Tencent (`qt.gtimg.cn`, `web.ifzq.gtimg.cn`) | daily bars, a second opinion on dividends and market values | no |
| Eastmoney (`push2`, `push2his`, `datacenter-web.eastmoney.com`, …) | Chinese shares, dividends | no |
| Binance, Bitstamp, Bybit, Bitget, MEXC, Hyperliquid, Deribit | coins: bars, streams, order books, open interest, funding | yes, under each exchange's terms |
| Cboe (`cdn.cboe.com`), NSE (`nsearchives.nseindia.com`), biquote.io | history of volatility indices, Indian shares, currencies | no |

Where two sources stand in for each other the server says on the chart which it is and how late. Yahoo answers many data centres with 429; from
such an address the program runs on the others. Dividends are taken where two of three sources agree, otherwise the mark says that they differ.

## Tables, companies, calendars

| Source | What | Official |
|---|---|---|
| Nasdaq Trader (`nasdaqtraded.txt`) | list of US shares and funds, weekly | yes |
| SEC (`data.sec.gov`) | reports, figures and earnings of US companies; at most ten requests a second | yes, public domain |
| CoinGecko (`api.coingecko.com`) | table of coins | yes, with limits for use without a key |
| Wikipedia (`en`, `zh`) | the first words on a company, with a link | yes, CC BY-SA 4.0 |
| Eastmoney | company profiles, dividend calendar | no |
| Google News and Yahoo RSS | headlines with links, no texts | feeds for readers |
| Nasdaq (`api.nasdaq.com`) | dates of earnings and dividends where it answers | no |
| Wallstreetcn, ForexFactory's file of the week | economic calendar | no |
| US Bureau of Labor Statistics (`api.bls.gov`) | economic series for scripts | yes, public domain |
| US Treasury | yields | yes, public domain |
| CFTC (`publicreporting.cftc.gov`) | commitments of traders | yes, public domain |
| DuckDuckGo's icon service, Wikimedia Commons | logos, see [THIRD-PARTY.md](THIRD-PARTY.md) | |

## How it asks

- Only what somebody looks at, an alert needs or a table has to keep up; answers are kept in `data/cache`. Each host has a pause between two
  requests, and after a refusal the server rests, longer each time.
- Requests of the server's own parts name themselves `chartwick/1.0`. The market package of OpenBar sends a browser's name
  (`Mozilla/5.0 …`) to some sources, as it did before.
- A price kept as "yesterday's close", a market value or a ratio that two sources contradict is left empty or marked; the page says why.

`sectors.txt`, `ciks.txt`, `articles.txt` and `marks.txt` are made by the scripts in `scripts/` and are in the program; each names its day.
