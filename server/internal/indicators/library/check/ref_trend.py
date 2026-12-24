"""Trend indicators, stops, pivots and swing drawings."""
import math

from refcore import (NA, Ev, Obj, atr, diff, each, ema, highest, isna, lag, lowest, pearson, pivots, ref, total, true_range, wilder)


@ref("supertrend", {"ATR length": 14, "Factor": 2.0})
def _(b, i):
    n, k = i("ATR length", 10), i("Factor", 3.0)
    a = atr(b, n)
    up, dn = [NA] * b.n, [NA] * b.n
    trend, lower, upper = -1, None, None
    for j in range(b.n):
        if isna(a[j]):
            continue
        lo, hi = b.hl2[j] - k * a[j], b.hl2[j] + k * a[j]
        if lower is not None:
            was = b.c[j - 1]
            lo = max(lo, lower) if was >= lower else lo
            hi = min(hi, upper) if was <= upper else hi
            if trend == 1 and b.c[j] < lo:
                trend = -1
            elif trend == -1 and b.c[j] > hi:
                trend = 1
        lower, upper = lo, hi
        (up if trend == 1 else dn)[j] = lo if trend == 1 else hi
    return {"Up trend": up, "Down trend": dn, "Price middle": b.ohlc4}


@ref("psar", {"Start": 0.01, "Increment": 0.01, "Max value": 0.1})
def _(b, i):
    a0, step, top = i("Start", 0.02), i("Increment", 0.02), i("Max value", 0.2)
    out = [NA]
    long = b.c[1] > b.c[0]
    ep, af = (b.h[1], a0) if long else (b.l[1], a0)
    sar = b.l[0] if long else b.h[0]
    for j in range(1, b.n):
        if j > 1:
            sar = sar + af * (ep - sar)
            # Charting platforms look for the turn first and keep the line out of the range of
            # the two bars before afterwards; Wilder's text has it the other way round.
            if long and b.l[j] < sar or not long and b.h[j] > sar:
                long, sar, af = not long, ep, a0
                sar = min(sar, b.l[j]) if long else max(sar, b.h[j])
                ep = b.h[j] if long else b.l[j]
            elif (b.h[j] > ep) if long else (b.l[j] < ep):
                ep, af = b.h[j] if long else b.l[j], min(af + step, top)
            sar = min(sar, b.l[j - 1], b.l[j - 2]) if long else max(sar, b.h[j - 1], b.h[j - 2])
        out.append(sar)
    return {"ParabolicSAR": out}


def directional(b, di, smooth):
    plus, minus = [NA], [NA]
    for j in range(1, b.n):
        up, down = b.h[j] - b.h[j - 1], b.l[j - 1] - b.l[j]
        plus.append(up if up > down and up > 0 else 0.0)
        minus.append(down if down > up and down > 0 else 0.0)
    tr = wilder(true_range(b, False), di)
    p = each(lambda m, t: 100 * m / t, wilder(plus, di), tr)
    m = each(lambda x, t: 100 * x / t, wilder(minus, di), tr)
    return p, m, wilder(each(lambda x, y: 100 * abs(x - y) / (x + y), p, m), smooth)


@ref("dmi", {"ADX smoothing": 9, "DI length": 20})
def _(b, i):
    p, m, a = directional(b, i("DI length", 14), i("ADX smoothing", 14))
    return {"ADX": a, "+DI": p, "-DI": m}


@ref("adx")
def _(b, i):
    return {"ADX": directional(b, i("DI length", 14), i("ADX smoothing", 14))[2]}


def aroon(b, n):
    up, down = [NA] * b.n, [NA] * b.n
    for j in range(n, b.n):
        ago = range(n + 1)
        up[j] = 100 * (n - min(ago, key=lambda k: (-b.h[j - k], k))) / n
        down[j] = 100 * (n - min(ago, key=lambda k: (b.l[j - k], k))) / n
    return up, down


@ref("aroon", {"Length": 25})
def _(b, i):
    up, down = aroon(b, i("Length", 14))
    return {"Aroon up": up, "Aroon down": down}


@ref("aroon_osc", {"Length": 25})
def _(b, i):
    up, down = aroon(b, i("Length", 14))
    return {"Oscillator": each(lambda p, q: p - q, up, down), "Zero": [0] * b.n}


@ref("vortex", {"Length": 21})
def _(b, i):
    n = i("Length", 14)
    tr = total(true_range(b), n)
    plus = total(each(lambda h, l: abs(h - l), b.h, lag(b.l)), n)
    minus = total(each(lambda l, h: abs(l - h), b.l, lag(b.h)), n)
    return {"VI+": each(lambda x, t: x / t, plus, tr), "VI-": each(lambda x, t: x / t, minus, tr)}


@ref("chande_kroll", {"ATR length": 14, "ATR multiplier": 2.0, "Stop length": 5})
def _(b, i):
    p, x, q = i("ATR length", 10), i("ATR multiplier", 1.0), i("Stop length", 9)
    a = atr(b, p)
    first_high = each(lambda h, v: h - x * v, highest(b.h, p), a)
    first_low = each(lambda v, w: v + x * w, lowest(b.l, p), a)
    return {"Stop long": lowest(first_low, q), "Stop short": highest(first_high, q)}


@ref("chandelier", {"Show": "Both", "Use closes for the extremes": True}, {"Length": 10, "ATR multiplier": 2.0})
def _(b, i):
    n, k, closes = i("Length", 22), i("ATR multiplier", 3.0), i("Use closes for the extremes", False)
    a = atr(b, n)
    long = each(lambda h, v: h - k * v, highest(b.c if closes else b.h, n), a)
    short = each(lambda h, v: h + k * v, lowest(b.c if closes else b.l, n), a)
    if i("Show", "Active side") == "Both":
        return {"Long stop": long, "Short stop": short}
    side, is_long = True, []
    for j in range(b.n):
        if j and b.c[j] > short[j - 1]:
            side = True
        elif j and b.c[j] < long[j - 1]:
            side = False
        is_long.append(side)
    return {"Long stop": each(lambda s, v: v if s else NA, is_long, long),
            "Short stop": each(lambda s, v: NA if s else v, is_long, short)}


@ref("volatility_stop", {"Length": 10, "Multiplier": 3.0})
def _(b, i):
    x, n, k = b.src(i("Source", "close")), i("Length", 20), i("Multiplier", 2.0)
    a, tr = atr(b, n), true_range(b)
    out = []
    up, best, stop = True, x[0], x[0] - tr[0]
    for j in range(b.n):
        room = tr[j] if isna(a[j]) else k * a[j]
        if j:
            best = max(best, x[j]) if up else min(best, x[j])
            stop = max(stop, best - room) if up else min(stop, best + room)
            if (x[j] < stop) if up else (x[j] > stop):
                up, best = not up, x[j]
                stop = x[j] - room if up else x[j] + room
        out.append(stop)
    return {"Volatility stop": out}


@ref("trend_strength_index", {"Length": 30, "Source": "hl2"})
def _(b, i):
    x, n = b.src(i("Source", "close")), i("Length", 14)
    r = [NA] * (n - 1) + [pearson(x[j - n + 1:j + 1], range(n)) for j in range(n - 1, b.n)]
    return {"Trend strength": r, "Zero": [0] * b.n}


@ref("fractals", {"Periods": 5})
def _(b, i):
    n = i("Periods", 2)
    return {"shape:Up fractal": Ev([int(not isna(v)) for v in pivots(b.h, n, n, 1)]),
            "shape:Down fractal": Ev([int(not isna(v)) for v in pivots(b.l, n, n, -1)])}


@ref("pivots_hl", {"Pivot high left bars": 5, "Pivot high right bars": 3})
def _(b, i):
    rh, rl = i("Pivot high right bars", 10), i("Pivot low right bars", 10)
    top = pivots(b.h, i("Pivot high left bars", 10), rh, 1)
    bottom = pivots(b.l, i("Pivot low left bars", 10), rl, -1)
    rows = [[j - rh, v] for j, v in enumerate(top) if not isna(v)] + [[j - rl, v] for j, v in enumerate(bottom) if not isna(v)]
    return {"Pivot high": Ev([0 if isna(v) else v for v in top]), "Pivot low": Ev([0 if isna(v) else v for v in bottom]),
            "labels": Obj(rows)}


def previous_periods(b, frame):
    """Per bar: open, high, low, close of the last finished period and this period's open."""
    key, out, prev, cur = b.period(frame), [], None, None
    for j in range(b.n):
        if j == 0 or key[j] != key[j - 1]:
            prev, cur = cur, [b.o[j], b.h[j], b.l[j], b.c[j]]
        else:
            cur = [cur[0], max(cur[1], b.h[j]), min(cur[2], b.l[j]), b.c[j]]
        out.append((prev, cur[0]))
    return out


FRAMES = {"Daily": "Session", "Weekly": "Week", "Monthly": "Month", "Quarterly": "Quarter", "Yearly": "Year"}


def levels(kind, prev, today):
    """R1…R5, S1…S5 and P of one period, from the tables in the literature."""
    o, h, l, c = prev
    r, p = h - l, (h + l + c) / 3
    if kind == "Fibonacci":
        res, sup = [p + r * k for k in (.382, .618, 1)], [p - r * k for k in (.382, .618, 1)]
    elif kind == "Woodie":
        p = (h + l + today + today) / 4
        r3, s3 = h + 2 * (p - l), l - 2 * (h - p)
        res, sup = [2 * p - l, p + r, r3, r3 + r], [2 * p - h, p - r, s3, s3 - r]
    elif kind == "Classic":
        res, sup = [2 * p - l, p + r, p + 2 * r, p + 3 * r], [2 * p - h, p - r, p - 2 * r, p - 3 * r]
    elif kind == "DM":
        x = h + l + c + (c if c == o else h if c > o else l)
        p, res, sup = x / 4, [x / 2 - l], [x / 2 - h]
    elif kind == "Camarilla":
        res = [c + r * 1.1 / d for d in (12, 6, 4, 2)] + [h / l * c]
        sup = [c - r * 1.1 / d for d in (12, 6, 4, 2)] + [c - (h / l * c - c)]
    else:
        res = [2 * p - l, p + (h - l), 2 * p + (h - 2 * l), 3 * p + (h - 3 * l), 4 * p + (h - 4 * l)]
        sup = [2 * p - h, p - (h - l), 2 * p - (2 * h - l), 3 * p - (3 * h - l), 4 * p - (4 * h - l)]
    return [p] + res + [NA] * (5 - len(res)) + sup + [NA] * (5 - len(sup))


@ref("pivots_standard", *[{"Type": t, "Pivots timeframe": f} for t, f in
                          (("Fibonacci", "Weekly"), ("Woodie", "Daily"), ("Classic", "Quarterly"), ("DM", "Weekly"),
                           ("Camarilla", "Yearly"), ("Camarilla", "Monthly"), ("Woodie", "Monthly"))])
def _(b, i):
    kind, frame = i("Type", "Traditional"), i("Pivots timeframe", "Auto")
    frame = FRAMES.get(frame) or ("Week" if b.intraday else "Month")
    names = ["P"] + ["R%d" % k for k in range(1, 6)] + ["S%d" % k for k in range(1, 6)]
    rows = [levels(kind, prev, today) if prev else [NA] * 11 for prev, today in previous_periods(b, frame)]
    out = {name: [r[k] for r in rows] for k, name in enumerate(names)}
    first = [j for j, s in enumerate(b.starts(frame)) if s and j > 0][-i("Number of pivots back", 15):]
    lines, labels = Obj(), Obj()
    for j, end in zip(first, first[1:] + [b.n]):
        for y in rows[j]:
            if not isna(y):
                lines.append([j, y, end - 1, y])
                labels.append([j, y])
    return {**out, "lines": lines, "labels": labels}


def swings(b, depth, need):
    """The swing points by the rule in the zigzag script's header: list of
    [bar, price, +1 high or -1 low] and the last swing's price on every bar."""
    half = max(depth // 2, 1)
    tops, bottoms = pivots(b.h, half, half, 1), pivots(b.l, half, half, -1)
    pts, last = [], []
    for j in range(b.n):
        for y, d in ((tops[j], 1), (bottoms[j], -1)):
            if isna(y):
                continue
            if pts and pts[-1][2] == d:
                if d * y > d * pts[-1][1]:
                    pts[-1] = [j - half, y, d]
            elif not pts or abs(y - pts[-1][1]) >= need(j, pts[-1][1]):
                pts.append([j - half, y, d])
        last.append(pts[-1][1] if pts else NA)
    return pts, last


@ref("zigzag", {"Price deviation for reversals (%)": 10.0, "Pivot legs": 20}, {"Price deviation for reversals (%)": 1.0, "Pivot legs": 5})
def _(b, i):
    dev = i("Price deviation for reversals (%)", 5.0) / 100
    pts, last = swings(b, i("Pivot legs", 10), lambda j, y: dev * y)
    lines = Obj([p[0], p[1], q[0], q[1]] for p, q in zip(pts, pts[1:]))
    if pts:
        lines.append([pts[-1][0], pts[-1][1], b.n - 1, b.c[-1]])
    return {"Last swing": last, "lines": lines, "labels": Obj([p[0], p[1]] for p in pts)}


def atr_swings(b, i):
    a, k = atr(b, 10), i("Deviation (ATRs)", 3.0)
    return swings(b, i("Depth", 10), lambda j, y: 0 if isna(a[j]) else k * a[j])


FIB = (0, .236, .382, .5, .618, .786, 1, 1.618, 2.618)


@ref("auto_fib_retracement", {"Reverse": True, "Deviation (ATRs)": 6.0}, {"Show 1.618 and 2.618": False, "Depth": 20})
def _(b, i):
    pts, last = atr_swings(b, i)
    p, q = pts[-2], pts[-1]
    start, end = (q, p) if i("Reverse", False) else (p, q)
    ks = FIB if i("Show 1.618 and 2.618", True) else FIB[:-2]
    ys = [end[1] * (1 - k) + start[1] * k for k in ks]
    return {"Last swing": last, "lines": Obj([[p[0], p[1], q[0], q[1]]] + [[p[0], y, b.n - 1, y] for y in ys]),
            "labels": Obj([p[0], y] for y in ys)}


@ref("auto_fib_extension", {"Reverse": True})
def _(b, i):
    pts, last = atr_swings(b, i)
    p, q, r = pts[-3:]
    move = (q[1] - p[1]) * (-1 if i("Reverse", False) else 1)
    ys = [r[1] + k * move for k in FIB]
    return {"Last swing": last, "lines": Obj([p[:2] + q[:2], q[:2] + r[:2]] + [[r[0], y, b.n - 1, y] for y in ys]),
            "labels": Obj([r[0], y] for y in ys)}


@ref("auto_pitchfork", {"Type": "Schiff"}, {"Type": "Modified Schiff", "Show 0.5 lines": False})
def _(b, i):
    pts, last = atr_swings(b, i)
    (ax, ay, _), (bx, by, _), (cx, cy, _) = pts[-3:]
    kind, end = i("Type", "Original"), b.n - 1
    x0, y0 = (ax + bx) / 2 if kind == "Modified Schiff" else ax, ay if kind == "Original" else (ay + by) / 2
    slope = ((by + cy) / 2 - y0) / ((bx + cx) / 2 - x0)

    def median(x):
        return y0 + slope * (x - x0)

    def parallel(x, off):
        return [x, median(x) + off, end, median(end) + off]
    db, dc = by - median(bx), cy - median(cx)
    rows = [parallel(math.floor(x0), 0), parallel(bx, db), parallel(cx, dc), [bx, by, cx, cy]]
    if i("Show 0.5 lines", True):
        rows += [parallel(bx, db / 2), parallel(cx, dc / 2)]
    return {"Last swing": last, "lines": Obj(rows)}


@ref("rwi", {"Shortest span": 8, "Longest span": 64}, {"Longest span": 7})
def _(b, i):
    least, most = i("Shortest span", 2), i("Longest span", 14)
    tr = true_range(b)
    up, down = [], []
    for j in range(b.n):
        if j < most:
            up.append(NA)
            down.append(NA)
            continue
        walk = {n: math.fsum(tr[j - n:j]) / math.sqrt(n) for n in range(least, most + 1)}
        up.append(max((b.h[j] - b.l[j - n]) / w for n, w in walk.items() if w > 0))
        down.append(max((b.h[j - n] - b.l[j]) / w for n, w in walk.items() if w > 0))
    return {"High": up, "Low": down}


@ref("elder_impulse", {"EMA length": 22}, {"MACD fast length": 5, "MACD slow length": 35, "MACD signal length": 5})
def _(b, i):
    avg = ema(b.c, i("EMA length", 13))
    line = each(lambda p, q: p - q, ema(b.c, i("MACD fast length", 12)), ema(b.c, i("MACD slow length", 26)))
    hist = each(lambda p, q: p - q, line, ema(line, i("MACD signal length", 9)))
    def way(p, q):
        return NA if isna(p) or isna(q) else (min(p, q) > 0) - (max(p, q) < 0)
    return {"Histogram": hist, "Impulse": each(way, diff(avg), diff(hist))}


@ref("atr_stop", {"ATR length": 14, "Multiplier": 2.5}, {"Source": "hl2"})
def _(b, i):
    x, k = b.src(i("Source", "close")), i("Multiplier", 3.0)
    a = atr(b, i("ATR length", 21))
    below, above, stop, up = [], [], NA, True
    for v, r in zip(x, a):
        if not isna(r):
            if isna(stop):
                stop = v - k * r
            elif up and v < stop or not up and v > stop:
                up = not up
                stop = v - k * r if up else v + k * r
            else:
                stop = max(stop, v - k * r) if up else min(stop, v + k * r)
        below.append(stop if up else NA)
        above.append(NA if up else stop)
    return {"Stop below": below, "Stop above": above}


@ref("asi", {"Limit move": 3.0}, {"Limit move": 300.0})
def _(b, i):
    swing = [0.0]
    for j in range(1, b.n):
        o, h, l, c, o1, c1 = b.o[j], b.h[j], b.l[j], b.c[j], b.o[j - 1], b.c[j - 1]
        up, down, tall = abs(h - c1), abs(l - c1), h - l
        most = max(up, down, tall)
        # Wilder's three cases, the first that holds
        r = (up - 0.5 * down if up == most else down - 0.5 * up if down == most else tall) + 0.25 * abs(c1 - o1)
        swing.append(50 * ((c - c1) + 0.5 * (c - o) + 0.25 * (c1 - o1)) / r * max(up, down) / i("Limit move", 10.0) if r else 0.0)
    return {"ASI": [math.fsum(swing[:j + 1]) for j in range(b.n)], "Swing index": swing}
