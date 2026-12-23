"""Candlestick patterns, counted in whole cents so that every comparison is exact.

Only the bullish form of a pattern is written down; the bearish one is the same rule
on the chart turned upside down."""
from refcore import Ev, Obj, ref


class Candle:
    """One bar in cents; ten = the sum of the ten bodies before it (None: too early)."""

    def __init__(self, o, h, l, c, ten):
        self.o, self.h, self.l, self.c = o, h, l, c
        self.body, self.span = abs(c - o), h - l
        self.hi, self.lo = max(o, c), min(o, c)
        self.over, self.under = h - self.hi, self.lo - l
        self.up, self.down = c > o, c < o
        self.ten = ten
        self.long = ten is not None and 10 * self.body > ten
        self.small = ten is not None and 10 * self.body <= ten
        self.doji = self.span > 0 and 20 * self.body <= self.span
        self.bare = self.long and 20 * self.over <= self.body and 20 * self.under <= self.body

    def flipped(self):
        return Candle(-self.o, -self.l, -self.h, -self.c, self.ten)

    def holds(self, other):
        return self.lo <= other.lo and other.hi <= self.hi


def near(p, q, c):
    """Within a twentieth of the mean body."""
    return c.ten is not None and 200 * abs(p - q) <= c.ten


def star(a, b, c):
    return a.down and a.long and b.hi < a.lo and c.up and c.long and 2 * c.c > a.o + a.c


def tail(c):
    return c.small and not c.doji and c.under >= 2 * c.body and 10 * c.over <= c.span


def head(c):
    return c.small and not c.doji and c.over >= 2 * c.body and 10 * c.under <= c.span


def soldier(a, b):
    return b.c > a.c and a.o <= b.o <= a.c


# name: (bars, the trend before: -1 down, 1 up, 0 any, rule for the bullish form)
BULLISH = {
    "abandoned_baby": (3, -1, lambda a, b, c: a.down and a.long and b.doji and b.h < min(a.l, c.l) and c.up),
    "piercing": (2, -1, lambda a, b: a.down and a.long and b.up and b.o <= a.c and 2 * b.c > a.o + a.c and b.c < a.o),
    "doji_star": (2, -1, lambda a, b: a.down and a.long and b.doji and b.hi < a.lo),
    "tasuki_gap": (3, 1, lambda a, b, c: a.up and a.long and b.up and b.lo > a.hi and c.down and b.o < c.o < b.c and a.c < c.c < b.o),
    "dragonfly_doji": (1, 0, lambda a: a.doji and 20 * a.over <= a.span < 20 * a.under),
    "engulfing": (2, -1, lambda a, b: a.down and b.up and b.long and b.holds(a) and b.body > a.body),
    "doji_star_3": (3, -1, lambda a, b, c: star(a, b, c) and b.doji),
    "star_3": (3, -1, lambda a, b, c: star(a, b, c) and b.small and not b.doji),
    "three_methods": (5, 1, lambda a, b, c, d, e: a.up and a.long and all(x.down and x.small and x.h < a.h and x.l > a.l for x in (b, c, d))
                      and e.up and e.long and e.c > a.c),
    "window": (2, 1, lambda a, b: b.l > a.h),
    "tail": (1, -1, tail),
    "head": (1, -1, head),
    "harami": (2, -1, lambda a, b: a.down and a.long and b.up and b.small and not b.doji and a.holds(b)),
    "harami_cross": (2, -1, lambda a, b: a.down and a.long and b.doji and a.holds(b)),
    "kicking": (2, 0, lambda a, b: a.down and a.bare and b.up and b.bare and b.l > a.h),
    "long_shadow": (1, 0, lambda a: a.span > 0 and 4 * a.under >= 3 * a.span),
    "marubozu": (1, 0, lambda a: a.up and a.bare),
    # The mirror image of On Neck, which itself is bearish only.
    "neck": (2, 1, lambda a, b: a.up and a.long and b.down and b.small and b.o > a.h and near(b.c, a.h, b)),
    "soldiers": (3, -1, lambda a, b, c: all(x.up and x.long and 5 * x.over <= x.span for x in (a, b, c)) and soldier(a, b) and soldier(b, c)),
    "tri_star": (3, -1, lambda a, b, c: a.doji and b.doji and c.doji and b.hi < min(a.lo, c.lo)),
    "tweezer": (2, -1, lambda a, b: a.down and a.long and b.up and near(a.l, b.l, b)),
    "spinning": (1, 0, lambda a: a.up and a.small and not a.doji and min(a.over, a.under) > a.body),
    "doji": (1, 0, lambda a: a.doji and 20 * min(a.over, a.under) > a.span),
}
# script: (rule, upside down, sense)
SCRIPTS = {
    "abandoned_baby_bull": ("abandoned_baby", 0, 1), "abandoned_baby_bear": ("abandoned_baby", 1, -1),
    "dark_cloud_cover": ("piercing", 1, -1), "piercing": ("piercing", 0, 1), "doji": ("doji", 0, 0),
    "doji_star_bull": ("doji_star", 0, 1), "doji_star_bear": ("doji_star", 1, -1),
    "downside_tasuki_gap": ("tasuki_gap", 1, -1), "upside_tasuki_gap": ("tasuki_gap", 0, 1),
    "dragonfly_doji": ("dragonfly_doji", 0, 1), "gravestone_doji": ("dragonfly_doji", 1, -1),
    "engulfing_bull": ("engulfing", 0, 1), "engulfing_bear": ("engulfing", 1, -1),
    "evening_doji_star": ("doji_star_3", 1, -1), "morning_doji_star": ("doji_star_3", 0, 1),
    "evening_star": ("star_3", 1, -1), "morning_star": ("star_3", 0, 1),
    "falling_three_methods": ("three_methods", 1, -1), "rising_three_methods": ("three_methods", 0, 1),
    "falling_window": ("window", 1, -1), "rising_window": ("window", 0, 1),
    "hammer": ("tail", 0, 1), "shooting_star": ("tail", 1, -1), "inverted_hammer": ("head", 0, 1), "hanging_man": ("head", 1, -1),
    "harami_bull": ("harami", 0, 1), "harami_bear": ("harami", 1, -1),
    "harami_cross_bull": ("harami_cross", 0, 1), "harami_cross_bear": ("harami_cross", 1, -1),
    "kicking_bull": ("kicking", 0, 1), "kicking_bear": ("kicking", 1, -1),
    "long_lower_shadow": ("long_shadow", 0, 1), "long_upper_shadow": ("long_shadow", 1, -1),
    "marubozu_white": ("marubozu", 0, 1), "marubozu_black": ("marubozu", 1, -1), "on_neck": ("neck", 1, -1),
    "spinning_top_white": ("spinning", 0, 0), "spinning_top_black": ("spinning", 1, 0),
    "three_white_soldiers": ("soldiers", 0, 1), "three_black_crows": ("soldiers", 1, -1),
    "tri_star_bull": ("tri_star", 0, 1), "tri_star_bear": ("tri_star", 1, -1),
    "tweezer_bottom": ("tweezer", 0, 1), "tweezer_top": ("tweezer", 1, -1),
}


def candles(b):
    rows = [[round(100 * v) for v in r] for r in zip(b.o, b.h, b.l, b.c)]
    body = [abs(r[3] - r[0]) for r in rows]
    return [Candle(*r, sum(body[j - 10:j]) if j >= 10 else None) for j, r in enumerate(rows)]


def trends(b, how):
    """1 rising, -1 falling, 0 neither on every bar; None where the filter is off."""
    if how == "None":
        return [None] * b.n
    c, out = [round(100 * v) for v in b.c], []
    for j in range(b.n):
        s50 = sum(c[j - 49:j + 1]) if j >= 49 else None
        s200 = sum(c[j - 199:j + 1]) if j >= 199 else None
        side = 0 if s50 is None else (50 * c[j] > s50) - (50 * c[j] < s50)
        if how != "SMA50":
            slow = 0 if s200 is None else (4 * s50 > s200) - (4 * s50 < s200)
            side = side if side == slow else 0
        out.append(side)
    return out


CACHE = {}


def marks(b, how, script):
    if (b.name, how) not in CACHE:
        x = candles(b)
        CACHE[b.name, how] = x, [v.flipped() for v in x], trends(b, how)
    plain, turned, trend = CACHE[b.name, how]
    name, flip, _ = SCRIPTS[script]
    n, before, rule = BULLISH[name]
    x, want = (turned, -before) if flip else (plain, before)
    out = Ev([0] * b.n)
    for j in range(n - 1, b.n):
        first = j - n + 1
        if (want == 0 or trend[first] in (None, want)) and rule(*x[first:j + 1]):
            out[j] = 1
    return out


def one(script):
    def fn(b, i):
        m = marks(b, i("Trend filter", "SMA50") if BULLISH[SCRIPTS[script][0]][1] else "None", script)
        y = b.h if SCRIPTS[script][2] < 0 else b.l
        return {"Found": m, "labels": Obj([[j, y[j]] for j in range(b.n) if m[j]])}
    return fn


for ident, (rule_name, _, _) in SCRIPTS.items():
    cases = [{"Trend filter": "None"}, {"Trend filter": "None", "@": "synth"}, {"Trend filter": "SMA50, SMA200"}] if BULLISH[rule_name][1] else []
    cases.append({"@": "patterns"})
    ref("pattern_" + ident, *cases)(one(ident))


@ref("patterns_all", {"Trend filter": "None"}, {"Trend filter": "None"}, {"Trend filter": "SMA50, SMA200"}, {"Harami": False, "Doji": False}, {"@": "patterns"})
def _(b, i):
    off = [k for k in SCRIPTS if k.startswith("harami") and not i("Harami", True) or k == "doji" and not i("Doji", True)]
    count = {s: Ev([0] * b.n) for s in (1, -1, 0)}
    for k, (_, _, sense) in SCRIPTS.items():
        if k not in off:
            for j, v in enumerate(marks(b, i("Trend filter", "SMA50"), k)):
                count[sense][j] += v
    return {"Bullish patterns": count[1], "Bearish patterns": count[-1], "Neutral patterns": count[0]}
