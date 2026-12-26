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
| Tencent (`qt.gtimg.cn`, `web.ifzq.gtimg.cn`) | daily bars, a second opinion on dividends and market values, tables of shares of Hong Kong, China and Tokyo | no |
| Eastmoney (`push2`, `push2his`, `datacenter-web.eastmoney.com`, …) | Chinese shares, dividends | no |
| Binance, Bitstamp, Bybit, Bitget, MEXC, Hyperliquid, Deribit | coins: bars, streams, order books, open interest, funding | yes, under each exchange's terms |
| Cboe (`cdn.cboe.com`), NSE (`nsearchives.nseindia.com`), biquote.io | history of volatility indices, Indian shares, currencies and metals | no |

Where two sources stand in for each other the server says on the chart which it is and how late. Yahoo answers many data centres with 429; from
such an address the program runs on the others. Dividends are taken where two of three sources agree, otherwise the mark says that they differ.

## Tables, companies, calendars

| Source | What | Official |
|---|---|---|
| Nasdaq Trader (`nasdaqtraded.txt`) | list of US shares and funds, weekly | yes |
| SEC (`data.sec.gov`) | reports, figures and earnings of US companies; at most ten requests a second | yes, public domain |
| SEC (`www.sec.gov`) | revenue and profit by segment, out of the reports themselves; **only with `CHARTWICK_SEC_CONTACT`**, see below | yes, public domain |
| CoinGecko (`api.coingecko.com`) | table of coins | yes, with limits for use without a key |
| CoinPaprika (`api.coinpaprika.com`) | since when a coin is traded | yes, with limits for use without a key |
| GeckoTerminal (`api.geckoterminal.com`) | pools of decentralised exchanges | yes, with limits for use without a key |
| Deribit (`www.deribit.com`) | option chains of bitcoin and ether; **off until you turn it on** in the page, which says what its terms allow | yes, for personal use |
| World Bank, OECD, Eurostat | figures of economies, see [THIRD-PARTY.md](THIRD-PARTY.md) | yes |
| Twelve central banks (`markets.newyorkfed.org`, `data-api.ecb.europa.eu`, `www.bankofengland.co.uk`, `www.stat-search.boj.or.jp`, `data.snb.ch`, `www.bankofcanada.ca`, `api.riksbank.se`, `data.norges-bank.no`, `www.cnb.cz`, `static.nbp.pl`, `api.hkma.gov.hk`, `api.bcb.gov.br`) | policy rates, once a day while somebody looks, see [THIRD-PARTY.md](THIRD-PARTY.md) | yes |
| Nasdaq Trader (`www.nasdaqtrader.com`), its feed of corporate actions | announced splits of US shares, with a link to each announcement | yes, [personal, non-commercial use only](https://www.nasdaqtrader.com/Trader.aspx?id=CopyDisclaimMain) |
| Eastmoney (`datacenter.eastmoney.com`), Naver | new listings; price targets and ratings of analysts, one company at a time | no |
| Wikipedia (`en`, `zh`) | the first words on a company, with a link | yes, CC BY-SA 4.0 |
| Eastmoney | company profiles, dividend calendar | no |
| Google News, and Yahoo's feed of headlines where Google has none | headlines on a symbol: its details, marks on the chart, overview, table of a watchlist; **only with `CHARTWICK_NEWS=true`**, see [News](#news) | feeds for readers |
| Federal Reserve, European Central Bank | their press releases on the news page | yes |
| Google News, CoinDesk, Cointelegraph, FXStreet | the news page and alerts on news; **only with `CHARTWICK_NEWS=true`**, see [News](#news) | feeds for readers |
| Coin Metrics (`community-api.coinmetrics.io`) | supply, addresses, transactions of coins; **only with `CHARTWICK_COIN_METRICS=true`** | yes, CC BY-NC 4.0 |
| DefiLlama (`api.llama.fi`) | fees, revenue and value locked; **only with `CHARTWICK_DEFILLAMA=true`** | yes, personal and non-commercial use, no copies for others |
| Nasdaq (`api.nasdaq.com`) | dates of earnings and dividends where it answers | no |
| Wallstreetcn, ForexFactory's file of the week | economic calendar | no |
| US Bureau of Labor Statistics (`api.bls.gov`) | economic series for scripts | yes, public domain |
| US Treasury | yields | yes, public domain |
| European Central Bank, Bundesbank, Bank of England, Ministry of Finance of Japan, Bank of Canada | yields, see [THIRD-PARTY.md](THIRD-PARTY.md) | yes |
| CFTC (`publicreporting.cftc.gov`) | commitments of traders | yes, public domain |
| DuckDuckGo's icon service, Wikimedia Commons | logos, see [THIRD-PARTY.md](THIRD-PARTY.md) | |

## How it asks

- Only what somebody looks at, an alert or a portfolio needs, a table has to keep up or you have turned on; answers are kept in `data/cache`. Each host has a pause between two
  requests, and after a refusal the server rests, longer each time.
- Requests of the server's own parts name themselves `chartwick/1.0`. The market package of OpenBar sends a browser's name
  (`Mozilla/5.0 …`) to some sources, as it did before.
- A price kept as "yesterday's close", a market value or a ratio that two sources contradict is left empty or marked; the page says why.

## News

Titles, papers, times and links only, no texts. Titles stay in memory, but for those that an alert has told, which are in its log. Read on 2026-12-24:

| Source | What it says | Here |
|---|---|---|
| Federal Reserve | works of the US government, public domain | on |
| [European Central Bank](https://www.ecb.europa.eu/services/using-our-site/disclaimer/html/index.en.html) | free use, unchanged and with the ECB named | on |
| SEC, `data.sec.gov` | public domain, at most ten requests a second | on |
| Google News | the feed: only for "a personal feed reader for personal, non-commercial use"; its robots.txt does not allow `/rss` to programs | off everywhere, in the details of a symbol too (they asked it in 0.1.0 and 0.2.0) |
| Yahoo, `feeds.finance.yahoo.com` | we have not read its terms; it only stands in for Google News for US shares | off |
| [Cointelegraph](https://cointelegraph.com/terms-and-privacy) | personal, non-commercial use; no "automated scraping" without permission. It offers the feed itself | off |
| CoinDesk | the page of its terms refused to be read; robots.txt allows the feed | off |
| FXStreet | the page of its terms was not found; robots.txt allows the feed | off |

`CHARTWICK_NEWS=true` (or `-news`) turns the last five on: at most every ten minutes for a market or symbol, with a pause between two requests, and **also at night while an alert waits
for news**. Without it such an alert hears of filings and central banks only, the details of a symbol have no headlines, and no request goes to `news.google.com`, in English or in Chinese:
`server/internal/app/papers_test.go` watches over that.

## Bars of a minute, kept

The sources give few of them: Sina about 1,000 bars, Yahoo seven days. With `CHARTWICK_KEEP_MINUTES=true` (or `-keep-minutes`) the server asks once a day, after the close in New York,
for those of all symbols in your watchlists but coins, one after another with three seconds between, and puts them in `data/minutes`: at most 300 symbols of 60,000 bars. Symbols that trade
around the clock are asked twice a day.

It is off at first, for two reasons: it asks while nobody looks, and it makes a collection of data whose sources, as far as we found, have not said that one may be kept. Whether you may
is between you and them; it is for your own charts and not to be passed on. Turned off again, it asks no more and shows what is kept no more; delete `data/minutes` to be rid of it.

With it the prices of your watchlists' indices are asked for during their sessions too, though no page is open: the next section says what for.

## Indices within the day: one price a minute

While Yahoo does not answer, the bars within a day of the S&P 500, the Dow, the Nasdaq Composite, the VIX, the Nikkei 225, the FTSE 100, the Ibovespa and the Sensex are made
of bars of a minute from Naver, for New York's indices also from Tencent, and of Sina's for earlier days. All of these have one price a minute: **closes are right, highs too low and lows too
high.** The chart says so, and a script that uses highs or lows warns of it. While an index is followed, by a chart, a watchlist on a page or an alert, its quote is asked for every 5 seconds, and
the prices of it go into the running minute. That starts two minutes after the first quote whose prices are the session's own, as a source can still tell those of the session before when a market opens; if the
server does not know the prices of the session before, it waits for the next session. So the first two or three minutes stay as the source has them, and so do all older bars; the
chart says from which day on highs and lows are close to the real ones. Naver tells the time of its answer, and the price is about 3 seconds older (measured on 24 December 2026), which is taken off.

For this the server keeps a small file, `data/cache/ranges.json`: the prices of the last two sessions, and the high and low of up to 200 days for each of these indices.

With `CHARTWICK_KEEP_MINUTES=true` the indices on your watchlists are followed during their sessions with no page open. Then a source that refuses (403 or 429) is not asked for them for
15 minutes; open pages and alerts go on asking. `CHARTWICK_LOG_OPENINGS=true` adds a line every 5 seconds to the server's log in the first quarter of an hour of a session, with what the source tells, what is
made of it and the running bar; for that it asks for the minutes of each of these indices up to 60 times a session.
`CHARTWICK_INDEX_RANGES=false` (or `-index-ranges=false`) leaves the bars as their sources have them, and takes the prices noted out of the last two sessions; the chart goes on saying that highs are too low.

Known limits of these highs and lows. All but the second were seen in tests with made-up prices only, and opens and closes are not touched by any of them:

- The close of the day before can get into a high or low after an opening. That takes a last session that was not seen to its end, and a source whose last price stands still for more than two minutes.
- A wrong high or low that the source itself tells is taken as it is. It can stay in the bar, and an alert on highs or lows can fire on it. There was none in 5,475 quotes recorded in December 2026.
- While Sina stands in for Naver, a price can get into the minute after its own.
- When the source's price stands still for 20 to 80 seconds, the old price goes into the next minute.

Two more sources are like that, and nothing is done about them but to say so on the chart: Tencent has one price a minute for shares and indices of Hong Kong too, when it stands in for Eastmoney, and Sina's
prices of futures within the day are smoothed and are not trades. Closes of days are right in both.

## Revenue by segment

The SEC asks everyone who fetches reports from `www.sec.gov` by program to say who they are. So this is off until you set `CHARTWICK_SEC_CONTACT` (or
`-sec-contact`) to an address of yours, for example a mail address. It goes to `www.sec.gov` with each request and to nobody else.

## Shares of Hong Kong, China and Tokyo

Their charts are found by search. The exchanges' and data sites' lists with sectors may not be passed on, so there is none here:
`abroad.txt` has only the codes of companies that Wikidata knows, without sectors, and large ones can be missing. `GET /api/markets/stocks?market=hk`
(`cn`, `jp`) answers with their prices; the screener and the heat map of the page are of US shares, funds and coins. Who has a list of their own puts it in the
folder of extras ([EXTRAS.md](EXTRAS.md)): then the page has that market too.

`countries.txt`, `nasdaq100.txt`, `sectors.txt`, `ciks.txt`, `articles.txt` and `marks.txt` are made by the scripts in `scripts/` and are in the program; each names its day.
