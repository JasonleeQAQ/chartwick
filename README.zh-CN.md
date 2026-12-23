# Chartwick

[English](README.md)

装在自己机器上、给一个人用的看盘网页：Go 服务器取公开行情、运行指标和策略，网页里有图表、画线、自选和警报。支持中英文、深浅色、电脑和手机。

基于 margbug01 的桌面程序 **[OpenBar](https://github.com/margbug01/OpenBar)**（MIT 许可）：Pine 引擎和行情模块来自它，改动见
[docs/UPSTREAM.md](docs/UPSTREAM.md)；服务器、网页和 221 个指标的指标库是新写的。

**与 TradingView 没有关系。** 图表用的是 TradingView 开源的 Lightweight Charts，图上的署名要保留。Pine Script 是 TradingView, Inc. 的商标，这里的引擎是独立实现。

**不构成投资建议。** 数据可能延迟、出错或缺失，回测不代表将来。

## 运行

需要 Go 1.27.3、Node.js 22.12 或更新的版本，以及 make。

```bash
make run            # 编译并启动，地址是 http://127.0.0.1:8787
cat data/setup-code # 另开一个终端：第一次打开网页时用这个码设置密码
```

数据都在 `./data`。忘记密码用 `bin/chartwick -reset-auth`。要从别处访问，请放在 HTTPS 后面，例子见 [deploy/](deploy/README.md)。

## 数据和 logo

行情由你自己的服务器向雅虎、新浪、东方财富、腾讯、Naver、加密货币交易所、SEC 等的公开地址取，清单见
[docs/DATA-SOURCES.md](docs/DATA-SOURCES.md)。**其中大多数不是官方接口**，随时可能变化或拒绝，提供方也可能不允许这样使用。
**谁运行 Chartwick，谁就要自己遵守各家的条款。** 不要转发数据，也不要替别人运行。

公司和基金的名称、logo 是各自所有者的商标。仓库里没有公司或币种的 logo 文件；股票和基金的 logo 由你自己的服务器去取，
用 `-logos=false` 或 `CHARTWICK_LOGOS=false` 可以关掉，关掉后显示字母。

许可证：MIT，见 [LICENSE](LICENSE)；例外见 [NOTICE](NOTICE)。
