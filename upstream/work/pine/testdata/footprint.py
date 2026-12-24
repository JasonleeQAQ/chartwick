#!/usr/bin/env python3
"""Examples of volume footprints, for the chart, request.footprint and the alerts.

    python3 -I footprint.py > footprint.json

Read by web/src/chart/profile/footprint.test.ts, footprint_shared_test.go here
and server/internal/profile/footprint_shared_test.go. Counted in whole ticks and
fractions, with no code of theirs, from the rules of the help pages: a small bar
is bought when it closes above its open, sold below it; where both are the same,
by the close before; then as the bar before. Where the source tells what was
bought, that counts. An imbalance is more than the percentage of the diagonal
neighbour, not as much as it.
"""
import json, random
from fractions import Fraction as F


def rows_of(small, ticks, state):
    """bought and sold by row of one bar, and the state for the next"""
    side, last = state
    low, high = min(b["l"] for b in small) // ticks, max(-(-b["h"] // ticks) for b in small)
    high = max(high, low + 1)
    bought, sold = [F(0)] * (high - low), [F(0)] * (high - low)
    for b in small:
        if b["c"] != b["o"]:
            side = b["c"] > b["o"]
        elif last is not None and b["c"] != last:
            side = b["c"] > last
        last = b["c"]
        share = F(int(side)) if b.get("b") is None else (b["b"] / b["v"] if b["v"] else F(0))
        for k in range(high - low):
            a, z = (low + k) * ticks, (low + k + 1) * ticks
            if b["h"] == b["l"]:
                # Its row; a price between two is of the upper, at the very top of the bar of the lower.
                part = F(int(min(b["l"] // ticks, high - 1) == low + k))
            else:
                part = F(max(0, min(z, b["h"]) - max(a, b["l"])), b["h"] - b["l"])
            bought[k] += b["v"] * part * share
            sold[k] += b["v"] * part * (1 - share)
    return low, bought, sold, (side, last)


def near(a, b):
    """the same, or so near that rounding decides"""
    return abs(a - b) <= F(1, 10**7) * max(abs(a), abs(b), 1)


def footprint(small, ticks, tick, percent, area, state, exact):
    low, bought, sold, state = rows_of(small, ticks, state)
    n, times = len(bought), F(percent, 100)
    lean = lambda a, b: a > times * b
    if not exact:
        for i in range(1, n):
            for a, b in ((bought[i], sold[i - 1]), (sold[i - 1], bought[i])):
                if (a or b) and near(a, times * b):
                    return None, state
    buys = [i > 0 and lean(bought[i], sold[i - 1]) for i in range(n)]
    sells = [i < n - 1 and lean(sold[i], bought[i + 1]) for i in range(n)]
    total = [a + b for a, b in zip(bought, sold)]
    most = max(total)
    if not most:
        return None, state
    if not exact and sum(near(t, most) for t in total) > 1:
        return None, state
    poc = min((i for i in range(n) if total[i] == most), key=lambda i: (abs(i - F(n - 1, 2)), -i))
    lo = hi = poc
    want = sum(total) * F(area, 100)
    while sum(total[lo : hi + 1]) < want:
        if not exact and near(sum(total[lo : hi + 1]), want):
            return None, state
        above, below = total[hi + 1] if hi + 1 < n else -1, total[lo - 1] if lo else -1
        if not exact and above != below and near(F(above), F(below)):
            return None, state
        if above > below or above == below and hi - poc <= poc - lo:
            hi += 1
        else:
            lo -= 1

    def stacks(on, of=3):
        out, run = 0, 0
        for x in on + [False]:
            if x:
                run += 1
                continue
            out += run if run >= of else 0
            run = 0
        return out

    price = lambda i: float((low + i) * ticks * tick)
    return {
        "bought": float(sum(bought)), "sold": float(sum(sold)),
        "poc": price(poc), "val": price(lo), "vah": price(hi + 1),
        "buyStacked": stacks(buys), "sellStacked": stacks(sells),
        "rows": [[price(i), float(bought[i]), float(sold[i]), int(buys[i]), int(sells[i])] for i in range(n)],
    }, state


def case(name, bars, ticks=1, tick=F(1), percent=300, area=70, exact=True):
    """bars: of [open, high, low, close, volume, bought or None] in ticks, one list for each bar of the chart"""
    state, want = (True, None), []
    for small in bars:
        got, state = footprint([dict(zip("ohlcvb", (*b[:4], F(b[4]), None if b[5] is None else F(b[5])))) for b in small], ticks, tick, percent, area, state, exact)
        if got is None:
            return None
        want.append(got)
    known = [b[5] is not None for small in bars for b in small]
    return {
        "name": name, "tick": float(tick), "ticks": ticks, "imbalance": percent, "valueArea": area,
        "tells": "all" if all(known) else "some" if any(known) else "none",
        "bars": [[[*(float(p * tick) for p in b[:4]), b[4], b[5]] for b in small] for small in bars],
        "want": want,
    }


def flat(p, v, b=None):
    return [p, p, p, p, v, b]


def cases():
    yield case("as much as three times is no imbalance, more is one", [
        [flat(10, 10, 0), flat(11, 40, 30), flat(12, 35, 31), flat(13, 8, 3), flat(14, 1, 1)],
        [flat(10, 30, 0), flat(11, 10, 10), flat(12, 32, 1), flat(13, 7, 7)],
        [flat(10, 31, 0), flat(11, 10, 10), flat(12, 0, 0)]])
    yield case("against nothing anything is one, nothing against nothing none", [[flat(10, 0), flat(11, 5, 5), flat(12, 0), flat(13, 4, 0), flat(15, 1, 1)]])
    yield case("a flat bar goes by the close before", [[flat(20, 1), flat(21, 2), flat(20, 4), flat(20, 8), [20, 22, 20, 22, 16, None], flat(22, 32), flat(21, 64), flat(21, 128)]])
    yield case("the close before is that of the bar before, too", [[[20, 22, 18, 18, 8, None]], [flat(18, 3), flat(19, 5)], [flat(19, 7), flat(19, 9)], [flat(18, 11)]])
    yield case("a bar without volume moves the close before, and has its place", [[[20, 21, 20, 21, 6, None], flat(24, 0), flat(23, 7), flat(23, 0), flat(23, 2)]])
    yield case("where some bars do not know, they go by the direction", [[flat(10, 10, 4), flat(11, 10), flat(10, 10), [10, 12, 10, 12, 10, 0], flat(12, 6)]])
    yield case("three in a row are a stack", [[flat(10, 1, 0), flat(11, 5, 4), flat(12, 5, 4), flat(13, 5, 4), flat(14, 9, 0), flat(15, 9, 0)]])
    yield case("of equal rows the nearest to the middle, then the upper", [[flat(p, 4, 2) for p in (10, 11, 12, 13)], [flat(p, 4, 2) for p in (10, 11, 12)]])
    r = random.Random(7)
    n = 0
    while n < 24:
        tells, ticks, at, bars = n % 3, r.randint(1, 9), r.randint(900, 1100), []
        for _ in range(2):
            small = []
            for _ in range(r.randint(4, 12)):
                o = at
                at += r.choice([0, 0, *range(-12, 13)])
                v = r.randint(0, 60) if r.random() < 0.9 else 0
                known = tells == 0 or tells == 1 and r.random() < 0.5
                small.append([o, max(o, at) + r.randint(0, 3), min(o, at) - r.randint(0, 3), at, v, r.randint(0, v) if known else None])
                if r.random() < 0.3:
                    at += r.randint(-3, 3)
            bars.append(small)
        c = case(f"walk {n + 1}", bars, ticks, r.choice([F(1, 100), F(1, 4), F(1, 10000)]), r.randint(100, 400), r.randint(50, 90), exact=False)
        if c:
            n += 1
            yield c


print("[\n" + ",\n".join(json.dumps(c, separators=(",", ":")) for c in cases()) + "\n]")
