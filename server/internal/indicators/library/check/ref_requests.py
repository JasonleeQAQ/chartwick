"""Indicators on other symbols, smaller bars and published figures."""
import math

from refcore import DAY, NA, Obj, each, isna, lag, pearson, ref, sma, stdev
from refsource import coin, cot, derivs, dividends, economy, intrabars, open_interest, spy, statements

SPAN_SHOWN = 120, 10  # the bars in view: from the 120th before the end to the 10th


@ref("correlation", {"Length": 7, "Source": "high"}, {"Length": 50})
def _(b, i):
    n, src = i("Length", 20), i("Source", "close")
    y = spy(b)[{"open": 0, "high": 1, "low": 2, "close": 3}[src]]
    x = b.src(src)
    out = []
    for j in range(b.n):
        p, q = x[max(j - n + 1, 0):j + 1], y[max(j - n + 1, 0):j + 1]
        out.append(pearson(p, q) if len(p) == n and not any(isna(v) for v in q) else NA)
    return {"Correlation": out, "Zero": [0] * b.n}


@ref("spread_ratio", {"Show": "Spread", "Weight of the other symbol": 0.4}, {"Average length": 9, "StdDev": 1.5, "Source": "open"})
def _(b, i):
    kind, k, n, m, src = i("Show", "Ratio"), i("Weight of the other symbol", 1.0), i("Average length", 20), i("StdDev", 2.0), i("Source", "close")
    y = spy(b)[{"open": 0, "close": 3}[src]]
    v = each((lambda p, q: p / (k * q)) if kind == "Ratio" else (lambda p, q: p - k * q), b.src(src), y)
    mid, dev = sma(v, n), stdev(v, n)
    return {"Value": v, "Average": mid, "Upper": each(lambda a, d: a + m * d, mid, dev), "Lower": each(lambda a, d: a - m * d, mid, dev)}


@ref("cot")
def _(b, i):
    code = i("CFTC contract code", "088691")
    return {"Large speculators": cot(b, code, "NONCOMMERCIAL"), "Commercials": cot(b, code, "COMMERCIAL"), "Small traders": cot(b, code, "NONREPORTABLE")}


@ref("funding_rate", {"Show as a yearly rate": True, "Payments a day": 8, "@": "synth"})
def _(b, i):
    yearly, a_day = i("Show as a yearly rate", False), i("Payments a day", 3)
    return {"Funding rate %": [100 * v * (a_day * 365 if yearly else 1) for v in derivs(b, "FUNDING")]}


@ref("liquidations")
def _(b, i):
    longs, shorts = ([0 if isna(v) else v for v in derivs(b, name)] for name in ("LIQ_LONG", "LIQ_SHORT"))
    return {"Longs liquidated": [-v for v in longs], "Shorts liquidated": shorts, "Net": each(lambda p, q: q - p, longs, shorts)}


@ref("long_short_ratio", {"Measure": "Top trader accounts", "Show as": "Long %", "@": "synth"},
     {"Measure": "Top trader positions", "Show as": "Short %", "@": "synth"}, {"Measure": "Taker volume", "@": "synth"})
def _(b, i):
    who, show = i("Measure", "All accounts"), i("Show as", "Ratio")
    name = {"All accounts": "ACCOUNTS", "Top trader accounts": "TOP_ACCOUNTS", "Top trader positions": "TOP_POSITIONS", "Taker volume": "TAKER"}[who]
    fn = {"Ratio": lambda r: r, "Long %": lambda r: 100 * r / (1 + r), "Short %": lambda r: 100 / (1 + r)}[show]
    return {"Value": [fn(r) for r in derivs(b, "LSR_" + name)], "Balance": [1 if show == "Ratio" else 50] * b.n}


@ref("mark_index_basis", {"Show": "Basis", "@": "synth"}, {"Show": "Mark price", "@": "synth"}, {"Show": "Index price", "@": "synth"})
def _(b, i):
    show, mark, index = i("Show", "Premium %"), derivs(b, "MARK"), derivs(b, "INDEX")
    return {"Value": {"Premium %": each(lambda p, q: 100 * (p - q) / q, mark, index), "Basis": each(lambda c, q: c - q, b.c, index),
                      "Mark price": mark, "Index price": index}[show]}


@ref("open_interest", {"Show as": "Line", "@": "synth"})
def _(b, i):
    line = i("Show as", "Candles") == "Line"
    o, h, l, c = open_interest(b)
    none = [NA] * b.n
    out = {"Open interest line": c if line else none, "Change": [NA] + [q - p for p, q in zip(c, c[1:])]}
    for name, x in (("Open interest", c), ("Open interest:o", o), ("Open interest:h", h), ("Open interest:l", l)):
        out[name] = none if line else x
    return out


def signed_volume(b, minutes):
    """For each bar the volumes of its smaller bars, those of falling ones negative.
    One that closes where it opened goes by the close before it; the very first is falling."""
    out, last = [], NA
    for bars in intrabars(b, minutes):
        row = []
        for o, c, v in bars:
            row.append(v if c > o or c == o and c >= last else -v)
            last = c
        out.append(row)
    return out


def lower(b, i):
    given = i("Lower timeframe", "")
    return signed_volume(b, int(given) if given else 1 if b.intraday else 5)


@ref("up_down_volume", {"Lower timeframe": "60"}, {"Lower timeframe": "5"})
def _(b, i):
    x = lower(b, i)
    up, down = [math.fsum(v for v in r if v > 0) for r in x], [math.fsum(v for v in r if v < 0) for r in x]
    return {"Up volume": up, "Down volume": down, "Delta": each(lambda p, q: p + q, up, down)}


def candle(name, rows):
    return {name + part: [r[k] for r in rows] for k, part in enumerate((":o", ":h", ":l", ""))}


def running(start, volumes):
    path = [start]
    for v in volumes:
        path.append(path[-1] + v)
    return start, max(path), min(path), path[-1]


@ref("volume_delta", {"Lower timeframe": "60"}, {"Lower timeframe": "5"})
def _(b, i):
    return candle("Volume Delta", [running(0, r) for r in lower(b, i)])


@ref("cvd", {"Anchor period": "Month"}, {"Anchor period": "Week"}, {"Anchor period": "Year", "Lower timeframe": "60"}, {"Anchor period": "Quarter"})
def _(b, i):
    new, rows, total = b.starts(i("Anchor period", "Session")), [], 0
    for j, r in enumerate(lower(b, i)):
        rows.append(running(0 if new[j] else total, r))
        total = rows[-1][3]
    return candle("Cumulative Volume Delta", rows)


@ref("dividend_yield")
def _(b, i):
    paid = dividends(b)
    out, seen = [], []
    for j in range(b.n):
        while paid and paid[0][0].date() <= b.at[j].date():  # the first bar of or after the ex-date
            seen.append((b.t[j], paid.pop(0)[1]))
        year = [v for t, v in seen if b.t[j] - t < 365 * 86_400_000]
        out.append(100 * math.fsum(year) / b.c[j] if year else NA)
    return {"Dividend yield": out}


@ref("financials", {"Item": "Total debt", "Period": "TTM"}, {"Item": "Total equity", "@": "aapl"}, {"Period": "FY", "@": "aapl"},
     {"Item": "Price to earnings", "@": "aapl"}, {"Item": "Price to sales", "Period": "FY", "@": "aapl"}, {"Item": "Market value", "Show as": "Columns", "@": "aapl"})
def _(b, i):
    item, period = i("Item", "Revenue"), i("Period", "FQ")
    i("Show as", "Step line")

    def known(name, of):
        told = statements(b, name, of)
        return [([NA] + [v for d, v in told if d.date() <= at.date()])[-1] for at in b.at]

    if item in ("Price to earnings", "Price to sales", "Market value"):
        number = known("Diluted shares", "FQ")
        each = {"Price to earnings": lambda: known("EPS diluted", "TTM"), "Market value": lambda: [1 / n for n in number],
                "Price to sales": lambda: [r / n for r, n in zip(known("Revenue", "TTM"), number)]}[item]()
        out = [c / x if x > 0 and n > 0 else NA for c, x, n in zip(b.c, each, number)]
    else:
        out = known(item, period)
    return {"Value": out, "Columns": out}


@ref("us_economy", {"Figure": "New jobs in a month"}, {"Figure": "Unemployed", "@": "synth"})
def _(b, i):
    code = {"Inflation, % in a year": "IRYY", "New jobs in a month": "NFP", "Unemployed": "UP"}[i("Figure", "Inflation, % in a year")]
    known = economy(b, code)
    return {"Value": [([NA] + [v for d, v in known if d.date() <= at.date()])[-1] for at in b.at]}


@ref("world_economy", {"Figure": "Inflation, by month"}, {"Figure": "Population", "@": "synth"})
def _(b, i):
    i("Country", "CN")
    known = economy(b, {"GDP": "gdp", "Inflation, by month": "inflation-m", "Population": "population"}[i("Figure", "GDP")])
    return {"Value": [([NA] + [v for d, v in known if d.date() <= at.date()])[-1] for at in b.at]}


@ref("coin_figures", {"Figure": "Value locked", "Mean of days": 7, "@": "aapl"}, {"Figure": "Hash rate", "Mean of days": 7, "Show as": "Columns", "@": "synth"})
def _(b, i):
    i("Show as", "Line")
    names = {"Fees": "COIN_FEES", "Value locked": "COIN_TVL", "Hash rate": "COIN_HASH_RATE"}
    known, n = coin(b, names[i("Figure", "Fees")]), i("Mean of days", 1)
    if b.span == DAY:  # what is out at any time of the bar's day
        day = [([NA] + [v for d, v in known if d.date() <= at.date()])[-1] for at in b.at]
        out = [math.fsum(day[j + 1 - n:j + 1]) / n if j + 1 >= n else NA for j in range(b.n)]
    else:
        out = [([NA] + [v for d, v in known if d.timestamp() * 1000 < t + b.span])[-1] for t in b.t]
    return {"Value": out, "Columns": out}


@ref("price_target", {"Bars to the right": 7, "@": "aapl"})
def _(b, i):
    ahead, goals = i("Bars to the right", 40), [300.0, 250.5, 180.25] if b.name == "stock_1d" else []
    last = b.n - 1
    return {"Mean target": [goals[1] if goals else NA] * b.n, "lines": Obj([last, b.c[-1], last + ahead, y] for y in goals),
            "labels": Obj([last + ahead, y] for y in goals)}


@ref("visible_average", {"Source": "hl2", "Show label": False})
def _(b, i):
    x, label = b.src(i("Source", "close")), i("Show label", True)
    first, last = b.n - SPAN_SHOWN[0], b.n - SPAN_SHOWN[1]
    so_far = [math.fsum(x[first:min(j, last) + 1]) / (min(j, last) - first + 1) if j >= first else NA for j in range(b.n)]
    return {"Average so far": so_far, "lines": Obj([[first, so_far[-1], b.n - 1, so_far[-1]]]), "labels": Obj([[b.n - 1, so_far[-1]]] if label else [])}


@ref("beta", {"Length": 20}, {"Length": 60})
def _(b, i):
    n, y = i("Length", 252), spy(b)[3]
    r, m = (each(lambda v, w: v / w - 1, x, lag(x)) for x in (b.c, y))
    out = []
    for j in range(b.n):
        p, q = r[max(j - n + 1, 0):j + 1], m[max(j - n + 1, 0):j + 1]
        if len(p) < n or any(isna(v) for v in p + q):
            out.append(NA)
            continue
        # The slope of the least-squares line of the one over the other.
        a, c = math.fsum(p) / n, math.fsum(q) / n
        out.append(math.fsum((u - a) * (v - c) for u, v in zip(p, q)) / math.fsum((v - c) ** 2 for v in q))
    return {"Beta": out}


@ref("market_breadth", {"Stocks": "S&P 500", "Figure": "Volume index (CVI)"}, {"Stocks": "Real estate", "Figure": "Above 200-day average, %", "@": "synth"})
def _(b, i):
    group = {"All stocks": "all", "S&P 500": "500", "Real estate": "realestate"}[i("Stocks", "All stocks")]
    figure = {"Advance/decline line": "line", "Volume index (CVI)": "volume", "Above 200-day average, %": "above200"}[i("Figure", "Advance/decline line")]
    known = economy(b, "breadth-%s-%s" % (group, figure))
    return {"Value": [([NA] + [v for d, v in known if d.date() <= at.date()])[-1] for at in b.at]}
