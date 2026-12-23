"""The other markets of the tests, worked out from the time of a bar: the same
definitions as in source_test.go, written again."""
from datetime import datetime, timedelta

from refcore import DAY, NA

MINUTE = 60_000


def draw(t, k):
    n = t // 1000 % 1_000_003
    return (n * n + 7919 * k * n + 31 * k) % 1_000_003


def intrabars(b, minutes):
    """For each bar the (open, close, volume) of the smaller bars that open within it."""
    lasts = 60 if b.span < DAY else 390  # minutes of trading in a bar
    out = []
    for t0 in b.t:
        times = range(t0, t0 + lasts * MINUTE, minutes * MINUTE)
        out.append([(100 + draw(t, 1) % 5, 100 + draw(t, 2) % 5, 1 + draw(t, 3) % 1000) for t in times if draw(t, 4) % 10])
    return out


def held(b, at):
    """A series known on some bars only, at(j) or None: between them the last one holds."""
    out, now = [], NA
    for j in range(b.n):
        v = at(j)
        now = now if v is None else v
        out.append(now)
    return out


def spy(b):
    """Open, high, low and close of the other share."""
    def bar(j):
        t = b.t[j]
        if draw(t, 5) % 8 == 0:
            return None
        o, c = 400 + draw(t, 6) % 1000 / 10, 400 + draw(t, 7) % 1000 / 10
        return o, max(o, c) + 1, min(o, c) - 1, c
    x = held(b, bar)
    return [[v[k] if isinstance(v, tuple) else NA for v in x] for k in range(4)]


def cot(b, code, group):
    if code != "088691":
        return [NA] * b.n
    k = {"NONCOMMERCIAL": 20, "COMMERCIAL": 21, "NONREPORTABLE": 22}[group]
    new = b.starts("Week")
    return held(b, lambda j: draw(b.t[j], k) - 500_000 if new[j] else None)


def derivs(b, name):
    """What the exchange tells of its perpetual contract; the share has none."""
    if b.name != "synth_1h":
        return [NA] * b.n
    d = [draw(t, len(name)) for t in b.t]
    if name == "FUNDING":
        return held(b, lambda j: (draw(b.t[j], 11) % 21 - 10) / 10_000 if b.at[j].hour % 8 == 0 else None)
    if name.startswith("LIQ_"):
        return [float(x % 100_000) for x in d]
    if name.startswith("LSR_"):
        return [0.5 + x % 200 / 100 for x in d]
    return [c * (1 + (x % 21 - 10) / 10_000) for c, x in zip(b.c, d)]  # MARK, INDEX


def open_interest(b):
    if b.name != "synth_1h":
        return [[NA] * b.n for _ in range(4)]

    def bar(j):
        t = b.t[j]
        if draw(t, 8) % 6 == 0:
            return None
        o, c = 5000 + draw(t, 9) % 1000, 5000 + draw(t, 10) % 1000
        return o, max(o, c) + 1, min(o, c) - 1, c
    x = held(b, bar)
    return [[v[k] if isinstance(v, tuple) else NA for v in x] for k in range(4)]


def dates(b, late):
    """0:00 of a day every 91 days, up to the last bar."""
    day = datetime(b.at[0].year, b.at[0].month, b.at[0].day) + timedelta(days=late)
    out = []
    while day.replace(tzinfo=b.tz) <= b.at[-1]:
        out.append(day.replace(tzinfo=b.tz))
        day += timedelta(days=91)
    return out


def dividends(b):
    """Pairs of the ex-date and the amount."""
    return [(d, 0.2 + 0.01 * i) for i, d in enumerate(dates(b, 10))] if b.name == "stock_1d" else []


def economy(b, code):
    """Pairs of the 12th of a month and the figure that is out on it."""
    out, year, month = [], b.at[0].year, b.at[0].month
    while (day := datetime(year, month, 12, tzinfo=b.tz)) <= b.at[-1]:
        k = len(out)
        weights = sum(ord(c) * 3 ** (len(code) - 1 - p) for p, c in enumerate(code))
        out.append((day, (k * k % 17 * 3 ** len(code) + weights) / 100))
        year, month = year + month // 12, month % 12 + 1
    return out


def coin(b, code):
    """Pairs of 6:00 of a day and the figure of the day before, which is out then."""
    out, day = [], datetime(b.at[0].year, b.at[0].month, b.at[0].day, 6)
    while day.replace(tzinfo=b.tz) <= b.at[-1]:
        out.append((day.replace(tzinfo=b.tz), 1000 * len(code) + len(out) ** 2 % 97))
        day += timedelta(days=1)
    return out


def statements(b, item, period):
    base = {"Revenue": 90e9, "Total debt": 110e9, "EPS diluted": 1.5, "Diluted shares": 15e9}.get(item)
    if b.name != "stock_1d" or base is None:
        return []
    grows = {"EPS diluted": 0.01, "Diluted shares": -1e6}.get(item, 1e8)
    q = [base + i * i * grows for i in range(len(dates(b, 20)))]
    if item == "Diluted shares":  # a number, not a sum
        return list(zip(dates(b, 20), q))
    out = []
    for i, d in enumerate(dates(b, 20)):
        if period == "FQ":
            out.append((d, q[i]))
        elif i >= 3 and (period == "TTM" or i % 4 == 3):
            out.append((d, sum(q[i - 3:i + 1])))
    return out
