"""Volatility and volume."""
import math
from bisect import bisect_right

from refcore import (DAY, NA, SMOOTH_BB, SMOOTH_EMA, above, atr, diff, each, ema, highest, isna, lag, lowest, ma, ref, sma,
                     smoothing, stdev, total, true_range, windows)


def running(x):
    """Total since the first bar; what is missing counts as nothing."""
    out, s = [], []
    for v in x:
        s.append(0.0 if isna(v) else v)
        out.append(math.fsum(s) if len(s) % 50 == 0 else (out[-1] if out else 0.0) + s[-1])
    return out


@ref("atr", {"Smoothing": "SMA"}, {"Smoothing": "EMA", "Length": 20}, {"Smoothing": "WMA"})
def _(b, i):
    kind, n = i("Smoothing", "RMA"), i("Length", 14)
    a = atr(b, n) if kind == "RMA" else ma(b, true_range(b), n, kind)
    return {"ATR": a, "ATR % of price": each(lambda v, c: 100 * v / c, a, b.c)}


@ref("adr", {"Length": 5})
def _(b, i):
    a = sma(each(lambda h, l: h - l, b.h, b.l), i("Length", 14))
    return {"ADR": a, "ADR % of price": each(lambda v, c: 100 * v / c, a, b.c)}


@ref("historical_volatility", {"Length": 20, "Days in a year": 252}, {"Length": 30}, {"Estimator": "Zero mean"}, {"Estimator": "Parkinson"},
     {"Estimator": "Garman-Klass", "Length": 21}, {"Estimator": "Rogers-Satchell"}, {"Estimator": "Yang-Zhang", "Length": 21}, {"Estimator": "Yang-Zhang", "Length": 5})
def _(b, i):
    x, n, how = b.src(i("Source", "close")), i("Length", 10), i("Estimator", "Close to close")
    r = [NA] + [math.log(q) - math.log(p) for p, q in zip(x, x[1:])]
    o, h, l, c = ([math.log(v) for v in s] for s in (b.o, b.h, b.l, b.c))

    def var(w):  # of a sample
        m = math.fsum(w) / n
        return math.fsum((v - m) ** 2 for v in w) / (n - 1)
    tall = each(lambda p, q: (p - q) ** 2, h, l)
    rogers = sma(each(lambda p, q, s, e: (q - e) * (q - p) + (s - e) * (s - p), o, h, l, c), n)
    if how == "Zero mean":
        v = sma([d * d for d in r], n)
    elif how == "Parkinson":
        v = [m / math.log(16) for m in sma(tall, n)]
    elif how == "Garman-Klass":
        v = sma(each(lambda t, p, e: t / 2 - (math.log(4) - 1) * (e - p) ** 2, tall, o, c), n)
    elif how == "Rogers-Satchell":
        v = rogers
    elif how == "Yang-Zhang":
        k = 0.34 / (1.34 + (n + 1) / (n - 1))
        gaps, days = windows([NA] + [q - p for p, q in zip(c, o[1:])], n, var), windows(each(lambda p, e: e - p, o, c), n, var)
        v = each(lambda g, d, s: g + k * d + (1 - k) * s, gaps, days, rogers)
    else:
        v = [s * s for s in stdev(r, n)]
    return {"HV": [NA if isna(s) else 100 * math.sqrt(max(s, 0) * i("Days in a year", 365)) for s in v]}


@ref("choppiness", {"Length": 30, "Offset": 5})
def _(b, i):
    n = i("Length", 14)
    i("Offset", 0)
    return {"CHOP": each(lambda s, h, l: 100 * math.log(s / (h - l), n), total(true_range(b), n), highest(b.h, n), lowest(b.l, n))}


@ref("chop_zone")
def _(b, i):
    d = diff(ema(b.c, 34))
    span = each(lambda h, l: 25 * l / (h - l), highest(b.h, 30), lowest(b.l, 30))
    a = each(lambda s, v, p: 180 / math.pi * math.atan2(s * v, p), span, d, b.hlc3)
    return {"Angle": a, "Chop Zone": [NA if isna(v) else 1 for v in a]}


@ref("mass_index", {"Length": 25})
def _(b, i):
    m = i("EMA length", 9)
    e = ema(each(lambda h, l: h - l, b.h, b.l), m)
    return {"Mass Index": total(each(lambda p, q: p / q, e, ema(e, m)), i("Length", 10))}


@ref("ulcer", {"Length": 30, "Source": "hlc3"})
def _(b, i):
    x, n = b.src(i("Source", "close")), i("Length", 14)
    fall = each(lambda v, m: (100 * (v / m - 1)) ** 2, x, highest(x, n))
    return {"Ulcer Index": [math.sqrt(v) for v in sma(fall, n)], "Base": [0] * b.n}


@ref("volume", {"MA type": "EMA", "MA length": 50}, {"Show volume MA": False, "Color based on previous close": True})
def _(b, i):
    i("Color based on previous close", False)
    m = ma(b, b.v, i("MA length", 20), i("MA type", "SMA"))
    return {"Volume": b.v, "Volume MA": m if i("Show volume MA", True) else [NA] * b.n}


def sign(v):
    return (v > 0) - (v < 0)


@ref("obv", SMOOTH_BB, SMOOTH_EMA)
def _(b, i):
    x = running(each(lambda d, v: sign(d) * v, diff(b.c), b.v))
    return {"OnBalanceVolume": x, **smoothing(b, x, i)}


def money_flow(b):
    """Volume times the place of the close in its bar, -1 at the low to 1 at the high."""
    return each(lambda h, l, c, v: v * (2 * (c - l) / (h - l) - 1) if h > l else 0.0, b.h, b.l, b.c, b.v)


@ref("adl")
def _(b, i):
    return {"Accumulation/Distribution": running(money_flow(b))}


@ref("cmf", {"Length": 50})
def _(b, i):
    n = i("Length", 20)
    return {"MF": each(lambda p, q: p / q, total(money_flow(b), n), total(b.v, n))}


@ref("chaikin_osc", {"Fast length": 5, "Slow length": 20})
def _(b, i):
    a = running(money_flow(b))
    return {"Chaikin Oscillator": each(lambda p, q: p - q, ema(a, i("Fast length", 3)), ema(a, i("Slow length", 10)))}


@ref("mfi", {"Length": 7, "Source": "close"})
def _(b, i):
    x, n = b.src(i("Source", "hlc3")), i("Length", 14)
    d = [0.0] + diff(x)[1:]
    p, q = (total([v * w if above(s * z, 0) else 0.0 for v, w, z in zip(x, b.v, d)], n) for s in (1, -1))
    return {"MF": each(lambda u, w: 100 * u / (u + w) if u + w else (NA if isna(u) else 50), p, q)}


@ref("pvt")
def _(b, i):
    return {"PVT": running(each(lambda c, w, v: v * (c / w - 1), b.c, lag(b.c), b.v))}


def by_volume(b, i, side, name):
    """The product of the returns of the bars whose volume moved to the given side."""
    logs = [0.0] + [math.log(b.c[j] / b.c[j - 1]) if side * (b.v[j] - b.v[j - 1]) > 0 else 0.0 for j in range(1, b.n)]
    x = [1000 * math.exp(v) for v in running(logs)]
    return {name: x, name + "-based EMA": ema(x, i("EMA length", 255))}


@ref("nvi", {"EMA length": 50})
def _(b, i):
    return by_volume(b, i, -1, "NVI")


@ref("pvi", {"EMA length": 50})
def _(b, i):
    return by_volume(b, i, 1, "PVI")


@ref("pvo", {"Fast length": 5, "Slow length": 35, "Signal length": 5})
def _(b, i):
    p = each(lambda f, s: 100 * (f / s - 1), ema(b.v, i("Fast length", 12)), ema(b.v, i("Slow length", 26)))
    s = ema(p, i("Signal length", 9))
    return {"PVO": p, "Signal line": s, "Histogram": each(lambda x, y: x - y, p, s)}


@ref("volume_osc", {"Short length": 14, "Long length": 28})
def _(b, i):
    return {"Volume Osc": each(lambda f, s: 100 * (f / s - 1), ema(b.v, i("Short length", 5)), ema(b.v, i("Long length", 10)))}


@ref("eom", {"Length": 9, "Divisor": 100000000, "Source": "close"})
def _(b, i):
    move = each(lambda d, h, l, v: i("Divisor", 10000) * d / (v / (h - l)) if h > l and v else (NA if isna(d) else 0.0),
                diff(b.src(i("Source", "hl2"))), b.h, b.l, b.v)
    return {"EOM": sma(move, i("Length", 14))}


@ref("efi", {"Length": 2})
def _(b, i):
    return {"Elder Force Index": ema(each(lambda d, v: d * v, diff(b.c), b.v), i("Length", 13))}


@ref("klinger", {"Volume input": "Signed volume"}, {"Fast length": 20, "Slow length": 40, "Signal length": 9})
def _(b, i):
    way = [-1] * b.n
    for j in range(1, b.n):
        way[j] = 1 if above(b.h[j] + b.l[j] + b.c[j], b.h[j - 1] + b.l[j - 1] + b.c[j - 1]) else -1
    span, flow, begin = each(lambda h, l: h - l, b.h, b.l), [], 0
    for j in range(b.n):
        if j and way[j] != way[j - 1]:
            begin = j - 1  # the last bar of the old trend belongs to the new sum
        cm = math.fsum(span[begin:j + 1])
        flow.append(100 * b.v[j] * way[j] * abs(2 * (span[j] / cm - 1)) if cm else 0.0)
    if i("Volume input", "Volume force") == "Signed volume":
        flow = each(lambda w, v: w * v, way, b.v)
    ko = each(lambda p, q: p - q, ema(flow, i("Fast length", 34)), ema(flow, i("Slow length", 55)))
    return {"Klinger Oscillator": ko, "Signal": ema(ko, i("Signal length", 13))}


@ref("net_volume")
def _(b, i):
    return {"Net Volume": [0] + each(lambda d, v: sign(d) * v, diff(b.c)[1:], b.v[1:])}


@ref("rvat", {"Calculation mode": "Regular", "Periods": 5, "@": "synth"}, {"Anchor period": "Week", "Periods": 4, "@": "synth"},
     {"Anchor period": "Month", "Periods": 6}, {"Anchor period": "Month", "Calculation mode": "Regular", "Periods": 3})
def _(b, i):
    n, whole = i("Periods", 10), i("Calculation mode", "Cumulative") == "Cumulative"
    groups = []
    for j, new in enumerate(b.starts(i("Anchor period", "Session"))):
        if new:
            groups.append([])
        groups[-1].append(j)
    out = []
    for g, bars in enumerate(groups):
        for j in bars:
            if g < n:
                out.append(NA)
                continue
            past = []
            for old in groups[g - n:g]:
                k = bisect_right([b.t[x] - b.t[old[0]] for x in old], b.t[j] - b.t[bars[0]])
                if whole:
                    past.append(math.fsum(b.v[x] for x in old[:k]))
                elif b.t[old[k - 1]] - b.t[old[0]] == b.t[j] - b.t[bars[0]]:
                    past.append(b.v[old[k - 1]])
            now = math.fsum(b.v[x] for x in bars if x <= j) if whole else b.v[j]
            out.append(now * len(past) / math.fsum(past) if past and math.fsum(past) else NA)
    return {"Relative volume": out}


@ref("volume_24h", {"Hours": 240}, {"Hours": 5})
def _(b, i):
    span = i("Hours", 24) * DAY // 24
    out = []
    for j, t in enumerate(b.t):
        got = [b.c[k] * b.v[k] for k in range(max(0, j - 800), j + 1) if t - b.t[k] < span]
        out.append(math.fsum(got) if t - b.t[0] + b.span >= span else NA)
    return {"Turnover": out}


@ref("stdev", {"Length": 50, "Source": "hlc3", "Deviations": 2.0}, {"Length": 5})
def _(b, i):
    n, x, k = i("Length", 20), b.src(i("Source", "close")), i("Deviations", 1.0)
    dev = [k * v for v in stdev(x, n)]
    return {"Standard deviation": dev, "In percent of the mean": each(lambda d, m: 100 * d / m, dev, sma(x, n))}


@ref("chaikin_volatility", {"Average length": 5, "Compared with bars back": 20}, {"Average length": 21})
def _(b, i):
    e = ema(each(lambda h, l: h - l, b.h, b.l), i("Average length", 10))
    return {"Chaikin Volatility": each(lambda now, was: NA if isna(was) or was == 0 else 100 * (now / was - 1), e, lag(e, i("Compared with bars back", 10)))}
