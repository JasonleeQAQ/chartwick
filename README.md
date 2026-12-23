# Chartwick

A charting web app for one person, on your own machine: a Go server that fetches public market data and runs indicators and
strategies, and a page with charts, drawings, watchlists and alerts. English and Chinese, light and dark, desktop and phone.

- **Charts**: candles, bars, lines, Heikin Ashi, Renko, Kagi, point & figure and more; 1 to 16 in a layout, linked by symbol, interval
  or crosshair; bar replay; volume profiles; comparison of symbols and formulas of them.
- **Indicators**: a library of 221 Pine Script scripts, each checked against an independent calculation in Python
  ([docs/INDICATORS.md](docs/INDICATORS.md)), and an editor for your own ([docs/PINE-SUPPORT.md](docs/PINE-SUPPORT.md)).
- **Strategies**: a tester with orders, fills, commissions and a report ([docs/STRATEGY.md](docs/STRATEGY.md)), and paper trading.
- **Alerts** on prices, drawings and scripts, judged by the server while the page is closed; push messages and webhooks.
- **Markets**: screener and heat map of US shares, funds and coins, calendars, yields, company figures, headlines.

It is based on **[OpenBar](https://github.com/margbug01/OpenBar) by margbug01** (MIT), a desktop program: the Pine engine and
the market data package come from it ([docs/UPSTREAM.md](docs/UPSTREAM.md)). The server, the page and the library are new.

> **Not affiliated with TradingView.** The chart is drawn with TradingView's open-source
> [Lightweight Charts](https://github.com/tradingview/lightweight-charts), whose attribution stays on the chart. Pine Script is a
> trademark of TradingView, Inc.; the engine here is an independent one that runs scripts written in that language.

> **No financial advice.** Data can be late, wrong or missing, and a backtest is not a forecast. Do not trade on this alone.

## Run it

You need Go 1.27.3 or newer, Node.js 22.12 or newer, and make. It is built and tested on Linux.

```bash
make run            # builds everything, then listens on http://127.0.0.1:8787
cat data/setup-code # in another shell: the page asks for it once, to set your password
```

Everything the program keeps is in `./data`; the first start puts in the sample watchlist of `seed/watchlist.txt`. `make build` makes
the one binary `bin/chartwick`, which needs no other file; `bin/chartwick -h` lists its options; those for running it can also be set
in the environment (`CHARTWICK_LISTEN`, `CHARTWICK_DATA`, …). `bin/chartwick -reset-auth` is for a forgotten password.

`-dev`, which `make run` uses, allows signing in without HTTPS and is meant for your own machine. To reach the program from elsewhere, put it
behind HTTPS: [deploy/](deploy/README.md) has an example with Docker and Caddy. It is made for one user, not as a public service.

```bash
make test           # Go and TypeScript tests; none of them needs the network
make fixture        # the same server on made-up markets, to work on the page: docs/API.md, "Fixture server"
```

## Where the data come from

Your own server asks public web addresses of Yahoo Finance, Sina, Eastmoney, Tencent, Naver, crypto exchanges, CoinGecko, the SEC, the US
Treasury and others; the list is in [docs/DATA-SOURCES.md](docs/DATA-SOURCES.md). There is no account and no key.

**Most of these addresses are not official interfaces.** They are not documented, may change or refuse at any time, and their
operators may not allow such use, or not for every purpose. The MIT License covers this program, not the data. **Whoever runs
Chartwick is responsible for keeping to the terms of each provider**, and for the rights to the data in their country. Do not pass the data
on, and do not run it for others.

## Logos

Names and logos of companies and funds are trademarks of their owners; showing one next to its symbol means no connection with
them. The repository has no logo files of companies or coins. Your own server fetches the logos of shares and funds, slowly and for its
own cache only, from DuckDuckGo's icon service and Wikimedia Commons. `-logos=false` or `CHARTWICK_LOGOS=false` turns that off; letters are
shown instead, as they always are for coins.

## Known gaps

- Bars of US shares are free data: some sources are late by up to 15 minutes, and the page says so where it is known.
- Yahoo refuses requests from many data centres. The server then uses its other sources, which have fewer intervals and less history.
- No level 2 of shares, no option chains, no broker connection: trading is on paper only.
- What the Pine engine does not do is in [docs/PINE-SUPPORT.md](docs/PINE-SUPPORT.md) and [docs/ENGINE-GAPS.md](docs/ENGINE-GAPS.md).
- Names of companies and events of some sources are Chinese also on the English page.

## Documents

[Architecture](docs/ARCHITECTURE.md) · [API](docs/API.md) · [Indicators](docs/INDICATORS.md) · [Pine Script](docs/PINE-SUPPORT.md) ·
[Strategies](docs/STRATEGY.md) · [Data sources](docs/DATA-SOURCES.md) · [Third-party work](docs/THIRD-PARTY.md) ·
[Changes to OpenBar](docs/UPSTREAM.md)

## License

MIT, see [LICENSE](LICENSE): Copyright (c) 2026 margbug01, Copyright (c) 2026 Aiden Ma. Exceptions, above all
`server/internal/markets/sectors.txt` (from Wikipedia, CC BY-SA 4.0), are in [NOTICE](NOTICE).
