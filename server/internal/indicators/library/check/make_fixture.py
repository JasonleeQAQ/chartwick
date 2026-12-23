#!/usr/bin/env python3
"""Writes fixtures/synth_1h.csv: a deterministic hourly series of 1,500 bars.

The market is open around the clock from Sunday 22:00 to Friday 22:00 UTC, so the
series has weekend holes; the price also jumps at some opens, a few bars are flat
(high = low) and some closes repeat, which is what breaks careless formulas.

stock_1d.csv has 1,000 daily bars of a made-up share on the trading days of the New York
exchange, at the time it opens.

It also writes fixtures/patterns_1d.csv: daily bars with a drawn example of every
candlestick pattern too rare to turn up in the other two series, and shapes_1d.csv: one
clear example of every chart pattern, each with its breakout and its target.
"""
import datetime
import math
import os
import zoneinfo

HOUR = 3600_000


class Rand:
    """Park-Miller generator: the same numbers on every machine."""

    def __init__(self, seed):
        self.x = seed

    def u(self):
        self.x = self.x * 48271 % 2147483647
        return self.x / 2147483647

    def gauss(self):
        return math.sqrt(-2 * math.log(self.u())) * math.cos(2 * math.pi * self.u())


def is_open(t):
    hours = t // HOUR + 4 * 24  # hours since Sunday 1969-12-28 00:00 UTC
    h = hours % 168
    return h >= 22 and h < 5 * 24 + 22


# Rare patterns as bars of open, high, low, close in cents from the close before them;
# way -1: comes after a fall, 1: after a rise. Upside down each is its opposite.
RARE = (
    (-1, ((0, 10, -210, -200), (-260, -240, -280, -260), (-180, -60, -190, -70))),  # abandoned baby
    (-1, ((0, 10, -210, -200), (-230, -190, -270, -230), (-200, -40, -205, -50))),  # morning doji star
    (-1, ((0, 10, -210, -200), (-230, -195, -265, -250), (-200, -40, -205, -50))),  # morning star
    (1, ((0, 310, -10, 300), (250, 260, 190, 200), (220, 230, 150, 170), (180, 190, 110, 130), (140, 360, 130, 350))),  # three methods
    (-1, ((0, 0, -200, -200), (50, 250, 50, 250))),  # kicking
    (-1, ((0, 160, -10, 150), (100, 260, 90, 250), (200, 360, 190, 350))),  # three white soldiers
    (-1, ((0, 30, -30, 0), (-60, -30, -90, -60), (0, 30, -30, 0))),  # tri-star
    (1, ((0, 160, -10, 150), (200, 310, 190, 300), (250, 260, 165, 175))),  # tasuki gap
    (1, ((0, 160, -10, 150), (200, 210, 150, 160))),  # on neck, upside down
    (-1, ((0, 0, -100, 0),)),  # dragonfly doji
)


def patterns():
    price, rows = 50000, []
    for flip in (1, -1):
        for way, bars in RARE:
            way *= flip
            for k in range(45 if rows else 60):  # the trend that leads into it
                step = -30 * way if k % 4 == 1 else 60 * way
                rows.append((price, max(price, price + step) + 20, min(price, price + step) - 20, price + step))
                price += step
            for o, h, low, c in bars:
                rows.append((price + o, price + h, price + low, price + c) if flip > 0 else (price - o, price - low, price - h, price - c))
            price = rows[-1][3]
    return rows


# Chart patterns as turns of (bars from the one before, level); each starts from a low at 0.
# Upside down each is its opposite.
CUP_AT = [round(30 - 30 * math.cos(math.pi * k / 10)) for k in range(11)]
CUP = [(CUP_AT[k] - CUP_AT[k - 1], 100 - 60 * math.sin(math.pi * k / 10)) for k in range(1, 11)]
SHAPES = (
    ((14, 100), (10, 60), (10, 102), (28, -5)),  # double top
    ((14, 100), (10, 62), (10, 102), (10, 60), (10, 99), (28, 5)),  # triple top
    ((14, 80), (10, 50), (14, 120), (12, 52), (10, 82), (30, -40)),  # head and shoulders
    ((14, 100), *CUP, (10, 78), (26, 180)),  # cup and handle
    ((10, 100), (6, 82), (6, 92), (6, 74), (24, 200)),  # flag
    ((10, 100), (6, 70), (6, 92), (6, 80), (24, 210)),  # pennant
    ((10, 50), (10, 20), (10, 51), (10, 21), (10, 50), (7, 25), (22, 110)),  # rectangle
    ((12, 60), (12, 10), (12, 60), (10, 30), (10, 61), (6, 45), (22, 130)),  # ascending triangle
    ((12, 70), (12, 10), (12, 60), (10, 25), (10, 50), (6, 38), (22, 120)),  # symmetrical triangle
    ((10, 40), (10, 20), (12, 55), (10, 45), (12, 70), (26, -20)),  # rising wedge
)


def shapes():
    rows = []
    for flip in (1, -1):
        turns = [t for shape in SHAPES for t in ((30, 180), (30, 0), *shape)]
        level = 0.0
        for n, (bars, goal) in enumerate(turns):
            start, after = level, turns[(n + 1) % len(turns)][1]
            for k in range(1, bars + 1):
                o, level = level, start + (goal - start) * k / bars
                wick = 3 if k == bars and (goal - start) * (after - goal) < 0 else 1  # a turn stands out
                row = o, max(o, level) + wick, min(o, level) - wick, level
                rows.append(tuple(50000 + 100 * flip * row[j] for j in ((0, 1, 2, 3) if flip > 0 else (0, 2, 1, 3))))
    return rows


# Weekdays without trading in New York, from the end of 2022 to the end of 2026.
CLOSED = """2022-12-26 2023-01-02 2023-01-16 2023-02-20 2023-04-07 2023-05-29 2023-06-19 2023-07-04 2023-09-04 2023-11-23 2023-12-25
2024-01-01 2024-01-15 2024-02-19 2024-03-29 2024-05-27 2024-06-19 2024-07-04 2024-09-02 2024-11-28 2024-12-25 2025-01-01 2025-01-09
2025-01-20 2025-02-17 2025-04-18 2025-05-26 2025-06-19 2025-07-04 2025-09-01 2025-11-27 2025-12-25 2026-01-01 2026-01-19 2026-02-16
2026-04-03 2026-05-25 2026-06-19 2026-07-03 2026-09-07 2026-11-26""".split()


def stock():
    r = Rand(19790101)
    zone = zoneinfo.ZoneInfo("America/New_York")
    day, close, rows = datetime.date(2022, 12, 23), 150.0, []
    while len(rows) < 1000:
        if day.weekday() < 5 and str(day) not in CLOSED:
            i = len(rows)
            vol = 0.011 * (1 + 0.5 * math.sin(i / 70)) * (3 if i % 63 == 31 else 1)  # a report every quarter
            o = close * (1 + 0.5 * vol * r.gauss())
            c = o * (1 + 0.0004 + 0.0022 * math.sin(i / 45) + vol * r.gauss())
            h = max(o, c) * (1 + 0.5 * vol * abs(r.gauss()))
            low = min(o, c) * (1 - 0.5 * vol * abs(r.gauss()))
            t = datetime.datetime.combine(day, datetime.time(9, 30), zone)
            v = 5e6 * (0.6 + 0.8 * r.u()) * (1 + 40 * abs(c - close) / close)
            rows.append((round(t.timestamp() * 1000), round(o, 2), round(h, 2), round(low, 2), round(c, 2), round(v, -2)))
            close = rows[-1][4]
        day += datetime.timedelta(1)
    return rows


def main():
    r = Rand(20240229)
    t = 1698789600000 + 2 * HOUR  # 2023-11-01 00:00 UTC
    price, vol = 100.0, 0.004
    rows = []
    i = 0
    while len(rows) < 1500:
        if not is_open(t):
            t += HOUR
            continue
        vol = 0.004 * (1 + 0.8 * math.sin(i / 90)) + 0.0008
        o = price
        if i % 97 == 40 or (rows and t - rows[-1][0] > HOUR):
            o = price * (1 + 0.012 * r.gauss())
        drift = 0.0009 * math.sin(i / 60) + 0.0005 * math.sin(i / 17)
        c = o * (1 + drift + vol * r.gauss())
        if i % 53 == 20:
            c = price
        h = max(o, c) * (1 + vol * 0.6 * abs(r.gauss()))
        low = min(o, c) * (1 - vol * 0.6 * abs(r.gauss()))
        if i % 211 == 105:
            o = h = low = c
        v = 1000 * (1 + 0.6 * math.sin(2 * math.pi * (t // HOUR % 24) / 24)) * (0.5 + r.u()) * (1 + 60 * abs(c - o) / o)
        rows.append((t, round(o, 2), round(h, 2), round(low, 2), round(c, 2), round(v)))
        price = rows[-1][4]
        t += HOUR
        i += 1
    here = os.path.dirname(os.path.abspath(__file__))
    with open(os.path.join(here, "fixtures", "synth_1h.csv"), "w") as f:
        f.write("t,o,h,l,c,v\n")
        for row in rows:
            f.write("%d,%.2f,%.2f,%.2f,%.2f,%d\n" % row)
    with open(os.path.join(here, "fixtures", "stock_1d.csv"), "w") as f:
        f.write("t,o,h,l,c,v\n")
        for row in stock():
            f.write("%d,%.2f,%.2f,%.2f,%.2f,%d\n" % row)
    for name, drawn in (("patterns_1d", patterns()), ("shapes_1d", shapes())):
        with open(os.path.join(here, "fixtures", name + ".csv"), "w") as f:
            f.write("t,o,h,l,c,v\n")
            for k, row in enumerate(drawn):
                f.write("%d,%.2f,%.2f,%.2f,%.2f,1000\n" % (1577836800000 + k * 24 * HOUR, *(v / 100 for v in row)))


if __name__ == "__main__":
    main()
