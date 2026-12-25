# Chartwick

[English](README.md)

一个人用的看盘网页，装在自己的服务器上：图表、指标、警报、选股和投资组合都在浏览器里，电脑和手机都能用。

![图表、指标和自选列表](docs/pictures/desktop-dark.png)

- **自己的服务器，任何浏览器。** 一个程序，数据都在一个文件夹里。不用注册账号，也不用密钥；网页只和你的服务器通信。
- **手机能用**：有单独的手机布局，可以加到主屏幕，能收推送。
- **网页关着，警报照样判断**：价格、画线、脚本、公司数据、财报和新闻的警报都由服务器计算。
- **239 个指标，每个都用 Python 另算一遍核对过**（[方法和误差](docs/INDICATORS.md)）。它们都是可以读、可以改的 Pine Script。

> **程序不包含数据。** 行情由你的服务器向公开网址取，其中大多数不是官方接口，使用前请先看[数据](#数据)一节。
> 数据可能延迟、出错或缺失。不构成投资建议。

## 安装

用 Docker，从仓库克隆：

```bash
git clone https://github.com/mjykxz17/chartwick.git && cd chartwick
docker compose up -d --build
docker compose exec chartwick cat /data/setup-code   # 第一次打开网页时用这个码设置密码
```

然后打开 <http://127.0.0.1:8787>。从别的设备访问（HTTPS）、更新、备份、忘记密码，见 [docs/DOCKER.md](docs/DOCKER.md)。

不用 Docker 的话，需要 Go 1.27.3、Node.js 22.12 或更新的版本，以及 make：运行 `make run`，再在另一个终端运行 `cat data/setup-code`。
程序在 Linux 上编译和测试。

**没有测试过：** Safari 和 iPhone（测试用的是 Chromium），以及经过真实服务发出的推送和邮件（测试里用的是模拟服务）。

## 功能

**图表。** 21 种图表类型，包括平均 K 线、Renko、Kagi、点数图、足迹图和成交量分布；一个布局 1 到 16 张图，品种、周期、十字线可以联动；
有画线（包括期权和预期波动范围）、K 线回放、品种对比和品种公式。

![一个布局里的四张图，浅色](docs/pictures/charts-light.png)

**脚本。** 可以用 Pine Script 写自己的指标和策略（[引擎支持的内容](docs/PINE-SUPPORT.md)）；策略测试有订单、手续费和报告
（[docs/STRATEGY.md](docs/STRATEGY.md)）；另有模拟交易。

**投资组合。** 交易可以用多种货币，按当天汇率换算；有时间加权和资金加权收益率、分红、拆股和对比基准（[规则和公式](docs/PORTFOLIO.md)）。

![投资组合](docs/pictures/portfolio-dark.png)

**市场。** 美股、基金和加密货币的选股器、小图和热力图；市场宽度；公司财务数据；新闻页（只有标题和链接）；财报、分红和经济数据日历；国债收益率。

**世界经济。** 各国的 37 项数据，有地图、表格和曲线，来自世界银行、OECD、Eurostat 和 12 家央行，也可以放到图表上。

![世界经济地图](docs/pictures/economy-light.png)

**手机上**的样子。界面有中文和英文，深色和浅色：

<img src="docs/pictures/phone-dark.png" width="300" alt="手机上的图表，深色"> <img src="docs/pictures/phone-light.png" width="300" alt="手机上的自选列表，浅色">

图片里的行情和标志是编造的；地图上的数据来自世界银行（World Development Indicators，[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)）。

## 数据

你自己的服务器会向雅虎财经、新浪、东方财富、腾讯、Naver、加密货币交易所、CoinGecko、SEC、世界银行等取数据，清单见
[docs/DATA-SOURCES.md](docs/DATA-SOURCES.md)。

**其中大多数不是官方接口**：没有文档，随时可能变化或拒绝，提供方也可能不允许这样使用，或者只允许某些用途。MIT 许可只管这个程序，不管数据。
**谁运行 Chartwick，谁就要自己遵守各家的条款**，并确认自己所在国家对数据权利的规定。不要转发数据，也不要替别人运行。

- 部分美股价格最多延迟 15 分钟，网页知道的地方会标出来。雅虎拒绝很多机房的地址，这时服务器改用其他来源，周期和历史会少一些。
- **港股、A 股和日股**用搜索找。选股器里没有它们的列表，因为我们知道的名单都不允许转发（[说明](docs/DATA-SOURCES.md#shares-of-hong-kong-china-and-tokyo)）。放入你自己的名单后就有（[做法](docs/EXTRAS.md)）。
- **美国公司的分部收入**默认关闭。SEC 要求下载财报的程序说明是谁在请求，把 `CHARTWICK_SEC_CONTACT` 设成你自己的联系地址后才会开启；
  这个地址只发给 `www.sec.gov`。
- **新闻**一开始只有央行的新闻稿和美国公司的公告。设 `CHARTWICK_NEWS=true` 后，新闻页、新闻警报和品种详情里的标题才会去问 Google News、雅虎的标题、
  CoinDesk、Cointelegraph 和 FXStreet：其中有的不欢迎程序访问（[各家的说法](docs/DATA-SOURCES.md#news)，英文）。
- **1 分钟 K 线**只能看到最近几天，因为来源只给这么多。设 `CHARTWICK_KEEP_MINUTES=true` 后，服务器每天把自选列表里的 1 分钟线取一次，存在你的硬盘上，图会越来越长。
  默认关闭，因为它会在没有人看的时候向来源取数据。
- **加密货币的链上数据**默认关闭，设 `CHARTWICK_COIN_METRICS=true` 或 `CHARTWICK_DEFILLAMA=true` 才有；两家都只允许非商业使用。
- **政策利率**直接来自各家央行，网页会显示它们要求的说明。瑞士央行只允许非商业使用（[各家的条款](docs/THIRD-PARTY.md#figures-of-economies-and-yields-fetched-by-a-running-server)，英文）。
- 期权链只有比特币和以太币，默认关闭，要自己打开。没有股票的 Level 2，也不连接券商。
- 部分来源的名称和事件在英文界面里也是中文。
- 公司和基金的 **logo** 是各自所有者的商标，仓库里没有。股票和基金的 logo 由你的服务器从 DuckDuckGo 图标服务和维基共享资源取，只放在自己的缓存里；
  设 `CHARTWICK_LOGOS=false` 可以关掉，改为显示字母。
- **自己的内容**（图标、Pine 脚本、初始自选列表）可以放进一个文件夹，服务器启动时读取：[docs/EXTRAS.md](docs/EXTRAS.md)（英文）。

## 基于 OpenBar

Pine 引擎和行情模块来自 margbug01 的桌面程序 **[OpenBar](https://github.com/margbug01/OpenBar)**（MIT 许可），改动见
[docs/UPSTREAM.md](docs/UPSTREAM.md)。服务器、网页和指标库是新写的。

**与 TradingView 没有关系。** 图表用的是 TradingView 开源的 [Lightweight Charts](https://github.com/tradingview/lightweight-charts)，
图上的署名要保留。Pine Script 是 TradingView, Inc. 的商标，这里的引擎是独立实现。

## 许可证

MIT，见 [LICENSE](LICENSE)。例外见 [NOTICE](NOTICE)，主要是 `server/internal/markets` 里来自维基百科的 `sectors.txt`、`countries.txt`
和 `nasdaq100.txt`（CC BY-SA 4.0）。其他文档（英文）：[更新记录](CHANGELOG.md)、[架构](docs/ARCHITECTURE.md)、[API](docs/API.md)、
[第三方内容](docs/THIRD-PARTY.md)、[参与](CONTRIBUTING.md)、[安全](SECURITY.md)。
