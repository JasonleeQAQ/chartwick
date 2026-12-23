"""Breadth, calendar, moon and gaps."""
import math
from calendar import monthrange
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from refcore import DAY, NA, Ev, Obj, each, isna, ref, total


@ref("adr_bars", {"Length": 20})
def _(b, i):
    n = i("Length", 9)
    up = total([float(c > o) for o, c in zip(b.o, b.c)], n)
    down = total([float(c < o) for o, c in zip(b.o, b.c)], n)
    return {"ADRB": each(lambda p, q: p / q if q else NA, up, down)}




def earlier(at, months, days):
    """The same clock time some months or days before; a 31st becomes the last day of a shorter month."""
    m = at.year * 12 + at.month - 1 - months
    day = min(at.day, monthrange(m // 12, m % 12 + 1)[1])
    return (datetime(m // 12, m % 12 + 1, day, at.hour, at.minute) - timedelta(days=days)).replace(tzinfo=at.tzinfo)


@ref("performance")
def _(b, i):
    out = {}
    for name, months, days in (("1W", 0, 7), ("1M", 1, 0), ("3M", 3, 0), ("6M", 6, 0), ("1Y", 12, 0), ("3Y", 36, 0), ("5Y", 60, 0)):
        x = []
        for j in range(b.n):
            goal = earlier(b.at[j], months, days).timestamp() * 1000
            lo, hi = 0, j + 1  # the count of bars that opened at or before the goal
            while lo < hi:
                mid = (lo + hi) // 2
                lo, hi = (mid + 1, hi) if b.t[mid] <= goal else (lo, mid)
            x.append(100 * (b.c[j] / b.c[lo - 1] - 1) if lo else NA)
        out[name] = x
    last = {}
    ytd = []
    for d, c in zip(b.at, b.c):
        last[d.year] = c
        ytd.append(100 * (c / last[d.year - 1] - 1) if d.year - 1 in last else NA)
    out["YTD"] = ytd
    cells = Obj()
    for k, name in enumerate(("1W", "1M", "3M", "6M", "YTD", "1Y", "3Y", "5Y")):
        v = out[name][-1]
        if not isna(v):
            cells.append([k % 4, 2 * (k // 4) + 1, round(v, 2)])
    out["cells"] = cells
    return out


@ref("seasonality", {"Years in the table": 3}, {"Count the current month in the averages": True}, {"Count the current month in the averages": True, "@": "aapl"})
def _(b, i):
    years, now = i("Years in the table", 10), i("Count the current month in the averages", False)
    closes, so_far = {}, []
    for d, c in zip(b.at, b.c):
        key = d.year * 12 + d.month - 1
        closes[key] = c
        old = [k for k in closes if k < key]
        so_far.append(100 * (c / closes[max(old)] - 1) if old else NA)
    keys = sorted(closes)
    moves = {k: 100 * (closes[k] / closes[p] - 1) for p, k in zip(keys, keys[1:])}
    last_year = keys[-1] // 12
    cells = Obj()

    def put(col, row, v, digits):
        cells.append([col, row, round(v, digits)])
    for y in range(last_year - years + 1, last_year + 1):
        mine = {k: v for k, v in moves.items() if k // 12 == y}
        if not mine:
            continue
        row = years - (last_year - y)
        cells.append([0, row, y])
        for k, v in mine.items():
            put(k % 12 + 1, row, v, 1)
        put(13, row, 100 * (math.prod(1 + v / 100 for v in mine.values()) - 1), 1)
    for m in range(12):
        x = [v for k, v in moves.items() if k % 12 == m and k // 12 > last_year - years and (now or k != keys[-1])]
        if x:
            put(m + 1, years + 1, math.fsum(x) / len(x), 1)
            put(m + 1, years + 2, 100 * sum(v > 0 for v in x) / len(x), 0)
    return {"This month so far": so_far, "cells": cells}


@ref("trading_sessions", {"Show the first session": False, "Second session time zone": "Europe/Berlin", "Show line from open to close": False, "@": "synth"})
def _(b, i):
    out = {"boxes": Obj(), "lines": Obj(), "labels": Obj()}
    for name, zone, lo, hi in (("First", "Asia/Tokyo", 900, 1500), ("Second", "Europe/London", 830, 1630), ("Third", "America/New_York", 930, 1600)):
        on = i("Show the %s session" % name.lower(), True) and b.intraday
        zone = ZoneInfo(i("%s session time zone" % name, zone))
        mean, runs = [NA] * b.n, []
        for j, t in enumerate(b.t):
            d = datetime.fromtimestamp(t / 1000, zone)
            if on and lo <= d.hour * 100 + d.minute < hi:
                if not runs or runs[-1][-1] != j - 1:
                    runs.append([])
                runs[-1].append(j)
                mean[j] = math.fsum(b.c[k] for k in runs[-1]) / len(runs[-1])
        for r in runs:
            top, low = max(b.h[k] for k in r), min(b.l[k] for k in r)
            out["boxes"].append([r[0], top, r[-1], low])
            if i("Show line from open to close", True):
                out["lines"].append([r[0], b.o[r[0]], r[-1], b.c[r[-1]]])
            out["labels"].append([(r[0] + r[-1]) // 2, low])
        out["%s session average" % name] = mean
    return {k: v for k, v in out.items() if len(v)}


def elongation(ms):
    """How far the moon is ahead of the sun in longitude, in degrees (0 new, 180 full):
    the main terms of the lunar theory in Meeus ch. 47 and the sun's of ch. 25.
    The script works the other way round, from the mean phases of ch. 49."""
    T = ((ms + 69000) / DAY + 2440587.5 - 2451545) / 36525
    D = 297.8501921 + 445267.1114034 * T - .0018819 * T * T
    M = 357.5291092 + 35999.0502909 * T - .0001536 * T * T
    A = 134.9633964 + 477198.8675055 * T + .0087414 * T * T
    F = 93.2720950 + 483202.0175233 * T - .0036539 * T * T
    terms = ((6.288774, 0, 0, 1, 0), (1.274027, 2, 0, -1, 0), (.658314, 2, 0, 0, 0), (.213618, 0, 0, 2, 0), (-.185116, 0, 1, 0, 0),
             (-.114332, 0, 0, 0, 2), (.058793, 2, 0, -2, 0), (.057066, 2, -1, -1, 0), (.053322, 2, 0, 1, 0), (.045758, 2, -1, 0, 0),
             (-.040923, 0, 1, -1, 0), (-.034720, 1, 0, 0, 0), (-.030383, 0, 1, 1, 0), (.015327, 2, 0, 0, -2), (-.012528, 0, 0, 1, 2),
             (.010980, 0, 0, 1, -2), (.010675, 4, 0, -1, 0), (.010034, 0, 0, 3, 0), (.008548, 4, 0, -2, 0), (-.007888, 2, 1, -1, 0),
             (-.006766, 2, 1, 0, 0), (-.005163, 1, 0, -1, 0), (.004987, 1, 1, 0, 0), (.004036, 2, -1, 1, 0), (.003994, 2, 0, 2, 0),
             (.003861, 4, 0, 0, 0), (.003665, 2, 0, -3, 0))
    moon = sum(c * math.sin(math.radians(d * D + m * M + a * A + f * F)) for c, d, m, a, f in terms)
    sun = 1.914602 * math.sin(math.radians(M)) + .019993 * math.sin(math.radians(2 * M)) + .000289 * math.sin(math.radians(3 * M)) - .00569
    return (D + moon - sun) % 360


def phase_times(start, end):
    """Every new and full moon between two times, by halving the span in which the elongation passes 0 or 180."""
    out, t, step = [], start, DAY // 2
    while t < end:
        for goal in (0, 180):
            def off(x):
                return (elongation(x) - goal + 180) % 360 - 180
            if off(t) < 0 <= off(t + step):
                a, z = t, t + step
                while z - a > 1000:
                    m = (a + z) / 2
                    a, z = (m, z) if off(m) < 0 else (a, m)
                out.append((z, goal))
        t += step
    return out


@ref("moon_phases", {"Show new moons": False})
def _(b, i):
    i("Show new moons", True)
    new, full = Ev([0] * b.n), Ev([0] * b.n)
    for t, goal in phase_times(b.t[0], b.t[-1] + b.span):
        j = next(j for j in range(b.n) if b.t[j] + b.span > t)  # the bar it falls in, or the next one
        assert abs(b.t[j] + b.span - t) > 90_000, "too close to the end of a bar: the two methods agree to 100 seconds"
        (new if goal == 0 else full)[j] = 1
    return {"New moon on this bar": new, "Full moon on this bar": full}


@ref("gaps", {"Smallest gap, % of price": 1.0, "Gaps to show": "Up"}, {"Most open gaps shown": 3},
     {"Shrink a gap as it is filled": False}, {"Keep filled gaps": True, "Gaps to show": "Down"})
def _(b, i):
    most, least, side = i("Most open gaps shown", 15), i("Smallest gap, % of price", 0), i("Gaps to show", "All")
    shrink, keep = i("Shrink a gap as it is filled", True), i("Keep filled gaps", False)
    new, filled = Ev([0] * b.n), Ev([0] * b.n)
    found, dropped, count = [], set(), []
    for j in range(b.n):
        for g in found:  # g: bar, way, edge the price came from, near edge, bar it was filled on
            if g[4] is None and g not in dropped_list(found, dropped) and (b.l[j] <= g[2] if g[1] > 0 else b.h[j] >= g[2]):
                g[4] = j
                filled[j] += 1
        if j:
            for way, a, z in ((1, b.h[j - 1], b.l[j]), (-1, b.l[j - 1], b.h[j])):
                if way * (z - a) > 0 and 100 * way * (z - a) / a >= least and side in ("All", "Up" if way > 0 else "Down"):
                    new[j] = way
                    found.append([j, way, a, z, None])
        live = [k for k, g in enumerate(found) if g[4] is None and k not in dropped]
        if len(live) > most:
            dropped.add(live[0])
            live = live[1:]
        count.append(len(live))
    rows = Obj()
    for k, (j, way, a, z, end) in enumerate(found):
        if k in dropped or end is not None and not keep:
            continue
        last = b.n - 1 if end is None else end
        if shrink:
            inside = range(j + 1, last + (end is None))
            z = min([z] + [b.l[q] for q in inside]) if way > 0 else max([z] + [b.h[q] for q in inside])
        rows.append([j - 1, max(a, z), last, min(a, z)])
    return {"New gap": new, "Gaps filled on this bar": filled, "Open gaps": count, "boxes": rows}


def dropped_list(found, dropped):
    return [found[k] for k in dropped]
