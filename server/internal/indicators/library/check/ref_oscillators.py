"""Oscillators and momentum."""
import math

from refcore import (NA, SMOOTH_BB, SMOOTH_EMA, Ev, Obj, above, crosses, diff, each, ema, highest, isna, lag, lowest, mean_dev,
                     line_fit, pearson, pivots, recursive, ref, sma, smoothing, stdev, total, vwma, wilder, windows, wma)
from ref_levels import rsi_of
from ref_trend import directional


def minus(x, y):
    return each(lambda p, q: p - q, x, y)


def stoch(c, h, l, n, flat=NA):
    return each(lambda v, a, z: 100 * (v - z) / (a - z) if a != z and not isna(a) else (NA if isna(a) else flat), c, highest(h, n), lowest(l, n))


def divergences(b, x, i, on, hidden):
    on, hidden = i("Show divergence", on), i("Show hidden divergence", hidden)
    left, right = i("Pivot left bars", 5), i("Pivot right bars", 5)
    lo, hi = i("Minimum bars between pivots", 5), i("Maximum bars between pivots", 60)
    out, lines, tags = {}, Obj(), Obj()
    for name, d, price in (("Bullish divergence", 1, b.l), ("Bearish divergence", -1, b.h)):
        marks = Ev([0] * b.n)
        found = [j - right for j, v in enumerate(pivots(x, left, right, -d)) if not isna(v)]
        for p, q in zip(found, found[1:]):
            if not on or not lo <= q - p <= hi:
                continue
            dp, dx = d * (price[q] - price[p]), d * (x[q] - x[p])
            kind = 1 if dp < 0 < dx else 2 if hidden and dx < 0 < dp else 0
            if kind:
                marks[q + right] = kind
                lines.append([p, x[p], q, x[q]])
                tags.append([q, x[q]])
        out[name] = marks
    return {**out, "lines": lines, "labels": tags}


@ref("rsi", {"RSI length": 7, "Show divergence": True, **SMOOTH_BB}, {"Source": "hl2", "Show divergence": True, "Show hidden divergence": True, **SMOOTH_EMA})
def _(b, i):
    r = rsi_of(b.src(i("Source", "close")), i("RSI length", 14))
    return {"RSI": r, "Middle base": [50] * b.n, **smoothing(b, r, i), **divergences(b, r, i, False, False)}


@ref("rsi_divergence", {"Pivot left bars": 3, "Pivot right bars": 3, "Minimum bars between pivots": 1, "Maximum bars between pivots": 30})
def _(b, i):
    r = rsi_of(b.src(i("Source", "close")), i("RSI length", 14))
    return {"RSI": r, **divergences(b, r, i, True, True)}


@ref("stochastic", {"%K length": 21, "%K smoothing": 3, "%D smoothing": 5})
def _(b, i):
    k = sma(stoch(b.c, b.h, b.l, i("%K length", 14)), i("%K smoothing", 1))
    return {"%K": k, "%D": sma(k, i("%D smoothing", 3))}


@ref("kdj", {"Smoothing type": "SMA"}, {"Length": 14, "K smoothing": 5})
def _(b, i):
    avg = sma if i("Smoothing type", "Wilder (1/N)") == "SMA" else wilder
    k = avg(stoch(b.c, b.h, b.l, i("Length", 9)), i("K smoothing", 3))
    d = avg(k, i("D smoothing", 3))
    return {"K": k, "D": d, "J": each(lambda p, q: 3 * p - 2 * q, k, d)}


@ref("stoch_rsi", {"K": 5, "D": 5, "RSI length": 21, "RSI source": "hlc3"})
def _(b, i):
    r = rsi_of(b.src(i("RSI source", "close")), i("RSI length", 14))
    k = sma(stoch(r, r, r, i("Stochastic length", 14)), i("K", 3))
    return {"K line": k, "D line": sma(k, i("D", 3))}


@ref("smi", {"%K length": 20, "%D length": 5, "EMA length": 8})
def _(b, i):
    n, m = i("%K length", 10), i("%D length", 3)
    hh, ll = highest(b.h, n), lowest(b.l, n)
    top = ema(ema(each(lambda c, h, l: c - (h + l) / 2, b.c, hh, ll), m), m)
    half = ema(ema(each(lambda h, l: (h - l) / 2, hh, ll), m), m)
    s = each(lambda p, q: 100 * p / q, top, half)
    return {"SMI": s, "SMI-based EMA": ema(s, i("EMA length", 3))}


def true_strength(x, long, short):
    d = diff(x)
    return each(lambda p, q: p / q, ema(ema(d, long), short), ema(ema([abs(v) for v in d], long), short))


@ref("smi_ergodic")
def _(b, i):
    e = true_strength(b.src(i("Source", "close")), i("Long length", 20), i("Short length", 5))
    return {"SMI": e, "Signal": ema(e, i("Signal line length", 5))}


@ref("smi_ergodic_osc")
def _(b, i):
    e = true_strength(b.src(i("Source", "close")), i("Long length", 20), i("Short length", 5))
    return {"SMI Ergodic Oscillator": minus(e, ema(e, i("Signal line length", 5)))}


@ref("tsi", {"Long length": 40, "Short length": 20, "Signal length": 10})
def _(b, i):
    t = [100 * v for v in true_strength(b.src(i("Source", "close")), i("Long length", 25), i("Short length", 13))]
    return {"True Strength Index": t, "Signal": ema(t, i("Signal length", 13))}


def cci_of(x, n):
    return each(lambda v, m, d: (v - m) / (0.015 * d), x, sma(x, n), mean_dev(x, n))


@ref("cci", SMOOTH_BB, {"Length": 50, "Source": "close", **SMOOTH_EMA})
def _(b, i):
    x = cci_of(b.src(i("Source", "hlc3")), i("Length", 20))
    return {"CCI": x, **smoothing(b, x, i)}


@ref("woodies_cci")
def _(b, i):
    x = b.src(i("Source", "hlc3"))
    slow, held = cci_of(x, i("CCI 14 length", 14)), []
    for j, v in enumerate(slow):
        k = j
        while k >= 0 and not isna(slow[k]) and (slow[k] >= 0) == (v >= 0):
            k -= 1
        held.append((j - k) * (1 if v >= 0 else -1) if not isna(v) else 0)
    return {"CCI 14": slow, "CCI histogram": slow, "CCI turbo": cci_of(x, i("CCI turbo length", 6)), "Bars on this side": held}


@ref("williams_r", {"Length": 28, "Source": "hl2"})
def _(b, i):
    return {"%R": [v - 100 for v in stoch(b.src(i("Source", "close")), b.h, b.l, i("Length", 14))]}


def roc(x, n):
    return each(lambda v, w: 100 * (v / w - 1), x, lag(x, n))


@ref("roc", {"Length": 63})
def _(b, i):
    return {"ROC": roc(b.src(i("Source", "close")), i("Length", 9))}


@ref("momentum", {"Length": 20, "Source": "hlc3"})
def _(b, i):
    return {"MOM": diff(b.src(i("Source", "close")), i("Length", 10))}


@ref("awesome")
def _(b, i):
    return {"AO": minus(sma(b.hl2, i("Fast length", 5)), sma(b.hl2, i("Slow length", 34)))}


@ref("cmo", {"Length": 20})
def _(b, i):
    d, n = diff(b.src(i("Source", "close"))), i("Length", 9)
    return {"Chande MO": each(lambda s, a: 100 * s / a, total(d, n), total([abs(v) for v in d], n))}


def macd_like(b, i, fast, slow, sig, relative, name):
    x = b.src(i("Source", "close"))
    avg = {"EMA": ema, "SMA": sma}
    f, s = (avg[i("Oscillator MA type", "EMA")](x, i(title, n)) for title, n in ((fast, 12), (slow, 26)))
    line = each(lambda p, q: 100 * (p / q - 1) if relative else p - q, f, s)
    signal = avg[i("Signal MA type", "EMA")](line, i(sig, 9))
    return {name: line, "Signal line": signal, "Histogram": minus(line, signal)}


@ref("macd", {"Oscillator MA type": "SMA"}, {"Signal MA type": "SMA", "Fast length": 8, "Slow length": 21, "Signal length": 5})
def _(b, i):
    return macd_like(b, i, "Fast length", "Slow length", "Signal length", False, "MACD")


@ref("ppo", {"Oscillator MA type": "SMA", "Signal MA type": "SMA"})
def _(b, i):
    return macd_like(b, i, "Short length", "Long length", "Signal length", True, "PPO")


@ref("pmo", {"First smoothing length": 20, "Second smoothing length": 10})
def _(b, i):
    n, m = i("First smoothing length", 35), i("Second smoothing length", 20)
    a = recursive(roc(b.src(i("Source", "close")), 1), n - 1, 2 / n)
    p = recursive([10 * v for v in a], m - 1, 2 / m)
    return {"PMO": p, "Signal line": ema(p, i("Signal length", 10))}


@ref("dpo", {"Centered": True}, {"Length": 40})
def _(b, i):
    n = i("Length", 21)
    m, back = sma(b.c, n), n // 2 + 1
    return {"Detrended Price Oscillator": minus(lag(b.c, back), m) if i("Centered", False) else minus(b.c, lag(m, back))}


@ref("trix", {"Length": 9})
def _(b, i):
    n = i("Length", 18)
    return {"TRIX": [10000 * v for v in diff(ema(ema(ema([math.log(v) for v in b.src(i("Source", "close"))], n), n), n))]}


def ultimate(b, n1, n2, n3):
    low = each(min, b.l[1:], b.c)
    bp = [NA] + minus(b.c[1:], low)
    tr = [NA] + minus(each(max, b.h[1:], b.c), low)
    a = [each(lambda p, q: p / q, total(bp, n), total(tr, n)) for n in (n1, n2, n3)]
    return each(lambda x, y, z: 100 * (4 * x + 2 * y + z) / 7, *a)


@ref("ultimate", {"Fast length": 5, "Middle length": 10, "Slow length": 40})
def _(b, i):
    return {"UO": ultimate(b, i("Fast length", 7), i("Middle length", 14), i("Slow length", 28))}


@ref("kst", {"ROC length 4": 40, "SMA length 4": 20, "Signal line length": 5})
def _(b, i):
    rows = [(k, i("ROC length %d" % k, r), i("SMA length %d" % k, s)) for k, r, s in ((1, 10, 10), (2, 15, 10), (3, 20, 10), (4, 30, 15))]
    k = each(lambda *v: math.fsum(v), *[[w * x for x in sma(roc(b.c, r), s)] for w, r, s in rows])
    return {"KST": k, "Signal": sma(k, i("Signal line length", 9))}


@ref("special_k")
def _(b, i):
    table = ((10, 10, 1), (15, 10, 2), (20, 10, 3), (30, 15, 4), (40, 50, 1), (65, 65, 2), (75, 75, 3), (100, 100, 4),
             (195, 130, 1), (265, 130, 2), (390, 130, 3), (530, 195, 4))
    x, n = b.src(i("Source", "close")), i("Signal length", 100)
    k = each(lambda *v: math.fsum(v), *[[w * v for v in sma(roc(x, r), s)] for r, s, w in table])
    return {"Special K": k, "Signal": sma(sma(k, n), n)}


@ref("coppock", {"WMA length": 14})
def _(b, i):
    x = b.src(i("Source", "close"))
    return {"Coppock Curve": wma(each(lambda p, q: p + q, roc(x, i("Long RoC length", 14)), roc(x, i("Short RoC length", 11))), i("WMA length", 10))}


@ref("connors_rsi", {"RSI length": 5, "UpDown length": 3, "ROC length": 50})
def _(b, i):
    x, n = b.src(i("Source", "close")), i("ROC length", 100)
    streak = [0]
    for j in range(1, b.n):
        s = (x[j] > x[j - 1]) - (x[j] < x[j - 1])
        streak.append(streak[-1] + s if s and streak[-1] * s > 0 else s)
    r = roc(x, 1)
    # Compare the prices, not the rounded percentages, so that equal moves tie as in the script.
    rank = [NA if j <= n else 100 * sum((x[j - k] - x[j - k - 1]) / x[j - k - 1] <= (x[j] - x[j - 1]) / x[j - 1] for k in range(1, n + 1)) / n
            for j in range(b.n)]
    assert len(r) == b.n
    return {"CRSI": each(lambda p, q, s: (p + q + s) / 3, rsi_of(x, i("RSI length", 3)), rsi_of(streak, i("UpDown length", 2)), rank)}


@ref("fisher", {"Length": 20})
def _(b, i):
    x, n = b.src(i("Source", "hl2")), i("Length", 9)
    hi, lo, v, f, out = highest(x, n), lowest(x, n), 0.0, 0.0, []
    for p, h, l in zip(x, hi, lo):
        if isna(h):
            out.append(NA)
            continue
        v = .66 * ((p - l) / (h - l) - .5 if h != l else 0) + .67 * v
        v = min(max(v, -.999), .999)
        f = math.atanh(v) + .5 * f
        out.append(f)
    return {"Fisher": out, "Trigger": lag(out)}


@ref("rvgi", {"Length": 20})
def _(b, i):
    def w(x):
        return each(lambda p, q, r, s: (p + 2 * q + 2 * r + s) / 6, x, lag(x), lag(x, 2), lag(x, 3))
    n = i("Length", 10)
    v = each(lambda p, q: p / q, total(w(minus(b.c, b.o)), n), total(w(minus(b.h, b.l)), n))
    return {"RVGI": v, "Signal": w(v)}


@ref("rvi", {"Length": 20, "Averaging length": 10, **SMOOTH_EMA})
def _(b, i):
    x, m = b.src(i("Source", "close")), i("Averaging length", 14)
    sd, d = stdev(x, i("Length", 10)), diff(x)
    up = ema([s if isna(s) or above(v, 0) else 0.0 for s, v in zip(sd, d)], m)
    down = ema([s if isna(s) or not above(v, 0) else 0.0 for s, v in zip(sd, d)], m)
    r = each(lambda p, q: 100 * p / (p + q), up, down)
    return {"RVI": r, **smoothing(b, r, i)}


@ref("bop")
def _(b, i):
    return {"Balance of Power": each(lambda o, h, l, c: (c - o) / (h - l) if h != l else 0, b.o, b.h, b.l, b.c)}


@ref("bull_bear_power", {"Show bull and bear power separately": True, "Length": 26})
def _(b, i):
    e, on = ema(b.c, i("Length", 13)), i("Show bull and bear power separately", False)
    return {"BBPower": each(lambda h, l, m: h + l - 2 * m, b.h, b.l, e),
            "Bull power": minus(b.h, e) if on else [NA] * b.n, "Bear power": minus(b.l, e) if on else [NA] * b.n}


@ref("bias", {"Length 1": 10, "Source": "hlc3"})
def _(b, i):
    x = b.src(i("Source", "close"))
    return {"BIAS %d" % k: each(lambda v, m: 100 * (v / m - 1), x, sma(x, i("Length %d" % k, n))) for k, n in ((1, 6), (2, 12), (3, 24))}


def rci_of(x, n):
    out = [NA] * (n - 1)
    for j in range(n - 1, len(x)):
        w = x[j - n + 1:j + 1]
        rank = [sum(q < p for q in w) + (sum(q == p for q in w) + 1) / 2 for p in w]
        out.append(100 * pearson(rank, range(1, n + 1)) if len(set(w)) > 1 else NA)
    return out


@ref("rci", {"Length": 26, **SMOOTH_EMA})
def _(b, i):
    r = rci_of(b.src(i("Source", "close")), i("Length", 10))
    return {"RCI": r, **smoothing(b, r, i)}


@ref("rci_ribbon")
def _(b, i):
    x = b.src(i("Source", "close"))
    return {"%s RCI" % name: rci_of(x, i("%s RCI length" % name, n)) for name, n in (("Short", 10), ("Middle", 30), ("Long", 50))}


@ref("technical_ratings", {"Rating is based on": "Oscillators"}, {"Rating is based on": "Moving averages"})
def _(b, i):
    c = b.c

    def votes(buy, sell):
        return [1 if p else -1 if q else 0 for p, q in zip(buy, sell)]

    def both(*conds):
        return [all(v) for v in zip(*conds)]

    def gt(x, y):
        y = y if isinstance(y, list) else [y] * b.n
        return [above(p, q) for p, q in zip(x, y)]

    def lt(x, y):
        y = y if isinstance(y, list) else [y] * b.n
        return [above(q, p) for p, q in zip(x, y)]
    lines = [f(c, n) for f in (sma, ema) for n in (10, 20, 30, 50, 100, 200)]
    lines += [vwma(c, b.v, 20), wma(minus([2 * v for v in wma(c, 4)], wma(c, 9)), 3)]
    ma_votes = [votes(gt(c, m), lt(c, m)) for m in lines]

    def mid(n):
        return each(lambda p, q: (p + q) / 2, highest(b.h, n), lowest(b.l, n))
    conv, base, span_b = mid(9), mid(26), mid(52)
    span_a = each(lambda p, q: (p + q) / 2, conv, base)
    chain = [c, conv, base, lag(span_a, 25), lag(span_b, 25)]  # the cloud lies 25 bars ahead
    ma_votes.append(votes(both(*[gt(p, q) for p, q in zip(chain, chain[1:])]), both(*[lt(p, q) for p, q in zip(chain, chain[1:])])))
    trend = ema(c, 50)
    up, down = gt(c, trend), lt(c, trend)
    osc = []
    r = rsi_of(c, 14)
    osc.append(votes(both(lt(r, 30), gt(r, lag(r))), both(gt(r, 70), lt(r, lag(r)))))
    k = sma(stoch(c, b.h, b.l, 14), 3)
    d = sma(k, 3)
    osc.append(votes(both(lt(k, 20), lt(d, 20), gt(k, d)), both(gt(k, 80), gt(d, 80), lt(k, d))))
    x = cci_of(b.hlc3, 20)
    osc.append(votes(both(lt(x, -100), gt(x, lag(x))), both(gt(x, 100), lt(x, lag(x)))))
    p, m, a = directional(b, 14, 14)
    osc.append(votes(both(gt(p, m), gt(a, 20), gt(a, lag(a))), both(lt(p, m), gt(a, 20), lt(a, lag(a)))))
    ao = minus(sma(b.hl2, 5), sma(b.hl2, 34))
    over, a1, a2 = crosses(ao, [0.0] * b.n), lag(ao), lag(ao, 2)
    osc.append(votes([v == 1 or s for v, s in zip(over, both(gt(ao, 0), gt(a1, 0), gt(ao, a1), gt(a2, a1)))],
                     [v == -1 or s for v, s in zip(over, both(lt(ao, 0), lt(a1, 0), lt(ao, a1), lt(a2, a1)))]))
    mo = diff(c, 10)
    osc.append(votes(gt(mo, lag(mo)), lt(mo, lag(mo))))
    macd = minus(ema(c, 12), ema(c, 26))
    sig = ema(macd, 9)
    osc.append(votes(gt(macd, sig), lt(macd, sig)))
    k = sma(stoch(r, r, r, 14), 3)
    d = sma(k, 3)
    osc.append(votes(both(down, lt(k, 20), lt(d, 20), gt(k, d)), both(up, gt(k, 80), gt(d, 80), lt(k, d))))
    w = [v - 100 for v in stoch(c, b.h, b.l, 14)]
    osc.append(votes(both(lt(w, -80), gt(w, lag(w))), both(gt(w, -20), lt(w, lag(w)))))
    e = ema(c, 13)
    bull, bear = minus(b.h, e), minus(b.l, e)
    osc.append(votes(both(up, lt(bear, 0), gt(bear, lag(bear))), both(down, gt(bull, 0), lt(bull, lag(bull)))))
    u = ultimate(b, 7, 14, 28)
    osc.append(votes(gt(u, 70), lt(u, 30)))
    assert (len(ma_votes), len(osc)) == (15, 11)
    ma_rate, osc_rate = ([sum(v) / len(rows) for v in zip(*rows)] for rows in (ma_votes, osc))
    use = i("Rating is based on", "Both")
    out = {"Moving averages": ma_rate, "Oscillators": osc_rate}.get(use) or each(lambda p, q: (p + q) / 2, ma_rate, osc_rate)
    return {"Rating": out, "Moving averages rating": ma_rate, "Oscillators rating": osc_rate, "labels": Obj([[b.n, out[-1]]])}


@ref("forecast_osc", {"Length": 9, "Source": "hl2"}, {"Forecast of the bar before": True, "Length": 20})
def _(b, i):
    x, n, before = b.src(i("Source", "close")), i("Length", 14), i("Forecast of the bar before", False)
    out = []
    for j in range(b.n):
        last = j - 1 if before else j
        w = x[last - n + 1:last + 1] if last >= n - 1 else []
        if not w:
            out.append(NA)
            continue
        mean, mid = math.fsum(w) / n, (n - 1) / 2
        slope = math.fsum((k - mid) * (v - mean) for k, v in enumerate(w)) / math.fsum((k - mid) ** 2 for k in range(n))
        line = mean + slope * ((n if before else n - 1) - mid)
        out.append(100 * (1 - line / x[j]))
    return {"Forecast oscillator": out}


@ref("accelerator", {"Fast length": 3, "Slow length": 10, "Average length": 4})
def _(b, i):
    ao = minus(sma(b.hl2, i("Fast length", 5)), sma(b.hl2, i("Slow length", 34)))
    return {"AC": minus(ao, sma(ao, i("Average length", 5)))}


@ref("linreg_slope", {"Length": 50, "Source": "hl2"}, {"Length": 2, "In percent of the price": True})
def _(b, i):
    x = b.src(i("Source", "close"))
    slope = windows(x, i("Length", 14), lambda w: line_fit(w)[1])
    return {"Slope": each(lambda s, v: 100 * s / v, slope, x) if i("In percent of the price", False) else slope}


@ref("psy", {"Length": 20, "Average length": 10}, {"Length": 5, "Source": "hl2"})
def _(b, i):
    x, n = b.src(i("Source", "close")), i("Length", 12)
    share = [NA if j < n else 100 * sum(above(x[k], x[k - 1]) for k in range(j - n + 1, j + 1)) / n for j in range(b.n)]
    return {"PSY": share, "Average": sma(share, i("Average length", 6))}
