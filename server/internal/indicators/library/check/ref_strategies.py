"""Strategies: the signals from their rules, and the trades a broker makes of them."""
from refcore import (NA, REFS, Ev, Obj, above, atr, crosses, diff, each, ema, highest, isna, lag, lowest, ma, pivots, ref, sma,
                     stdev, true_range)
from ref_levels import rsi_of
from ref_oscillators import stoch
from ref_trend import directional

TICK, FEE, CAPITAL = 0.01, 0.0005, 100_000.0


def broker(b, decide, most=1, share=1.0):
    """Runs decide(bar, side held) after every close and fills its orders on later bars.

    Orders: ("go", side, stop or None), ("drop", side), ("out", side or 0), ("guard", side, stop, limit).
    Inside a bar the price goes from the open to the nearer of high and low (the low when they are
    as near), to the other and to the close. A market order fills at the open; a stop where that
    path first meets it, or at the open when that is already past it; it waits until filled,
    replaced or dropped. An order against the position closes it first. A guard acts on the path
    after the entry only. Of orders met at one price the one first placed goes first, guards last."""
    cash, side, lots, orders, guards, trades = CAPITAL, 0, [], [], {}, Obj()

    def leave(j, price):
        nonlocal cash, side
        for at, entry, qty in lots:
            gain = side * (price - entry) * qty - FEE * qty * (price + entry)
            cash += gain
            trades.append([side, at, entry, j, price, gain])
        lots.clear()
        side = 0

    def meets(p, q, level, up):
        """Where the way from p to q meets a level that acts from below (up) or from above."""
        if level is None or isna(level):
            return None
        if p is None:
            p = q
        if p >= level if up else p <= level:
            return p
        return level if (q >= level if up else q <= level) else None

    for j in range(b.n):
        o, h, l = b.o[j], b.h[j], b.l[j]
        p = None
        for q in ([o, h, l] if h - o < o - l else [o, l, h]) + [b.c[j]]:
            while True:
                hits = []
                for k, (kind, way, stop) in enumerate(orders):
                    at = meets(p, q, stop, way > 0) if stop is not None else q if p is None else None
                    if at is not None:
                        hits.append((abs(at - (q if p is None else p)), k, at))
                for k, level in enumerate(guards.get(side, ())):
                    at = meets(p, q, level, (side > 0) == (k == 1))
                    if at is not None:
                        hits.append((abs(at - (q if p is None else p)), len(orders) + k, at))
                if not hits:
                    break
                _, k, at = min(hits)
                if p is not None:
                    p = at
                if k >= len(orders):
                    leave(j, at)
                    continue
                kind, way, _ = orders.pop(k)
                if kind == "out":
                    if side and way in (0, side):
                        leave(j, at)
                    continue
                if side == -way:
                    leave(j, at)
                if len(lots) < most:
                    worth = cash + sum(way * (at - e) * n - FEE * e * n for _, e, n in lots)
                    lots.append((j, at, share * worth / at))
                    side = way
            p = q
        for o in decide(j, side):
            if o[0] == "guard":
                guards[o[1]] = o[2:]
            elif o[0] == "drop":
                orders = [x for x in orders if x[:2] != ("go", o[1])]
            elif o[0] == "out":
                orders.append(("out", o[1], None))
            else:
                old = [k for k, x in enumerate(orders) if x[:2] == o[:2]]
                if old:
                    orders[old[0]] = o
                else:
                    orders.append(o)
    return trades


def turning(b, i, signal):
    """Trades of a series of 1 (turn long), -1 (turn short) and 0, with the direction input."""
    sides = i("Trade direction", "Both")

    def decide(j, _):
        s = signal[j]
        if not s:
            return []
        return [("out", -s)] if sides == ("Short only" if s > 0 else "Long only") else [("go", s, None)]
    return broker(b, decide)


LONG, SHORT = {"Trade direction": "Long only"}, {"Trade direction": "Short only"}


@ref("strat_ma_price", {"Length": 50, "MA type": "EMA", **LONG}, {"Length": 50, **SHORT})
def _(b, i):
    m = ma(b, b.src(i("Source", "close")), i("Length", 9), i("MA type", "SMA"))
    return {"MA": m, "trades": turning(b, i, crosses(b.c, m))}


@ref("strat_ma_cross", {"Fast length": 20, "Slow length": 50, "MA type": "WMA", **LONG}, SHORT)
def _(b, i):
    x, kind = b.src(i("Source", "close")), i("MA type", "SMA")
    p, q = ma(b, x, i("Fast length", 9), kind), ma(b, x, i("Slow length", 18), kind)
    return {"Fast MA": p, "Slow MA": q, "trades": turning(b, i, crosses(p, q))}


@ref("strat_adx_breakout", {"ADX below": 25.0, "Target, box heights": 2.0}, {"ADX below": 30.0, "Box bars": 10, "Stop, box heights": 1.0})
def _(b, i):
    n, below, gain, risk = i("Box bars", 20), i("ADX below", 18), i("Target, box heights", 1), i("Stop, box heights", .5)
    a = directional(b, i("DI length", 14), i("ADX smoothing", 14))[2]
    top, low = highest(b.h, n), lowest(b.l, n)

    def decide(j, side):
        if side:
            return [("drop", -side)]
        if not a[j] < below:
            return [("drop", 1), ("drop", -1)]
        w = top[j] - low[j]
        return [("go", 1, top[j] + TICK), ("guard", 1, top[j] - risk * w, top[j] + gain * w),
                ("go", -1, low[j] - TICK), ("guard", -1, low[j] + risk * w, low[j] - gain * w)]
    return {"ADX": a, "Box top": each(lambda v, t: t if v < below else NA, a, top), "Box bottom": each(lambda v, t: t if v < below else NA, a, low),
            "trades": broker(b, decide)}


def bands(b, i):
    x, n, k = b.src(i("Source", "close")), i("Length", 20), i("StdDev", 2)
    m, d = sma(x, n), stdev(x, n)
    return x, m, each(lambda p, q: p + k * q, m, d), each(lambda p, q: p - k * q, m, d)


@ref("strat_bollinger", {"StdDev": 1.5, **LONG}, {"Length": 50, **SHORT})
def _(b, i):
    x, m, up, low = bands(b, i)
    s = [1 if p == 1 else -1 if q == -1 else 0 for p, q in zip(crosses(x, low), crosses(x, up))]
    return {"Basis": m, "Upper": up, "Lower": low, "trades": turning(b, i, s)}


@ref("strat_bollinger_breakout", {"StdDev": 1.5, **LONG}, {"Length": 50, **SHORT})
def _(b, i):
    x, m, up, low = bands(b, i)
    over, under, sides = crosses(x, up), crosses(x, low), i("Trade direction", "Both")

    def decide(j, side):
        out = []
        if over[j] == 1 and sides != "Short only":
            out.append(("go", 1, None))
        if under[j] == -1 and sides != "Long only":
            out.append(("go", -1, None))
        if side and side * (x[j] - m[j]) < 0:
            out.append(("out", side))
        return out
    return {"Basis": m, "Upper": up, "Lower": low, "trades": broker(b, decide)}


@ref("strat_channel_breakout", {"Length": 20})
def _(b, i):
    top, low = highest(b.h, i("Length", 5)), lowest(b.l, i("Length", 5))
    return {"Upper": top, "Lower": low, "trades": broker(b, lambda j, _: [] if isna(top[j]) else [("go", 1, top[j] + TICK), ("go", -1, low[j] - TICK)])}


@ref("strat_price_channel", {"Entry length": 55, "Exit length": 20}, {"Entry length": 10, "Exit length": 5})
def _(b, i):
    n, m = i("Entry length", 20), i("Exit length", 10)
    top, low, out_top, out_low = highest(b.h, n), lowest(b.l, n), highest(b.h, m), lowest(b.l, m)
    held = []

    def decide(j, side):
        held.append(side)
        if side:
            return [("drop", -side), ("guard", side, out_low[j] - TICK if side > 0 else out_top[j] + TICK, None)]
        return [] if isna(top[j]) else [("go", 1, top[j] + TICK), ("go", -1, low[j] - TICK)]
    # A guard set in an earlier trade must not touch the next one on its first bar.
    trades = broker_fresh(b, decide)
    return {"Upper": top, "Lower": low, "Exit level": [out_low[j] if s > 0 else out_top[j] if s < 0 else NA for j, s in enumerate(held)], "trades": trades}


def broker_fresh(b, decide):
    """The broker with the guards of a closed trade set out of reach."""
    def fresh(j, side):
        far = [("guard", s, -s * 1e18, None) for s in (1, -1) if s != side]
        return far + decide(j, side)
    return broker(b, fresh)


@ref("strat_consecutive", {"Consecutive bars up": 2, "Consecutive bars down": 4}, LONG)
def _(b, i):
    streak = [0]
    for d in diff(b.c)[1:]:
        s = (d > 0) - (d < 0)
        streak.append(streak[-1] + s if s and streak[-1] * s >= 0 else s)
    n, m = i("Consecutive bars up", 3), i("Consecutive bars down", 3)
    return {"Streak": streak, "trades": turning(b, i, [1 if s >= n else -1 if s <= -m else 0 for s in streak])}


@ref("strat_greedy", {"Most entries": 3})
def _(b, i):
    most, count, shown = i("Most entries", 10), 0, []

    def decide(j, side):
        nonlocal count
        way = (b.c[j] > b.o[j]) - (b.c[j] < b.o[j])
        out = []
        if side == 0:
            count = 0
            gap = 0 if j == 0 else 1 if b.o[j] > b.h[j - 1] else -1 if b.o[j] < b.l[j - 1] else 0
            if gap:
                out, count = [("go", gap, None)], 1
        elif way == -side:
            out = [("out", 0)]
        elif way == side and count < most:
            out, count = [("go", side, None)], count + 1
        shown.append(count)
        return out
    return {"trades": broker(b, decide, 10, .1), "Entries": shown}


def bar_body(b, i, test):
    hit = Ev([0] + [int(test(b.h[j], b.l[j], b.h[j - 1], b.l[j - 1])) for j in range(1, b.n)])
    return hit, turning(b, i, [v * ((c > o) - (c < o)) for v, o, c in zip(hit, b.o, b.c)])


@ref("strat_inside_bar", LONG, SHORT)
def _(b, i):
    hit, trades = bar_body(b, i, lambda h, l, ph, pl: h < ph and l > pl)
    return {"Inside bar": hit, "trades": trades}


@ref("strat_outside_bar", LONG, SHORT)
def _(b, i):
    hit, trades = bar_body(b, i, lambda h, l, ph, pl: h > ph and l < pl)
    return {"Outside bar": hit, "trades": trades}


@ref("strat_keltner", {"Length": 50, "Multiplier": 1.0}, {"Multiplier": 1.5, "ATR length": 20})
def _(b, i):
    x, k = b.src(i("Source", "close")), i("Multiplier", 2)
    m, a = ema(x, i("Length", 20)), atr(b, i("ATR length", 10))
    up, low = each(lambda p, q: p + k * q, m, a), each(lambda p, q: p - k * q, m, a)
    over, under = crosses(x, up), crosses(x, low)

    def decide(j, _):
        return ([("go", 1, b.h[j] + TICK)] if over[j] == 1 else [("drop", 1)] if x[j] < m[j] else []) \
            + ([("go", -1, b.l[j] - TICK)] if under[j] == -1 else [("drop", -1)] if x[j] > m[j] else [])
    return {"Basis": m, "Upper": up, "Lower": low, "trades": broker(b, decide)}


@ref("strat_macd", {"Fast length": 8, "Slow length": 17, **LONG}, SHORT)
def _(b, i):
    x = b.src(i("Source", "close"))
    line = each(lambda p, q: p - q, ema(x, i("Fast length", 12)), ema(x, i("Slow length", 26)))
    s = ema(line, i("Signal length", 9))
    return {"MACD": line, "Histogram": each(lambda p, q: p - q, line, s), "trades": turning(b, i, crosses(line, s))}


@ref("strat_momentum", {"Length": 30}, {"Length": 5})
def _(b, i):
    x = b.src(i("Source", "close"))
    m = diff(x, i("Length", 12))
    p = lag(m)
    return {"Momentum": m, "trades": broker(b, lambda j, _: [("go", 1, b.h[j] + TICK) if above(m[j], 0) and above(m[j], p[j]) else ("drop", 1),
                                                             ("go", -1, b.l[j] - TICK) if above(0, m[j]) and above(p[j], m[j]) else ("drop", -1)])}


@ref("strat_psar", {"Start": 0.01, "Increment": 0.01, "Max value": 0.1, **LONG}, SHORT)
def _(b, i):
    s = REFS["psar"][0](b, i)
    line = s[next(iter(s))]
    up = [c > v for c, v in zip(b.c, line)]
    turn = [0] + [0 if p == q else 1 if q else -1 for p, q in zip(up, up[1:])]
    first = next(j for j, v in enumerate(line) if not isna(v))
    turn[first] = 1 if up[first] else 0  # nothing before it counts as falling
    return {"Parabolic SAR": line, "trades": turning(b, i, turn)}


@ref("strat_pivot_extension", {"Pivot left bars": 10, "Pivot right bars": 5}, SHORT)
def _(b, i):
    n, m = i("Pivot left bars", 4), i("Pivot right bars", 2)
    low, high = pivots(b.l, n, m, -1), pivots(b.h, n, m, 1)
    return {"Swing low": low, "Swing high": high, "trades": turning(b, i, [1 if not isna(p) else -1 if not isna(q) else 0 for p, q in zip(low, high)])}


@ref("strat_pivot_reversal", {"Pivot left bars": 10, "Pivot right bars": 5})
def _(b, i):
    n, m = i("Pivot left bars", 4), i("Pivot right bars", 2)

    def level(x, found, d):
        """The last swing point, as long as no later bar went past it."""
        out, y = [], NA
        for v, p in zip(x, found):
            y = p if not isna(p) else NA if d * (v - y) > 0 else y
            out.append(y)
        return out
    up, low = level(b.h, pivots(b.h, n, m, 1), 1), level(b.l, pivots(b.l, n, m, -1), -1)
    return {"Buy level": up, "Sell level": low,
            "trades": broker(b, lambda j, _: [("drop", 1) if isna(up[j]) else ("go", 1, up[j] + TICK), ("drop", -1) if isna(low[j]) else ("go", -1, low[j] - TICK)])}


@ref("strat_rsi", {"Length": 7, **LONG}, {"Oversold": 40.0, "Overbought": 60.0, **SHORT})
def _(b, i):
    r = rsi_of(b.src(i("Source", "close")), i("Length", 14))
    up, down = crosses(r, [i("Oversold", 30)] * b.n), crosses(r, [i("Overbought", 70)] * b.n)
    return {"RSI": r, "trades": turning(b, i, [1 if p == 1 else -1 if q == -1 else 0 for p, q in zip(up, down)])}


@ref("strat_stochastic", {"%K length": 21, **LONG}, {"Oversold": 30, "Overbought": 70, **SHORT})
def _(b, i):
    k = sma(stoch(b.c, b.h, b.l, i("%K length", 14)), i("%K smoothing", 3))
    d = sma(k, i("%D smoothing", 3))
    lo, hi = i("Oversold", 20), i("Overbought", 80)
    return {"%K": k, "%D": d, "trades": turning(b, i, [s if s > 0 and v < lo or s < 0 and v > hi else 0 for s, v in zip(crosses(k, d), k)])}


@ref("strat_supertrend", {"ATR length": 14, "Factor": 2.0, **LONG}, SHORT)
def _(b, i):
    s = REFS["supertrend"][0](b, i)
    up, down = s["Up trend"], s["Down trend"]
    way = [1 if not isna(p) else -1 if not isna(q) else 0 for p, q in zip(up, down)]
    turn = [0] + [q if p and q and p != q else 0 for p, q in zip(way, way[1:])]
    return {"Up trend": up, "Down trend": down, "trades": turning(b, i, turn)}


@ref("strat_volty_expan", {"Length": 20, "ATR multiplier": 1.5})
def _(b, i):
    k = i("ATR multiplier", .75)
    step = [k * v for v in sma(true_range(b), i("Length", 5))]
    up, low = each(lambda c, s: c + s, b.c, step), each(lambda c, s: c - s, b.c, step)
    return {"Buy level": up, "Sell level": low, "trades": broker(b, lambda j, _: [] if isna(up[j]) else [("go", 1, up[j]), ("go", -1, low[j])])}
