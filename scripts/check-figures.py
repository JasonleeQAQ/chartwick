#!/usr/bin/env python3
"""The technical columns of the screener, worked out a second time.

Reads what TestLiveDays (server/internal/markets/days_live_test.go) wrote: the
daily bars of some stocks and the server's figures. Works every figure out of
the same bars, from the definitions in docs/INDICATORS.md and with no code of
the server, and prints the largest difference of each column.

    python3 scripts/check-figures.py DIR
"""
import calendar, datetime as dt, json, math, pathlib, sys

NA = float("nan")
ok = lambda v: v == v


def sma(x, n):
    return [NA if i < n - 1 or any(not ok(v) for v in x[i - n + 1 : i + 1]) else math.fsum(x[i - n + 1 : i + 1]) / n for i in range(len(x))]


def smooth(x, n, a):
    """Begins with the mean of the first n values there are."""
    first = next((i for i, v in enumerate(x) if ok(v)), len(x))
    out = [NA] * len(x)
    if first + n > len(x):
        return out
    y = math.fsum(x[first : first + n]) / n
    out[first + n - 1] = y
    for i in range(first + n, len(x)):
        y = a * x[i] + (1 - a) * y
        out[i] = y
    return out


ema = lambda x, n: smooth(x, n, 2 / (n + 1))
rma = lambda x, n: smooth(x, n, 1 / n)


def wma(x, n):
    w = n * (n + 1) / 2
    return [NA if i < n - 1 else math.fsum(x[i - k] * (n - k) for k in range(n)) / w for i in range(len(x))]


def roll(fn, x, n):
    return [NA if i < n - 1 or any(not ok(v) for v in x[i - n + 1 : i + 1]) else fn(x[i - n + 1 : i + 1]) for i in range(len(x))]


def sign(buy, sell):
    return 1 if buy else -1 if sell else 0


def back(day, months, days=0):
    y, m = day.year, day.month - months
    while m < 1:
        y, m = y - 1, m + 12
    return dt.date(y, m, min(day.day, calendar.monthrange(y, m)[1])) - dt.timedelta(days=days)


def stoch(c, h, l, n):
    hi, lo = roll(max, h, n), roll(min, l, n)
    return [100 * (a - q) / (p - q) if ok(p) and p != q else NA for a, p, q in zip(c, hi, lo)]


def figures(bars):
    day = [dt.date(1970, 1, 1) + dt.timedelta(days=b["Day"]) for b in bars]
    o, h, l, c, v = ([float(b[k]) for b in bars] for k in "OHLCV")
    n, last = len(c), c[-1]
    out = {}

    # Indicators
    up = [NA] + [max(c[i] - c[i - 1], 0) for i in range(1, n)]
    dn = [NA] + [max(c[i - 1] - c[i], 0) for i in range(1, n)]
    rsi = [NA if not ok(a) else 100 if b == 0 else 100 - 100 / (1 + a / b) for a, b in zip(rma(up, 14), rma(dn, 14))]
    k = sma(stoch(c, h, l, 14), 3)
    d = sma(k, 3)
    tp = [(a + b + e) / 3 for a, b, e in zip(h, l, c)]
    mid = sma(tp, 20)
    cci = [NA if not ok(m) else (tp[i] - m) / (0.015 * math.fsum(abs(x - m) for x in tp[i - 19 : i + 1]) / 20) for i, m in enumerate(mid)]
    tr = [h[0] - l[0]] + [max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1])) for i in range(1, n)]
    plus = [NA] + [h[i] - h[i - 1] if h[i] - h[i - 1] > l[i - 1] - l[i] and h[i] > h[i - 1] else 0.0 for i in range(1, n)]
    less = [NA] + [l[i - 1] - l[i] if l[i - 1] - l[i] > h[i] - h[i - 1] and l[i - 1] > l[i] else 0.0 for i in range(1, n)]
    trm = rma([NA] + tr[1:], 14)
    pdi = [100 * a / b if ok(a) else NA for a, b in zip(rma(plus, 14), trm)]
    mdi = [100 * a / b if ok(a) else NA for a, b in zip(rma(less, 14), trm)]
    adx = rma([100 * abs(a - b) / (a + b) if ok(a) else NA for a, b in zip(pdi, mdi)], 14)
    hl = [(a + b) / 2 for a, b in zip(h, l)]
    ao = [a - b for a, b in zip(sma(hl, 5), sma(hl, 34))]
    mom = [NA] * 10 + [c[i] - c[i - 10] for i in range(10, n)]
    macd = [a - b for a, b in zip(ema(c, 12), ema(c, 26))]
    signal = ema(macd, 9)
    out.update(rsi=rsi[-1], stoch=k[-1], cci=cci[-1], adx=adx[-1], ao=ao[-1], momentum=mom[-1], macd=macd[-1], macdSignal=signal[-1], macdHist=macd[-1] - signal[-1])

    # Averages and bands
    pct = lambda a, b: 100 * a / b - 100
    lines = {}
    for p in (10, 20, 30, 50, 100, 200):
        lines["sma%d" % p], lines["ema%d" % p] = sma(c, p)[-1], ema(c, p)[-1]
    for p in (20, 50, 200):
        out["sma%d" % p], out["ema%d" % p] = pct(last, lines["sma%d" % p]), pct(last, lines["ema%d" % p])
    out["smaCross"] = pct(lines["sma50"], lines["sma200"])
    w = c[-20:]
    m = math.fsum(w) / 20
    sd = math.sqrt(math.fsum(x * x for x in w) / 20 - m * m)
    out["bollPos"], out["bollWidth"] = 100 * (last - (m - 2 * sd)) / (4 * sd), 100 * 4 * sd / m
    e20, a10 = ema(c, 20)[-1], rma(tr, 10)[-1]
    out["keltPos"] = 100 * (last - (e20 - 2 * a10)) / (4 * a10)
    out["atr"] = rma(tr, 14)[-1]
    out["atrPct"] = out["atr"] / last * 100

    # Performance, volatility, new highs
    for id, to in dict(perfW=day[-1] - dt.timedelta(days=7), perfM=back(day[-1], 1), perf3M=back(day[-1], 3), perf6M=back(day[-1], 6), perfYtd=dt.date(day[-1].year - 1, 12, 31), perfY=back(day[-1], 12)).items():
        base = [x for x, t in zip(c, day) if t <= to]
        out[id] = pct(last, base[-1]) if base else NA
    for id, p in (("volatW", 5), ("volatM", 21)):
        out[id] = 100 * math.fsum(tr[i] / c[i - 1] for i in range(n - p, n)) / p if n > p else NA
    year = back(day[-1], 12)
    if day[0] <= year + dt.timedelta(days=14):
        r = [math.log(c[i] / c[i - 1]) for i in range(1, n) if day[i] > year]
        mean = math.fsum(r) / len(r)
        out["volatY"] = 100 * math.sqrt(math.fsum((x - mean) ** 2 for x in r))
    out["newHigh"] = next((k for k in range(1, n) if h[-1 - k] >= h[-1]), n)
    out["newLow"] = next((k for k in range(1, n) if l[-1 - k] <= l[-1]), n)

    # The rating: 15 averages and 11 oscillators
    votes = [sign(x < last, x > last) for x in lines.values()]
    chan = lambda p, at: (max(h[at - p + 1 : at + 1]) + min(l[at - p + 1 : at + 1])) / 2
    e = n - 1
    conv, base = chan(9, e), chan(26, e)
    if n >= 77:
        a, b = (chan(9, e - 25) + chan(26, e - 25)) / 2, chan(52, e - 25)
        votes.append(sign(a > b and base > a and conv > base and last > conv, a < b and base < a and conv < base and last < conv))
    else:
        votes.append(0)
    vw = math.fsum(x * y for x, y in zip(c[-20:], v[-20:])) / math.fsum(v[-20:])
    hull = wma([2 * a - b for a, b in zip(wma(c, 4), wma(c, 9))][8:], 3)[-1]
    votes += [sign(vw < last, vw > last), sign(hull < last, hull > last)]
    out["ratingAvg"] = sum(votes) / len(votes)

    e50 = ema(c, 50)[-1]
    rising, falling = last > e50, last < e50
    sr = sma(stoch(rsi, rsi, rsi, 14), 3)
    sd3 = sma(sr, 3)
    wr = [x - 100 for x in stoch(c, h, l, 14)]
    e13 = ema(c, 13)
    bull, bear = [a - b for a, b in zip(h, e13)], [a - b for a, b in zip(l, e13)]
    bp = [NA] + [c[i] - min(l[i], c[i - 1]) for i in range(1, n)]
    ult = 100 * sum(f * math.fsum(bp[-p:]) / math.fsum(tr[-p:]) for f, p in ((4, 7), (2, 14), (1, 28))) / 7
    osc = [
        sign(rsi[-1] < 30 and rsi[-1] > rsi[-2], rsi[-1] > 70 and rsi[-1] < rsi[-2]),
        sign(k[-1] < 20 and d[-1] < 20 and k[-1] > d[-1], k[-1] > 80 and d[-1] > 80 and k[-1] < d[-1]),
        sign(cci[-1] < -100 and cci[-1] > cci[-2], cci[-1] > 100 and cci[-1] < cci[-2]),
        sign(pdi[-1] > mdi[-1] and adx[-1] > 20 and adx[-1] > adx[-2], pdi[-1] < mdi[-1] and adx[-1] > 20 and adx[-1] < adx[-2]),
        sign(ao[-1] > 0 and (ao[-2] <= 0 or ao[-2] > 0 and ao[-1] > ao[-2] and ao[-3] > ao[-2]),
             ao[-1] < 0 and (ao[-2] >= 0 or ao[-2] < 0 and ao[-1] < ao[-2] and ao[-3] < ao[-2])),
        sign(mom[-1] > mom[-2], mom[-1] < mom[-2]),
        sign(macd[-1] > signal[-1], macd[-1] < signal[-1]),
        sign(falling and sr[-1] < 20 and sd3[-1] < 20 and sr[-1] > sd3[-1], rising and sr[-1] > 80 and sd3[-1] > 80 and sr[-1] < sd3[-1]),
        sign(wr[-1] < -80 and wr[-1] > wr[-2], wr[-1] > -20 and wr[-1] < wr[-2]),
        sign(rising and bear[-1] < 0 and bear[-1] > bear[-2], falling and bull[-1] > 0 and bull[-1] < bull[-2]),
        sign(ult > 70, ult < 30),
    ]
    out["ratingOsc"] = sum(osc) / len(osc)
    out["rating"] = (out["ratingAvg"] + out["ratingOsc"]) / 2
    return {id: x for id, x in out.items() if ok(x)}


def main():
    worst, count = {}, {}
    files = sorted(pathlib.Path(sys.argv[1]).glob("*.json"))
    for f in files:
        d = json.loads(f.read_text())
        mine, server = figures(d["Bars"]), dict(d["Figures"])
        lean = sum(1 if x > 0 else -1 for x in d["Codes"] or [] if x < 100)
        if server.pop("candles") != lean:
            sys.exit("%s: candles" % f.stem)
        if set(mine) != set(server):
            sys.exit("%s: values only on one side: %s" % (f.stem, set(mine) ^ set(server)))
        for id, x in mine.items():
            count[id] = count.get(id, 0) + 1
            diff = abs(x - server[id])
            if diff >= worst.get(id, (-1,))[0]:
                worst[id] = (diff, f.stem, x, server[id])
    print("%d stocks" % len(files))
    for id, (diff, code, a, b) in worst.items():
        print("%-11s %3d stocks, largest difference %.1e (%s: %.6f, server %.6f)" % (id, count[id], diff, code, a, b))
    if max(w[0] for w in worst.values()) > 1e-6:
        sys.exit("too much")


main()
