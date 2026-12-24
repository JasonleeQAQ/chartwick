"""Moving averages."""
import math

from refcore import (NA, SMOOTH_BB, SMOOTH_EMA, Ev, atr, crosses, each, ema, isna, line_fit, ma, ref, sma, smoothing, vwma,
                     wilder, windows, wma)


def src(b, i, default="close"):
    return b.src(i("Source", default))


@ref("sma", SMOOTH_BB, {"Source": "hlc3", "Length": 50, "Smoothing type": "VWMA"})
def _(b, i):
    m = sma(src(b, i), i("Length", 9))
    return {"MA": m, **smoothing(b, m, i)}


@ref("ema", SMOOTH_EMA, {"Length": 200, "Smoothing type": "SMMA (RMA)"})
def _(b, i):
    m = ema(src(b, i), i("Length", 9))
    return {"EMA": m, **smoothing(b, m, i)}


@ref("wma", {"Length": 30, "Source": "ohlc4"})
def _(b, i):
    return {"WMA": wma(src(b, i), i("Length", 9))}


@ref("hma", {"Length": 55}, {"Length": 14})
def _(b, i):
    # Alan Hull, alanhull.com/hull-moving-average: "Integer(SquareRoot(Period)) WMA
    # [2 x Integer(Period/2) WMA(Price) - Period WMA(Price)]". 55 tells a half of 27
    # from one of 28, 14 a root of 3 from one of 4.
    n, x = i("Length", 9), src(b, i)
    raw = each(lambda p, q: 2 * p - q, wma(x, n // 2), wma(x, n))
    return {"HMA": wma(raw, math.isqrt(n))}


@ref("vwma")
def _(b, i):
    return {"VWMA": vwma(src(b, i), b.v, i("Length", 20))}


@ref("smma", {"Length": 21})
def _(b, i):
    return {"SMMA": wilder(src(b, i), i("Length", 7))}


@ref("dema")
def _(b, i):
    n = i("Length", 9)
    e1 = ema(src(b, i), n)
    return {"DEMA": each(lambda p, q: 2 * p - q, e1, ema(e1, n))}


@ref("tema")
def _(b, i):
    n = i("Length", 9)
    e1 = ema(src(b, i), n)
    e2 = ema(e1, n)
    return {"TEMA": each(lambda p, q, r: 3 * p - 3 * q + r, e1, e2, ema(e2, n))}


@ref("alma", {"Window size": 21, "Weight offset": 0.5, "Sigma": 4.0})
def _(b, i):
    n, off, sigma = i("Window size", 9), i("Weight offset", 0.85), i("Sigma", 6.0)
    centre, width = off * (n - 1), n / sigma
    w = [math.exp(-((k - centre) ** 2) / (2 * width * width)) for k in range(n)]
    return {"ALMA": windows(src(b, i), n, lambda x: math.fsum(p * q for p, q in zip(x, w)) / math.fsum(w))}


@ref("kama", {"Length": 20, "Fast EMA length": 5, "Slow EMA length": 50})
def _(b, i):
    x, n = src(b, i), i("Length", 10)
    fast, slow = 2 / (i("Fast EMA length", 2) + 1), 2 / (i("Slow EMA length", 30) + 1)
    out, k = [], NA
    for j in range(b.n):
        if j >= n:
            path = math.fsum(abs(x[m] - x[m - 1]) for m in range(j - n + 1, j + 1))
            er = abs(x[j] - x[j - n]) / path if path else 0.0
            c = (er * fast + (1 - er) * slow) ** 2
            k = x[j] if isna(k) else (1 - c) * k + c * x[j]
        out.append(k)
    return {"KAMA": out}


@ref("lsma", {"Length": 50, "Regression offset": 5}, {"Regression offset": -3})
def _(b, i):
    n, back = i("Length", 25), i("Regression offset", 0)

    def end(w):
        a, slope = line_fit(w)
        return a + slope * (n - 1 - back)
    return {"LSMA": windows(src(b, i), n, end)}


@ref("mcginley", {"Length": 30})
def _(b, i):
    x, n = src(b, i), i("Length", 14)
    first = sma(x, n)
    out, md = [], NA
    for j in range(b.n):
        if isna(md):
            md = first[j]
        else:
            ratio = x[j] / md
            md += (x[j] - md) / (n * ratio * ratio * ratio * ratio)
        out.append(md)
    return {"McGinley Dynamic": out}


@ref("ma_ribbon", {"MA 1 type": "EMA", "MA 2 type": "WMA", "MA 3 type": "VWMA", "MA 4 type": "SMMA (RMA)"}, {"Show MA 3": False})
def _(b, i):
    out = {}
    for k, n in enumerate((20, 50, 100, 200), 1):
        name = "MA %d" % k
        line = ma(b, b.src(i(name + " source", "close")), i(name + " length", n), i(name + " type", "SMA"))
        out[name] = line if i("Show " + name, True) else [NA] * b.n
    return out


@ref("ma_cross", {"MA type": "EMA", "Short length": 12, "Long length": 26})
def _(b, i):
    x, kind = src(b, i), i("MA type", "SMA")
    s, g = ma(b, x, i("Short length", 9), kind), ma(b, x, i("Long length", 21), kind)
    return {"Short MA": s, "Long MA": g, "Cross": Ev(each(lambda c, v: v if c else 0, crosses(s, g), s))}


@ref("alligator")
def _(b, i):
    x = src(b, i, "hl2")
    return {"Jaw": wilder(x, i("Jaw length", 13)), "Teeth": wilder(x, i("Teeth length", 8)), "Lips": wilder(x, i("Lips length", 5))}


@ref("twap", {"Anchor period": "Month"}, {"Anchor period": "Week"}, {"Anchor period": "Quarter"}, {"Anchor period": "Year"})
def _(b, i):
    x, key = src(b, i, "ohlc4"), b.period(i("Anchor period", "Session"))
    out = []
    for j in range(b.n):
        k = j
        while k > 0 and key[k - 1] == key[j]:
            k -= 1
        out.append(math.fsum(x[k:j + 1]) / (j + 1 - k))
    return {"TWAP": out}


@ref("median", {"Median length": 10, "ATR multiplier": 1.5})
def _(b, i):
    n, x = i("Median length", 3), src(b, i, "hl2")

    def med(w):
        s = sorted(w)
        return s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2
    m = windows(x, n, med)
    band = [i("ATR multiplier", 2.0) * a for a in atr(b, i("ATR length", 14))]
    return {"Median": m, "Median EMA": ema(m, n), "Upper band": each(lambda p, q: p + q, m, band),
            "Lower band": each(lambda p, q: p - q, m, band)}


@ref("gmma", {"Type": "SMA", "Short 1": 2, "Long 6": 90}, {"Show the short group": False, "Source": "hl2", "Long 1": 20})
def _(b, i):
    avg, x, out = {"EMA": ema, "SMA": sma}[i("Type", "EMA")], b.src(i("Source", "close")), {}
    for name, shown, lengths in (("Short", "Show the short group", (3, 5, 8, 10, 12, 15)), ("Long", "Show the long group", (30, 35, 40, 45, 50, 60))):
        on = i(shown, True)
        for k, n in enumerate(lengths, 1):
            line = avg(x, i("%s %d" % (name, k), n))
            out["%s %d" % (name, k)] = line if on else [NA] * b.n
    return out
