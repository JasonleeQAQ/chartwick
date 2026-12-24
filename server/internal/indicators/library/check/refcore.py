"""Shared part of the reference: the bars, the running sums and averages, and the
registry of reference calculations. Python standard library only."""
import csv
import math
import os
from datetime import datetime
from zoneinfo import ZoneInfo

HERE = os.path.dirname(os.path.abspath(__file__))
NA = float("nan")
DAY = 86_400_000


def isna(x):
    return x != x


class Bars:
    def __init__(self, name, tz, span):
        self.name, self.tz, self.span = name, ZoneInfo(tz), span
        with open(os.path.join(HERE, "fixtures", name + ".csv")) as f:
            rows = [[float(x) for x in r] for r in list(csv.reader(f))[1:]]
        self.t = [int(r[0]) for r in rows]
        self.o, self.h, self.l, self.c, self.v = ([r[k] for r in rows] for k in (1, 2, 3, 4, 5))
        self.n = len(rows)
        self.at = [datetime.fromtimestamp(t / 1000, self.tz) for t in self.t]
        self.hl2 = [(h + l) / 2 for h, l in zip(self.h, self.l)]
        self.hlc3 = [(h + l + c) / 3 for h, l, c in zip(self.h, self.l, self.c)]
        self.ohlc4 = [(o + h + l + c) / 4 for o, h, l, c in zip(self.o, self.h, self.l, self.c)]
        self.hlcc4 = [(h + l + c + c) / 4 for h, l, c in zip(self.h, self.l, self.c)]
        self.intraday = span < DAY

    def src(self, name):
        return {"close": self.c, "open": self.o, "high": self.h, "low": self.l, "volume": self.v}.get(name) or getattr(self, name)

    def period(self, kind):
        """A key per bar that changes when a new session, week, month … begins."""
        def key(d):
            if kind == "Session":
                return d.date()
            if kind == "Week":
                return d.isocalendar()[:2]
            if kind == "Month":
                return (d.year, d.month)
            if kind == "Quarter":
                return (d.year, (d.month - 1) // 3)
            return d.year
        return [key(d) for d in self.at]

    def starts(self, kind):
        k = self.period(kind)
        return [i == 0 or k[i] != k[i - 1] for i in range(self.n)]


# ---- registry ------------------------------------------------------------------

class Ev(list):
    """A series that is mostly zero: written as (bar, value) pairs, all of it."""


class Obj(list):
    """Drawings or trades: rows of numbers."""


REFS = {}


def ref(ident, *cases):
    """Registers the reference of an indicator; cases are other input values to check."""
    def deco(fn):
        assert ident not in REFS, ident
        REFS[ident] = (fn, cases)
        return fn
    return deco


class Inputs:
    """The case's inputs by title: a reference asks for each with its default."""

    def __init__(self, given):
        self.given, self.asked = given, set()

    def __call__(self, title, default):
        self.asked.add(title)
        return self.given.get(title, default)


# ---- series arithmetic -----------------------------------------------------------

def each(fn, *xs):
    return [fn(*v) for v in zip(*xs)]


def lag(x, k=1):
    return [x[i - k] if 0 <= i - k < len(x) else NA for i in range(len(x))]


def diff(x, k=1):
    return each(lambda a, b: a - b, x, lag(x, k))


def windows(x, n, fn):
    """fn of every full window of n values, oldest first; na while one is missing."""
    out = []
    for i in range(len(x)):
        w = x[i - n + 1:i + 1] if i >= n - 1 and n >= 1 else None
        out.append(NA if w is None or any(isna(v) for v in w) else fn(w))
    return out


def total(x, n):
    return windows(x, n, math.fsum)


def sma(x, n):
    return windows(x, n, lambda w: math.fsum(w) / n)


def var_pop(w):
    m = math.fsum(w) / len(w)
    return math.fsum((v - m) ** 2 for v in w) / len(w)


def stdev(x, n):
    """Population standard deviation, divisor n."""
    return windows(x, n, lambda w: math.sqrt(var_pop(w)))


def mean_dev(x, n):
    def f(w):
        m = math.fsum(w) / n
        return math.fsum(abs(v - m) for v in w) / n
    return windows(x, n, f)


def highest(x, n):
    return windows(x, n, max)


def lowest(x, n):
    return windows(x, n, min)


def recursive(x, n, a):
    """y = y[1] + a*(x - y[1]), started with the mean of the first n values."""
    out, y, run = [], NA, []
    for v in x:
        if isna(y):
            run = [] if isna(v) else run + [v]
            if len(run) == n:
                y = math.fsum(run) / n
        else:
            y = y + a * (v - y)
        out.append(y)
    return out


def ema(x, n):
    return recursive(x, n, 2 / (n + 1))


def wilder(x, n):
    return recursive(x, n, 1 / n)


def wma(x, n):
    return windows(x, n, lambda w: math.fsum(v * (k + 1) for k, v in enumerate(w)) / (n * (n + 1) / 2))


def vwma(x, vol, n):
    return each(lambda a, b: a / b if b else NA, total(each(lambda p, q: p * q, x, vol), n), total(vol, n))


def ma(b, x, n, kind):
    if kind == "EMA":
        return ema(x, n)
    if kind == "SMMA (RMA)":
        return wilder(x, n)
    if kind == "WMA":
        return wma(x, n)
    if kind == "VWMA":
        return vwma(x, b.v, n)
    return sma(x, n)


def true_range(b, first=True):
    out = [b.h[0] - b.l[0] if first else NA]
    for i in range(1, b.n):
        out.append(max(b.h[i], b.c[i - 1]) - min(b.l[i], b.c[i - 1]))
    return out


def atr(b, n):
    return wilder(true_range(b), n)


def crosses(x, y):
    """+1 where x goes above y, -1 where it goes below, 0 elsewhere."""
    out = Ev([0])
    for i in range(1, len(x)):
        now, was = x[i] - y[i], x[i - 1] - y[i - 1]
        out.append(1 if now > 0 and was <= 0 else -1 if now < 0 and was >= 0 else 0)
    return out


def line_fit(w):
    """Least squares line through (0, w[0]) … (n-1, w[n-1]): (value at 0, slope)."""
    n = len(w)
    mx, my = (n - 1) / 2, math.fsum(w) / n
    sxx = math.fsum((k - mx) ** 2 for k in range(n))
    slope = math.fsum((k - mx) * (v - my) for k, v in enumerate(w)) / sxx if sxx else 0.0
    return my - slope * mx, slope


def pearson(p, q):
    n = len(p)
    mp, mq = math.fsum(p) / n, math.fsum(q) / n
    spq = math.fsum((a - mp) * (b - mq) for a, b in zip(p, q))
    spp, sqq = math.fsum((a - mp) ** 2 for a in p), math.fsum((b - mq) ** 2 for b in q)
    return spq / math.sqrt(spp * sqq) if spp and sqq else NA


def smoothing(b, x, i):
    """The optional smoothing line that several scripts share."""
    kind, n, k = i("Smoothing type", "None"), i("Smoothing length", 14), i("Smoothing BB StdDev", 2.0)
    none = [NA] * b.n
    line = none if kind == "None" else ma(b, x, n, "SMA" if kind.startswith("SMA +") else kind)
    up = dn = none
    if kind.startswith("SMA +"):
        d = stdev(x, n)
        up, dn = each(lambda m, s: m + k * s, line, d), each(lambda m, s: m - k * s, line, d)
    return {"Smoothing line": line, "Smoothing upper band": up, "Smoothing lower band": dn}


SMOOTH_BB = {"Smoothing type": "SMA + Bollinger Bands"}
SMOOTH_EMA = {"Smoothing type": "EMA", "Smoothing length": 9}


def pivots(x, left, right, sign):
    """x[i] where none of the left values before it lies beyond it and it lies beyond the right
    ones after it, placed on the bar that confirms it (right bars later). So the newest of equal
    ones it is. Where x begins there may be fewer before it."""
    out = [NA] * len(x)
    for i in range(left, len(x) - right):
        # An unchanged close leaves an RSI unchanged but for rounding: that is a tie, not a swing.
        before, after = (sum(sign * (x[i] - y) > hair * 1e-12 * abs(y) for y in ys if not isna(y)) for ys, hair in ((x[i - left:i], -1), (x[i + 1:i + right + 1], 1)))
        if not isna(x[i]) and before == sum(not isna(y) for y in x[i - left:i]) and after == right:
            out[i + right] = x[i]
    return out


def above(x, y):
    """x > y as the language has it: numbers no more than 1e-10 apart are equal, so that how a sum
    was rounded does not count."""
    return x - y > 1e-10
