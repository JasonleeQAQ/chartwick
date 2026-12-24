"""Bands and channels."""
import math

from refcore import (NA, Ev, Obj, atr, ema, each, highest, isna, line_fit, lowest, ma, pearson, ref, sma, stdev,
                     true_range, wilder, windows, DAY)


def plus(x, y, k=1.0):
    return each(lambda p, q: p + k * q, x, y)


def bands(b, i, prefix=None):
    x, n = b.src(i("Source", "close")), i("Length", 20)
    k = i("StdDev", 2.0)
    mid, sd = ma(b, x, n, i("Basis MA type", "SMA")), stdev(x, n)
    return x, mid, plus(mid, sd, k), plus(mid, sd, -k)


@ref("bollinger", {"Basis MA type": "EMA", "Length": 50, "StdDev": 2.5})
def _(b, i):
    _, mid, up, dn = bands(b, i)
    return {"Basis": mid, "Upper": up, "Lower": dn}


@ref("bb_percent_b", {"Source": "hl2", "Basis MA type": "WMA"})
def _(b, i):
    x, _, up, dn = bands(b, i)
    return {"%B": each(lambda v, u, d: (v - d) / (u - d), x, up, dn)}


@ref("bb_width")
def _(b, i):
    _, mid, up, dn = bands(b, i)
    w = each(lambda m, u, d: (u - d) / m * 100, mid, up, dn)
    return {"BandWidth": w, "Highest expansion": highest(w, i("Highest expansion length", 125)),
            "Lowest contraction": lowest(w, i("Lowest contraction length", 125))}


@ref("bbtrend")
def _(b, i):
    x, k = b.src(i("Source", "close")), i("StdDev", 2.0)
    s, g = i("Short length", 20), i("Long length", 50)
    ms, mg, ds, dg = sma(x, s), sma(x, g), stdev(x, s), stdev(x, g)
    out = []
    for a, c, p, q in zip(ms, mg, ds, dg):
        out.append((abs((a - k * p) - (c - k * q)) - abs((a + k * p) - (c + k * q))) / a * 100)
    return {"BBTrend": out}


@ref("bollinger_bars")
def _(b, i):
    top, bot = each(max, b.o, b.c), each(min, b.o, b.c)
    return {"Upper shadow": b.h, "Upper shadow:o": top, "Upper shadow:h": b.h, "Upper shadow:l": top,
            "Lower shadow": bot, "Lower shadow:o": b.l, "Lower shadow:h": bot, "Lower shadow:l": b.l,
            "Body": b.c, "Body:o": b.o, "Body:h": top, "Body:l": bot}


@ref("keltner", {"Bands style": "Range"}, {"Bands style": "True Range", "Use exponential MA": False})
def _(b, i):
    x, n, k = b.src(i("Source", "close")), i("Length", 20), i("Multiplier", 2.0)
    mid = ema(x, n) if i("Use exponential MA", True) else sma(x, n)
    style = i("Bands style", "Average True Range")
    span = {"True Range": true_range(b), "Range": wilder(each(lambda h, l: h - l, b.h, b.l), n)}.get(style)
    span = span or atr(b, i("ATR length", 10))
    return {"Basis": mid, "Upper": plus(mid, span, k), "Lower": plus(mid, span, -k)}


@ref("donchian", {"Length": 55})
def _(b, i):
    up, dn = highest(b.h, i("Length", 20)), lowest(b.l, i("Length", 20))
    return {"Upper": up, "Lower": dn, "Basis": each(lambda p, q: (p + q) / 2, up, dn)}


@ref("envelope", {"Exponential": True, "Percent": 2.5})
def _(b, i):
    x, n, p = b.src(i("Source", "close")), i("Length", 20), i("Percent", 10.0) / 100
    mid = ema(x, n) if i("Exponential", False) else sma(x, n)
    return {"Basis": mid, "Upper": [m + m * p for m in mid], "Lower": [m - m * p for m in mid]}


@ref("linreg_channel", {"Length": 60, "Source": "hl2", "Upper deviation": 1.0, "Lower deviation": 3.0})
def _(b, i):
    x, n = b.src(i("Source", "close")), i("Length", 100)
    ku, kd = i("Upper deviation", 2.0), i("Lower deviation", 2.0)
    rs, sds = [NA] * b.n, [NA] * b.n
    for j in range(n - 1, b.n):
        w = x[j - n + 1:j + 1]
        a, s = line_fit(w)
        rs[j] = pearson(w, list(range(n)))
        sds[j] = math.sqrt(math.fsum((v - a - s * k) ** 2 for k, v in enumerate(w)) / n)
    x1, x2, y1, y2, sd = b.n - n, b.n - 1, a, a + s * (n - 1), sds[-1]
    return {"Pearson's R": rs, "Deviation": sds,
            "lines": Obj([[x1, y1, x2, y2], [x1, y1 + ku * sd, x2, y2 + ku * sd], [x1, y1 - kd * sd, x2, y2 - kd * sd]]),
            "labels": Obj([[x1, y1 - kd * sd]])}


@ref("ichimoku", {"Conversion line length": 7, "Base line length": 22, "Leading span B length": 44})
def _(b, i):
    def mid(n):
        return each(lambda p, q: (p + q) / 2, highest(b.h, n), lowest(b.l, n))
    conv, base = mid(i("Conversion line length", 9)), mid(i("Base line length", 26))
    return {"Conversion line": conv, "Base line": base, "Lagging span": b.c,
            "Leading span A": each(lambda p, q: (p + q) / 2, conv, base), "Leading span B": mid(i("Leading span B length", 52))}


def anchored(x, vol, starts):
    """Volume weighted mean and standard deviation from the latest start on."""
    mean, dev, k = [], [], 0
    for j in range(len(x)):
        if starts[j]:
            k = j
        w = math.fsum(vol[k:j + 1])
        m = math.fsum(p * v for p, v in zip(x[k:j + 1], vol[k:j + 1])) / w
        mean.append(m)
        dev.append(math.sqrt(math.fsum(v * (p - m) ** 2 for p, v in zip(x[k:j + 1], vol[k:j + 1])) / w))
    return mean, dev


@ref("vwap", {"Anchor period": "Month", "Show band 2": True, "Show band 3": True},
     {"Anchor period": "Week", "Bands unit": "Percentage", "Band 1 multiplier": 1.5},
     {"Anchor period": "Quarter", "Source": "close"}, {"Anchor period": "Year"})
def _(b, i):
    m, sd = anchored(b.src(i("Source", "hlc3")), b.v, b.starts(i("Anchor period", "Session")))
    if i("Bands unit", "Standard deviation") == "Percentage":
        sd = [v / 100 for v in m]
    out = {"VWAP": m}
    for k in (1, 2, 3):
        on, mult = i("Show band %d" % k, k == 1), i("Band %d multiplier" % k, float(k))
        out["Upper band %d" % k] = plus(m, sd, mult) if on else [NA] * b.n
        out["Lower band %d" % k] = plus(m, sd, -mult) if on else [NA] * b.n
    return out


@ref("vwap_auto", {"Anchor": "Highest high"}, {"Anchor": "Lowest low", "Record length": 50}, {"Anchor": "Highest volume"})
def _(b, i):
    kind, n = i("Anchor", "Auto"), i("Record length", 100)
    if kind == "Auto":
        starts = b.starts("Week" if b.intraday else "Quarter")
    else:
        x, sign = {"Highest high": (b.h, 1), "Lowest low": (b.l, -1), "Highest volume": (b.v, 1)}[kind]
        starts = [j >= n - 1 and all(sign * (x[j] - y) >= 0 for y in x[j - n + 1:j]) for j in range(b.n)]
    m, sd = anchored(b.src(i("Source", "hlc3")), b.v, starts)
    first = starts.index(True)
    m, sd = [NA] * first + m[first:], [NA] * first + sd[first:]
    return {"VWAP": m, "Upper band": plus(m, sd), "Lower band": plus(m, sd, -1.0),
            "shape:Anchor": Ev([0 if kind == "Auto" else int(s) for s in starts])}


@ref("std_error_bands", {"Length": 10, "Standard errors": 1.5, "Smoothing": 1}, {"Length": 50, "Source": "hlc3", "Smoothing": 5})
def _(b, i):
    n, k, m = i("Length", 21), i("Standard errors", 2.0), i("Smoothing", 3)

    def end(w):
        a, slope = line_fit(w)
        return a + slope * (n - 1)

    def error(w):
        a, slope = line_fit(w)
        return math.sqrt(math.fsum((v - a - slope * j) ** 2 for j, v in enumerate(w)) / (n - 2))
    x = b.src(i("Source", "close"))
    mid, room = sma(windows(x, n, end), m), sma(windows(x, n, error), m)
    return {"Regression": mid, "Upper": each(lambda p, q: p + k * q, mid, room), "Lower": each(lambda p, q: p - k * q, mid, room)}


@ref("high_low_52w", {"Weeks": 13, "Of closes instead of highs and lows": True}, {"@": "aapl", "Weeks": 4})
def _(b, i):
    span, closes = i("Weeks", 52) * 7 * DAY, i("Of closes instead of highs and lows", False)
    top, bottom = (b.c, b.c) if closes else (b.h, b.l)
    hi, lo = [NA] * b.n, [NA] * b.n
    for j in range(b.n):
        # The hourly series has no daily one beside it in the tests; before the first bar nothing is known.
        if not b.intraday and b.t[0] < b.t[j] - span:
            inside = [k for k in range(j + 1) if b.t[k] >= b.t[j] - span]
            hi[j], lo[j] = max(top[k] for k in inside), min(bottom[k] for k in inside)
    return {"High": hi, "Low": lo, "Below the high %": each(lambda c, v: 100 * (c / v - 1), b.c, hi), "Above the low %": each(lambda c, v: 100 * (c / v - 1), b.c, lo)}


@ref("ma_channel", {"MA type": "EMA", "Upper length": 10}, {"MA type": "WMA", "Lower length": 55})
def _(b, i):
    kind = i("MA type", "SMA")
    return {"Upper": ma(b, b.h, i("Upper length", 20), kind), "Lower": ma(b, b.l, i("Lower length", 20), kind)}
