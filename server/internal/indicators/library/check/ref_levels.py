"""Trendlines, key levels, missed pivots and other drawings that follow the trend."""
import math

from refcore import NA, Ev, Obj, above, atr, crosses, diff, each, ema, highest, isna, lowest, pivots, ref, sma, wilder


def straight(b, on, n, move, d, limit):
    """Support (d = 1) or resistance (d = -1) lines: the active line's price per bar,
    the bars that break one, and every line drawn."""
    unit, half = atr(b, 14), n
    piv = pivots(b.l if d == 1 else b.h, n, n, -d)
    prev, live, count = None, None, 0
    price, broken, lines = [], [], []

    def beyond(j, line):
        x0, y0, s = line
        return above(0, (b.c[j] - (y0 + s * (j - x0))) * d)
    for j in range(b.n):
        hit = 0
        if live:
            count = count + 1 if beyond(j, live) else 0
            lines[-1][2:] = [j, live[1] + live[2] * (j - live[0])]
            if count >= limit:
                live, hit = None, 1
        if on and not isna(piv[j]):
            here = (j - half, piv[j])
            if prev and (here[1] - prev[1]) * d > move * unit[j]:
                live = (prev[0], prev[1], (here[1] - prev[1]) / (here[0] - prev[0]))
                count = 0
                while count < n and beyond(j - count, live):
                    count += 1
                lines.append([live[0], live[1], j, live[1] + live[2] * (j - live[0])])
                if count >= limit:
                    live, hit = None, 1
            prev = here
        price.append(live[1] + live[2] * (j - live[0]) if live else NA)
        broken.append(hit)
    return price, broken, lines


@ref("auto_trendlines", {"Major swing bars": 10, "Major minimum move (ATRs)": 1.0, "Show minor lines": False}, {"Closes beyond that break a line": 1})
def _(b, i):
    k = i("Closes beyond that break a line", 3)
    big = (i("Show major lines", True), i("Major swing bars", 25), i("Major minimum move (ATRs)", 5.0))
    small = (i("Show minor lines", True), i("Minor swing bars", 5), i("Minor minimum move (ATRs)", 2.0))
    ms, mr, ns, nr = (straight(b, *size, d, k) for size, d in ((big, 1), (big, -1), (small, 1), (small, -1)))
    return {"Major support": ms[0], "Major resistance": mr[0], "Minor support": ns[0], "Minor resistance": nr[0],
            "shape:Break up": Ev(each(max, mr[1], nr[1])), "shape:Break down": Ev(each(max, ms[1], ns[1])),
            "lines": Obj(ms[2] + mr[2] + ns[2] + nr[2])}


def profile(bars, rows, pct):
    """Point of control and value area of bars given as (high, low, volume)."""
    top, bottom = max(x[0] for x in bars), min(x[1] for x in bars)
    size = (top - bottom) / rows
    if size == 0:
        return bottom, bottom, bottom
    vol = []
    for r in range(rows):
        lo, hi = bottom + r * size, bottom + (r + 1) * size
        parts = []
        for h, l, v in bars:
            if h == l:
                parts.append(v if min(int((h - bottom) / size), rows - 1) == r else 0)
            else:
                parts.append(v * max(min(h, hi) - max(l, lo), 0) / (h - l))
        vol.append(math.fsum(parts))
    # Rows filled alike (a tie but for rounding): the one nearest the middle.
    full = [r for r in range(rows) if vol[r] >= max(vol) * (1 - 1e-9)]
    poc = min(full, key=lambda r: abs(2 * r - (rows - 1)))
    a = z = poc
    goal, have = math.fsum(vol) * pct / 100, vol[poc]
    while have < goal and (a > 0 or z < rows - 1):
        up, down = vol[z + 1] if z < rows - 1 else -1, vol[a - 1] if a > 0 else -1
        if up >= down * (1 - 1e-9):
            z, have = z + 1, have + up
        else:
            a, have = a - 1, have + down
    return bottom + (poc + .5) * size, bottom + (z + 1) * size, bottom + a * size


@ref("auto_key_levels", {"Period": "Week", "Profile rows": 12}, {"Period": "Week", "Profile rows": 50, "Value area (%)": 68.0},
     {"Period": "Quarter"}, {"Period": "Year", "Profile rows": 100})
def _(b, i):
    frame = i("Period", "Auto")
    frame = {"Auto": "Session" if b.intraday else "Month", "Day": "Session"}.get(frame, frame)
    begin = [j for j, s in enumerate(b.starts(frame)) if s] + [b.n]
    rows, pct = i("Profile rows", 24), i("Value area (%)", 70.0)
    cols, prev = [[] for _ in range(8)], [NA] * 7
    for a, z in zip(begin, begin[1:]):
        for j in range(a, z):
            for c, v in zip(cols, [b.o[a]] + prev):
                c.append(v)
        prev = [b.o[a], max(b.h[a:z]), min(b.l[a:z]), b.c[z - 1], *profile(list(zip(b.h, b.l, b.v))[a:z], rows, pct)]
    names = ["Open", "Previous open", "Previous high", "Previous low", "Previous close", "Previous POC", "Previous VAH", "Previous VAL"]
    return {**dict(zip(names, cols)), "labels": Obj([b.n, c[-1]] for c in cols[2:])}


@ref("power_law", {"Bitcoin symbols only": False}, {"Bitcoin symbols only": False, "Lower line factor": 0.5},
     {"Bitcoin symbols only": False, "Coefficients": "Fit to the chart"}, {"Bitcoin symbols only": False, "Coefficients": "Fit to the chart"})
def _(b, i):
    off, k = i("Bitcoin symbols only", True), i("Lower line factor", 0.42)  # neither series is bitcoin's
    days = [(t / 1000 - 1230940800) / 86400 for t in b.t]
    if i("Coefficients", "Published") == "Published":
        model, power = [1.0117e-17 * d ** 5.82 for d in days], [5.82] * b.n
    else:
        x, y = [math.log10(d) for d in days], [math.log10(c) for c in b.c]
        model, power = [NA] * b.n, [NA] * b.n
        for j in range(b.n - 60, b.n):
            m = j + 1
            ax, ay = math.fsum(x[:m]) / m, math.fsum(y[:m]) / m
            s = math.fsum((p - ax) * (q - ay) for p, q in zip(x[:m], y[:m])) / math.fsum((p - ax) ** 2 for p in x[:m])
            model[j], power[j] = 10 ** (ay + s * (x[j] - ax)), s
    if off:
        model = [NA] * b.n
    return {"Model": model, "Upper line": [v / k for v in model], "Lower line": [v * k for v in model], "Exponent": power}


def rsi_of(x, n):
    up = wilder([NA] + [max(v, 0.0) for v in diff(x)[1:]], n)
    down = wilder([NA] + [max(-v, 0.0) for v in diff(x)[1:]], n)
    return each(lambda u, d: 100 * u / (u + d) if u + d else 100.0, up, down)


@ref("momentum_divergence", {"RSI length": 14, "Momentum length": 10, "Bars back": 60}, {"Overbought": 60.0, "Oversold": 40.0, "Swing bars": 3})
def _(b, i):
    n, r, m = i("Swing bars", 2), rsi_of(b.c, i("RSI length", 21)), diff(b.c, i("Momentum length", 20))
    back, hot, cold = i("Bars back", 200), i("Overbought", 70.0), i("Oversold", 30.0)
    out, lines = {1: Ev([0] * b.n), -1: Ev([0] * b.n)}, Obj()
    for d, x, limit in ((1, b.h, hot), (-1, b.l, cold)):
        swing = [j - n for j, v in enumerate(pivots(x, n, n, d)) if not isna(v)]
        for a, p in enumerate(swing):
            for q in reversed(swing[:a]):
                if p - q > back or any(d * x[k] > d * x[p] for k in range(q, p)):
                    break
                stretched = any(not isna(v) and d * v >= d * limit for v in r[q:p + 1])
                if d * m[p] < d * m[q] and stretched and x[q] != x[p]:
                    out[d][p + n] = p - q
                    lines.append([q, x[q], p, x[p]])
                    break
    return {"Bearish divergence span": out[1], "Bullish divergence span": out[-1], "lines": lines}


@ref("macd_stochastic_reversal", {"Overbought": 50.0, "Oversold": 50.0}, {"Stochastic length": 40, "Stochastic smoothing": 5})
def _(b, i):
    x = b.src(i("Source", "close"))
    macd = each(lambda p, q: p - q, ema(x, i("MACD fast length", 12)), ema(x, i("MACD slow length", 26)))
    n = i("Stochastic length", 70)
    k = sma(each(lambda c, h, l: 100 * (c - l) / (h - l), b.c, highest(b.h, n), lowest(b.l, n)), i("Stochastic smoothing", 10))
    hot, cold = i("Overbought", 70.0), i("Oversold", 30.0)
    x0 = crosses(macd, [0.0] * b.n)
    return {"shape:Buy": Ev([int(c == 1 and v < cold) for c, v in zip(x0, k)]),
            "shape:Sell": Ev([int(c == -1 and v > hot) for c, v in zip(x0, k)])}


def period_pivots(b, keys):
    """Each period after the first: [first bar, bar after the last, pivot from the period before]."""
    begin = [j for j in range(b.n) if j == 0 or keys[j] != keys[j - 1]] + [b.n]
    out = []
    for a, m, z in zip(begin, begin[1:], begin[2:]):
        out.append((m, z, (max(b.h[a:m]) + min(b.l[a:m]) + b.c[m - 1]) / 3))
    return out


@ref("intraday_pivots", {"Pivot period": "8 hours", "@": "synth"}, {"Pivot period": "1 day", "@": "synth"})
def _(b, i):
    frame = i("Pivot period", "4 hours")
    hours = {"1 day": 24}.get(frame) or int(frame.split()[0])
    pivot, missed, lines = [NA] * b.n, Ev([0] * b.n), Obj()
    if b.intraday:
        for a, z, y in period_pivots(b, [t // (hours * 3_600_000) for t in b.t]):
            pivot[a:z] = [y] * (z - a)
            if touched(b, a, z, y) is None and z < b.n:
                missed[z] = y
                lines.append([a, y, z - 1, y])
    return {"Pivot": pivot, "Missed pivot": missed, "lines": lines}


def touched(b, a, z, y):
    return next((j for j in range(a, z) if not above(b.l[j], y) and not above(y, b.h[j])), None)


@ref("missed_pivots", {"Weekly pivots": False}, {"Daily pivots": False, "Monthly pivots": False})
def _(b, i):
    out, lines = {}, Obj()
    for name, frame in (("Daily", "Session"), ("Weekly", "Week"), ("Monthly", "Month")):
        waiting = [0] * b.n
        if i(name + " pivots", True):
            for a, z, y in period_pivots(b, b.period(frame)):
                if z == b.n or touched(b, a, z, y) is not None:
                    continue
                end = touched(b, z, b.n, y)
                lines.append([a, y, b.n - 1 if end is None else end, y])
                for j in range(z, b.n if end is None else end):
                    waiting[j] += 1
        out[name + " pivots waiting"] = waiting
    return {**out, "lines": lines}


@ref("ghost_pivots", {"Monthly pivots": False})
def _(b, i):
    out, lines = {}, Obj()
    for name, frame in (("Weekly", "Week"), ("Monthly", "Month"), ("Quarterly", "Quarter")):
        alive = [0] * b.n
        if i(name + " pivots", True):
            for a, _, y in period_pivots(b, b.period(frame)):
                end = touched(b, a, b.n, y)
                if end is None:
                    lines.append([a, y, b.n - 1, y])
                for j in range(a, b.n if end is None else end):
                    alive[j] += 1
        out[name + " ghosts"] = alive
    return {**out, "lines": lines, "labels": Obj([r[2], r[1]] for r in lines)}


@ref("multi_period", {"Period": "1 week"}, {"Period": "1 week"}, {"Period": "3 months", "Show open to close": False})
def _(b, i):
    frame = {"Auto": "Session" if b.intraday else "Month", "1 week": "Week", "3 months": "Quarter"}[i("Period", "Auto")]
    begin = [j for j, s in enumerate(b.starts(frame)) if s] + [b.n]
    o, h, l, boxes = [], [], [], Obj()
    for a, z in zip(begin, begin[1:]):
        for j in range(a, z):
            o.append(b.o[a])
            h.append(max(b.h[a:j + 1]))
            l.append(min(b.l[a:j + 1]))
        boxes.append([a, h[-1], z - 1, l[-1]])
        if i("Show open to close", True):
            boxes.append([a, max(b.o[a], b.c[z - 1]), z - 1, min(b.o[a], b.c[z - 1])])
    return {"Period open": o, "Period high": h, "Period low": l, "boxes": boxes}
